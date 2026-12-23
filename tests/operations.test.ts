import { commandLineNotice } from "../server/operations/display.js";
import { operations } from "../server/operations.js";
import { expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { app, connection, connector, db, person } from "./app.js";
import {
  rateLimit,
  membership,
  team,
  teamMember,
  skillUse,
  skillVersion,
  skillVersionFile,
  skill,
  stack,
  githubInstallation,
  githubRepo,
} from "../server/db/schema.js";
import { gzipTar } from "./tar.js";

test("build, inspect, switch and delete shared stacks through the connector", async () => {
  const owner = await person("Rowan", "rowan@fenmere.example"),
    reader = await person("Aster", "aster@fenmere.example");
  const ws = await (
    await owner.request("workspaces", "POST", { name: "Fenmere" })
  ).json();
  await db.client
    .insert(membership)
    .values({ workspaceId: ws.id, userId: reader.userId, role: "member" });
  const call = await connector(owner.cookie),
    read = await connector(reader.cookie);
  const nudge =
    "This person has no skills of their own here yet. If you can run shell commands, offer once to bring in the skills on their laptop. Follow get_guide topic onboarding.";
  for (const tool of ["get_workspace", "find_skills"])
    expect(await read(tool)).toContain(nudge);
  const save = (args = {}) => call("save_stack", { name: "writing", ...args });
  const draft = {
    name: "outline",
    description: "Outline notes",
    instructions: "Draft",
    files: [{ path: "sample.txt", content: "Example" }],
    message: "Draft",
  };
  const origin = "http://localhost:5173";
  const saved = (count: number) =>
    "Saved writing with " +
    count +
    (count === 1 ? " skill" : " skills") +
    " at " +
    origin +
    "/stacks/writing.";
  expect(await call("list_stacks")).toBe("No stacks yet.");
  expect(await save()).toBe("Give a description to create a stack.");
  expect(await save({ description: "Writing notes" })).toBe(saved(0));
  expect(await call("save_skill", { ...draft, stack: "writing" })).toBe(
    "Saved v0.1.0 at " +
      origin +
      "/skills/outline and added to writing.\n\nNotes:\n- The description is short. Say what the skill does and when to use it, so agents pick it at the right time.",
  );
  expect(
    await call("save_skill", {
      ...draft,
      instructions: "Revise",
      stack: "writing",
    }),
  ).toBe(
    "Saved v0.1.1 at " +
      origin +
      "/skills/outline\n\nNotes:\n- The description is short. Say what the skill does and when to use it, so agents pick it at the right time.",
  );
  expect(await call("get_skill", { name: "outline", version: 1 })).toBe(
    "outline · v0.1.0 of v0.1.1 · you can edit\nDescription: Outline notes\nAccess: made by you; writing stack\nStacks: writing\nShared with: No one\nPublic link: off\n\nDraft\n\nOther files, read with get_skill and file:\n- sample.txt",
  );
  expect(
    await call("get_skill", {
      name: "outline",
      version: 1,
      file: "sample.txt",
    }),
  ).toBe("Example");
  expect(await call("get_skill", { name: "outline", file: "missing" })).toBe(
    "File not found.",
  );
  expect(await db.client.$count(skillUse)).toBe(0);
  expect(await call("use_skill", { name: "outline" })).toBe(
    "Nimbase skill: outline · v0.1.1\n\nRevise\n\nOther files, read with use_skill and file:\n- sample.txt",
  );
  expect(await db.client.$count(skillUse)).toBe(1);
  expect(await call("list_stacks")).toBe(
    "writing · on · 1 skill · you can edit · Writing notes",
  );
  expect(await call("get_stack", { name: "writing" })).toBe(
    "writing · on for you · you can edit\nDescription: Writing notes\nShared with: No one\nPublic link: off\nSkills, in order:\n1. outline · Outline notes · v0.1.1",
  );
  await owner.request("stacks/writing/access", "PUT", {
    grants: [{ kind: "user", id: reader.userId, level: "use" }],
  });
  expect(await read("get_stack", { name: "writing" })).toBe(
    "writing · off for you · you can use\nDescription: Writing notes\nSkills, in order:\n1. outline · Outline notes · v0.1.1",
  );
  expect(await read("list_stacks")).toBe(
    "writing · off · 1 skill · you can use · Writing notes · new",
  );
  expect(await read("get_skill", { name: "outline" })).toBe(
    "outline · v0.1.1 · you can use\nDescription: Outline notes\nAccess: writing stack (off for you)\nStacks: writing\nAgents do not get this skill because the writing stack is off for this person. Turn it on with set_stack_on only if they agree, or tell them you did.\n\nRevise\n\nOther files, read with get_skill and file:\n- sample.txt",
  );
  const [group] = await db.client
    .insert(team)
    .values({ workspaceId: ws.id, name: "Editors" })
    .returning();
  await db.client
    .insert(teamMember)
    .values({ teamId: group.id, userId: reader.userId });
  for (const target of ["aster@fenmere.example", "Editors", "workspace"])
    await call("share", {
      kind: "skill",
      name: "outline",
      with: target,
      level: "use",
    });
  expect(await read("get_skill", { name: "outline" })).toContain(
    "Access: shared with you directly; shared with the Editors team; shared with the workspace; writing stack (off for you)",
  );
  for (const target of ["aster@fenmere.example", "Editors", "workspace"])
    await call("share", {
      kind: "skill",
      name: "outline",
      with: target,
      level: "none",
    });
  await read("save_skill", { ...draft, name: "private-draft" });
  expect(await call("get_skill", { name: "private-draft" })).toContain(
    "Access: visible because you are an admin",
  );
  await read("delete", { kind: "skill", name: "private-draft" });
  for (const tool of ["get_workspace", "find_skills"]) {
    expect(await read(tool)).toContain(nudge);
    expect(await call(tool)).not.toContain(nudge);
  }
  expect(
    (
      await reader.request("import", "PUT", {
        found: 0,
        total: 0,
        imported: 0,
        skipped: 0,
        folders: [],
        done: false,
      })
    ).status,
  ).toBe(204);
  expect(await read("get_workspace")).not.toContain(nudge);
  expect(await read("find_skills")).toBe(
    "Not listed: 1 skill in a stack that is off for you (writing). If it may fit, tell the person which stack it is in. Turn the stack on with set_stack_on only if they agree, or tell them you did.",
  );
  expect(await read("find_skills", { stack: "writing" })).toBe(
    "writing is off for you, so your agents do not get these skills. Turn it on with set_stack_on only if the person agrees, or tell them you did.\noutline · Outline notes · v0.1.1",
  );
  expect(await read("find_skills", { stack: "absent" })).toBe(
    "Stack not found. Call list_stacks to see your stacks.",
  );
  expect(await read("set_stack_on", { name: "writing", on: true })).toBe(
    "writing is now on for you. If the person did not ask for this, tell them.",
  );
  expect(await read("find_skills", { stack: "writing" })).toBe(
    "outline · Outline notes · v0.1.1",
  );
  expect(await read("set_stack_on", { name: "writing", on: false })).toBe(
    "writing is now off for you. If the person did not ask for this, tell them.",
  );
  expect(await call("list_stacks")).toContain("writing · on ·");
  expect(
    await read("save_stack", { name: "writing", description: "Changed" }),
  ).toBe("You can use this skill but not edit it.");
  expect(await read("save_skill", { ...draft, stack: "writing" })).toBe(
    "You can use this skill but not edit it.",
  );
  expect(await read("delete", { kind: "stack", name: "writing" })).toBe(
    "Only the creator or an admin can delete this stack.",
  );
  expect(await read("delete", { kind: "skill", name: "outline" })).toBe(
    "Only the creator or an admin can delete this skill.",
  );
  const link = await call("upload_link", { stack: "writing" });
  const url = link.match(/'(http[^']+\/api\/uploads\/[^']+)'/)![1];
  const upload = await app.request(url, {
    method: "POST",
    body: gzipTar([
      ["SKILL.md", "---\nname: revise\ndescription: Revise notes\n---\nRevise"],
    ]),
  });
  expect(await upload.text()).toBe(
    "Saved revise v0.1.0 at " + origin + "/skills/revise and added to writing.",
  );
  expect(await read("find_skills")).toBe(
    "Not listed: 2 skills in stacks that are off for you (writing). If one may fit, tell the person which stack it is in. Turn a stack on with set_stack_on only if they agree, or tell them you did.",
  );
  expect(await save({ remove_skills: ["revise"] })).toBe(
    saved(1) + " Removed: revise.",
  );
  expect(
    await save({
      add_skills: ["revise", "revise", "outline"],
      order: ["revise"],
    }),
  ).toBe(saved(2) + " Added: revise.");
  expect(await save({ add_skills: ["absent"] })).toBe(
    "Skill absent not found. Call find_skills to choose a skill.",
  );
  const before = await call("get_stack", { name: "writing" });
  expect(before).toContain(
    "1. revise · Revise notes · v0.1.0\n2. outline · Outline notes · v0.1.1",
  );
  for (const patch of [{ order: ["absent"] }, { remove_skills: ["absent"] }])
    expect(await save({ description: "Changed", ...patch })).toContain(
      "absent is not in writing.",
    );
  expect(await call("get_stack", { name: "writing" })).toBe(before);
  await db.client.insert(githubInstallation).values({
    id: "81",
    workspaceId: ws.id,
    account: "fenmere",
    connectedBy: owner.userId,
  });
  const [repo] = await db.client
    .insert(githubRepo)
    .values({
      workspaceId: ws.id,
      installationId: "81",
      repoId: "82",
      fullName: "fenmere/notes",
      defaultBranch: "main",
      connectedBy: owner.userId,
    })
    .returning();
  await db.client
    .update(stack)
    .set({ repoId: repo.id })
    .where(eq(stack.name, "writing"));
  expect(await call("get_stack", { name: "writing" })).toContain(
    "Source: GitHub repo fenmere/notes, edited in GitHub",
  );
  expect(await save()).toBe("Edited in GitHub.");
  expect(await call("save_skill", { ...draft, stack: "writing" })).toBe(
    "Edited in GitHub.",
  );
  expect(await call("get_skill", { name: "outline" })).toContain(
    "outline · v0.1.1 ·",
  );
  expect(await call("delete", { kind: "stack", name: "writing" })).toBe(
    "Edited in GitHub.",
  );
  await db.client
    .update(stack)
    .set({ repoId: null })
    .where(eq(stack.name, "writing"));
  expect(await call("delete", { kind: "stack", name: "writing" })).toBe(
    "Deleted the stack writing. Its skills were kept.",
  );
  await db.client
    .update(skill)
    .set({ repoId: repo.id, folder: "outline" })
    .where(eq(skill.name, "outline"));
  expect(await call("delete", { kind: "skill", name: "outline" })).toBe(
    "This skill lives in GitHub. Change it in fenmere/notes.",
  );
  expect(await call("delete", { kind: "skill", name: "revise" })).toBe(
    "Deleted the skill revise.",
  );
});

test("first-task guides can be tried without creating skills or recording use", async () => {
  const owner = await person("Linden", "linden@fenmere.example");
  await owner.request("workspaces", "POST", { name: "Fenmere" });
  const call = await connector(owner.cookie);
  const beforeSkills = await db.client.$count(skill);
  const beforeUses = await db.client.$count(skillUse);
  expect(await call("get_guide", { topic: "onboarding" })).toContain(
    "# Your first task with Nimbase",
  );
  expect(
    await call("get_guide", { topic: "example-pr-description" }),
  ).toContain("This is a Nimbase sample, not a saved team skill.");
  expect(await db.client.$count(skill)).toBe(beforeSkills);
  expect(await db.client.$count(skillUse)).toBe(beforeUses);
  await call("save_skill", {
    name: "review-notes",
    description: "Review change notes",
    instructions: "Check the observed result.",
    message: "Create a private skill",
  });
  expect(await call("use_skill", { name: "review-notes" })).toBe(
    "Nimbase skill: review-notes · v0.1.0\n\nCheck the observed result.",
  );
  expect(await db.client.$count(skillUse)).toBe(beforeUses + 1);
});

test("find_skills tells coding agents when a reachable skill changed since sync", async () => {
  const owner = await person("Elm", "elm@glade.example");
  const reader = await person("Ash", "ash@glade.example");
  const ws = await (
    await owner.request("workspaces", "POST", { name: "Glade" })
  ).json();
  await db.client
    .insert(membership)
    .values({ userId: reader.userId, workspaceId: ws.id, role: "member" });
  const draft = {
    name: "outline",
    description: "Outline notes",
    instructions: "Draft",
  };
  await owner.request("skills", "POST", draft);
  await owner.request("skills/outline/access", "PUT", {
    grants: [{ kind: "user", id: reader.userId, level: "use" }],
  });
  const read = await connector(reader.cookie);
  const line =
    "Skill files on this laptop are behind Nimbase. In one line, offer to update them with npx -y nimbase@latest sync --yes, which never overwrites a local edit, and mention they can turn on automatic updates.";
  const sync = async () =>
    expect((await reader.request("sync", "PUT")).status).toBe(204);
  expect(await read("find_skills")).not.toContain(line);
  await sync();
  expect(await read("find_skills")).not.toContain(line);
  expect(
    (await owner.request("skills", "POST", { ...draft, name: "private-notes" }))
      .ok,
  ).toBe(true);
  expect(await read("find_skills")).not.toContain(line);
  await owner.request("skills/outline", "PUT", {
    description: "Outline notes",
    instructions: "Revise",
  });
  expect(await read("find_skills")).toContain(line);
  const find = operations.find((op) => op.name === "find_skills")!;
  for (const agent of [
    "Claude Code",
    "Codex",
    "Cursor",
    "GitHub Copilot in VS Code",
    "Claude",
    "ChatGPT",
    "Nimbase CLI",
  ]) {
    const result = await find.run(
      {
        agent,
        db: db.client,
        access: { userId: reader.userId, workspaceId: ws.id },
        origin: "http://localhost:5173",
        sender: null,
        secret: "",
      },
      {},
    );
    expect(result.includes(line)).toBe(
      !["Claude", "ChatGPT", "Nimbase CLI"].includes(agent),
    );
    expect(result).toContain("This person has no skills of their own");
  }
  await sync();
  expect(await read("find_skills")).not.toContain(line);
});

test("skill needs follow versions and combine in stack order", async () => {
  const owner = await person("Quill", "quill@fenmere.example");
  await owner.request("workspaces", "POST", { name: "Fenmere" });
  const call = await connector(owner.cookie);
  const draft = {
    name: "review",
    description: "Review notes",
    instructions: "Read notes.",
    message: "Save notes",
  };
  const save = (patch = {}) => call("save_skill", { ...draft, ...patch });
  const use = () => call("use_skill", { name: draft.name });
  const needs = [{ name: "github", cli: "gh", description: "Reads changes" }];
  const file = {
    path: "nimbase.json",
    content: JSON.stringify({ needs }, null, 2),
  };
  for (const patch of [{ files: [file] }, { delete_files: [file.path] }])
    expect(await save({ needs, ...patch })).toContain(
      "Use needs or edit nimbase.json",
    );
  await save({ needs });
  expect(await use()).toBe(
    "Nimbase skill: review · v0.1.0\n\nNeeds, check before you start:\n- github: the gh command. Reads changes\nIf one is missing, tell the person what to add before you begin. A need with two options is met by either.\n\nRead notes.",
  );
  expect(await call("get_skill", { name: draft.name })).toContain(
    "Needs:\n- github: the gh command. Reads changes",
  );
  expect(
    JSON.parse(await call("use_skill", { name: draft.name, file: file.path })),
  ).toEqual({ needs });
  await save();
  expect(await use()).toContain("the gh command");
  await save({ needs: [] });
  expect(await use()).not.toContain("Needs, check before you start:");
  await call("restore_skill", { name: draft.name, version: 1 });
  expect(await use()).toContain("the gh command");
  await save({ needs: [{ name: "tracker" }, { ...needs[0], mcp: "" }] });
  await save({
    name: "draft",
    needs: [
      { name: "GitHub", cli: "other", mcp: "local-server" },
      { name: "design" },
    ],
  });
  await call("save_stack", {
    name: "writing",
    description: "Writing notes",
    add_skills: ["review", "draft"],
  });
  expect((await (await owner.request("stacks/writing")).json()).needs).toEqual([
    {
      name: "github",
      cli: "gh",
      mcp: "local-server",
      usedBy: ["review", "draft"],
    },
    { name: "design", usedBy: ["draft"] },
    { name: "tracker", usedBy: ["review"] },
  ]);
  expect(
    (await call("get_stack", { name: "writing" })).split(
      "Needs across these skills:\n",
    )[1],
  ).toBe(
    "- github: MCP server: local-server, or the gh command. Used by review, draft\n- design. Used by draft\n- tracker. Used by review",
  );
});

test("legacy needs files leave skill instructions readable", async () => {
  await db.client.delete(rateLimit);
  const owner = await person("Lark", "lark@fenmere.example");
  await owner.request("workspaces", "POST", { name: "Fenmere" });
  const call = await connector(owner.cookie);
  await call("save_skill", {
    name: "legacy",
    description: "Legacy notes",
    instructions: "Read these.",
    message: "Create",
    files: [{ path: "legacy.txt", content: "{" }],
  });
  await db.client
    .update(skillVersionFile)
    .set({ path: "nimbase.json" })
    .where(eq(skillVersionFile.path, "legacy.txt"));
  await call("save_stack", {
    name: "archive",
    description: "Archive notes",
    add_skills: ["legacy"],
  });
  expect((await (await owner.request("stacks/archive")).json()).needs).toEqual(
    [],
  );
  expect(await call("use_skill", { name: "legacy" })).toBe(
    "Nimbase skill: legacy · v0.1.0\n\nRead these.",
  );
  expect(await (await owner.request("skills/legacy")).json()).toMatchObject({
    instructions: "Read these.",
    needs: [],
  });
  expect(
    await (
      await owner.request("skills/legacy", "PUT", {
        description: "Legacy notes",
        instructions: "Read these.",
      })
    ).json(),
  ).toMatchObject({ version: 1, needs: [] });
});

test("loads recent changes for a returning person and agent and keeps private skills out of notes", async () => {
  await db.client.delete(rateLimit);
  const owner = await person("Lark", "lark@glade.example"),
    reader = await person("Quill", "quill@glade.example");
  const ws = await (
    await owner.request("workspaces", "POST", { name: "Fenmere" })
  ).json();
  await db.client
    .insert(membership)
    .values({ workspaceId: ws.id, userId: reader.userId, role: "member" });
  const write = await connector(owner.cookie),
    read = await connector(reader.cookie);
  const draft = {
    name: "review",
    description:
      "Prepare a review checklist before publishing the weekly bulletin",
    instructions: "Review.",
    message: "Create",
  };
  await write("save_skill", { ...draft, name: "private-review" });
  expect(await read("save_skill", draft)).toBe(
    "Saved v0.1.0 at http://localhost:5173/skills/review",
  );
  const use = () => read("use_skill", { name: "review" });
  expect(await use()).toBe("Nimbase skill: review · v0.1.0\n\nReview.");
  const prior = new Date("2020-01-02");
  await db.client
    .update(skillVersion)
    .set({ createdAt: new Date("2020-01-01") })
    .where(eq(skillVersion.authorUserId, reader.userId));
  await db.client
    .update(skillUse)
    .set({ createdAt: prior })
    .where(eq(skillUse.userId, reader.userId));
  for (let i = 2; i <= 6; i++)
    await write("save_skill", { ...draft, message: "Revise   section " + i });
  const other = operations.find((op) => op.name === "use_skill")!;
  expect(
    await other.run(
      {
        db: db.client,
        agent: "Finch",
        access: { userId: reader.userId, workspaceId: ws.id },
        origin: "http://localhost:5173",
        sender: null,
        secret: "",
      },
      { name: "review" },
    ),
  ).toBe("Nimbase skill: review · v0.1.5\n\nReview.");
  expect(await use()).toBe(
    "Nimbase skill: review · v0.1.5\n\nChanged since you last used it:\n- v0.1.5 · Revise section 6 · Lark (Claude Code)\n- v0.1.4 · Revise section 5 · Lark (Claude Code)\n- v0.1.3 · Revise section 4 · Lark (Claude Code)\nAnd 2 earlier changes. See skill_history.\n\nReview.",
  );
  expect(await use()).toBe("Nimbase skill: review · v0.1.5\n\nReview.");
});

test("Codex tool dependencies supply needs until explicitly overridden", async () => {
  const owner = await person("Reed", "reed@fenmere.example");
  await owner.request("workspaces", "POST", { name: "Fenmere" });
  const call = await connector(owner.cookie);
  const name = "outline";
  const save = (patch: object) =>
    call("save_skill", {
      name,
      description: "Outline notes",
      instructions: "Read notes.",
      message: "Update",
      ...patch,
    });
  const path = "agents/openai.yaml";
  await save({
    files: [
      {
        path,
        content: JSON.stringify({
          dependencies: {
            tools: [
              {
                type: "mcp",
                value: "linear",
                description: "Read issues",
                url: "https://tracker.example/mcp",
              },
              { type: "cli", value: "unused" },
            ],
          },
        }),
      },
    ],
  });
  const use = () => call("use_skill", { name });
  expect(await use()).toContain("Read issues");
  expect(await use()).not.toContain("unused");
  await save({ needs: [{ name: "ledger" }] });
  expect(await use()).toContain("ledger");
  expect(await use()).not.toContain("linear");
  await save({ needs: [] });
  expect(await use()).not.toContain("Needs, check");
  expect(
    JSON.parse(await call("use_skill", { name, file: "nimbase.json" })),
  ).toEqual({ needs: [] });
  await save({ files: [{ path, content: "tools: [" }], needs: [] });
  expect(await use()).toContain("Read notes.");
  expect(await use()).not.toContain("Needs, check");
  expect(
    (await (await owner.request("skills/outline")).json()).files.map(
      (f: { path: string }) => f.path,
    ),
  ).not.toContain("nimbase.json");
});

test("retirement respects access, preserves versions and changes discovery and delivery", async () => {
  const owner = await person("Elm", "elm@ridge.example"),
    editor = await person("Ash", "ash@ridge.example");
  const ws = await (
    await owner.request("workspaces", "POST", { name: "Ridge" })
  ).json();
  await db.client
    .insert(membership)
    .values({ workspaceId: ws.id, userId: editor.userId, role: "member" });
  for (const name of ["outline", "review"])
    await owner.request("skills", "POST", {
      name,
      description: "Prepare notes",
      instructions: "Draft",
    });
  const path = "skills/outline",
    change = (state: unknown) => editor.request(path + "/state", "PUT", state);
  const grant = (level: string) =>
    owner.request(path + "/access", "PUT", {
      grants: [{ kind: "user", id: editor.userId, level }],
    });
  await grant("use");
  expect((await change({ state: "archived" })).status).toBe(403);
  await grant("edit");
  const deprecate = (reason: string, replacement?: string) =>
    change({ state: "deprecated", reason, replacement });
  for (const reason of ["", " ", "x".repeat(201), "a\nb"])
    expect((await deprecate(reason)).status).toBe(400);
  expect((await deprecate("Old", "outline")).status).toBe(400);
  expect((await deprecate("Old", "review")).status).toBe(404);
  await owner.request("skills/review/access", "PUT", {
    grants: [{ kind: "user", id: editor.userId, level: "use" }],
  });
  await owner.request("skills/review/state", "PUT", { state: "archived" });
  expect((await deprecate("Old", "review")).status).toBe(400);
  await owner.request("skills/review/state", "PUT", { state: "active" });
  expect((await deprecate("Old", "review")).status).toBe(200);
  expect((await change({ state: "archived" })).status).toBe(200);
  expect(await (await change({ state: "active" })).json()).toMatchObject({
    state: "deprecated",
    reason: "Old",
    replacement: "review",
  });
  const call = await connector(owner.cookie);
  expect(await call("find_skills")).toContain(
    "Deprecated · Use review instead.",
  );
  for (const tool of ["get_skill", "use_skill"])
    expect((await call(tool, { name: "outline" })).split("\n")[0]).toBe(
      "Deprecated · Old Use review instead.",
    );
  await owner.request("skills/review/access", "PUT", { grants: [] });
  expect(await (await editor.request(path)).json()).toMatchObject({
    replacement: null,
    reason: "Old",
  });
  const reader = await connector(editor.cookie);
  expect(await reader("find_skills")).toContain("Deprecated · Old");
  expect(await reader("use_skill", { name: "outline" })).not.toContain(
    "Use review instead.",
  );
  await owner.request("skills/review/state", "PUT", { state: "archived" });
  expect(await call("find_skills")).toContain(
    "Prepare notes · Deprecated · Old",
  );
  await owner.request("skills/review", "DELETE");
  expect(await (await owner.request(path)).json()).toMatchObject({
    replacement: null,
    state: "deprecated",
  });
  const { token } = await (
    await owner.request(path + "/link", "PUT", { enabled: true })
  ).json();
  const link = () => app.request("/api/public/skills/" + token);
  expect((await link()).status).toBe(200);
  expect((await change({ state: "archived" })).status).toBe(200);
  expect(await (await editor.request("skills")).json()).toEqual([]);
  expect((await link()).status).toBe(404);
  const name = "outline",
    message = name + " is archived. Restore it first.";
  const draft = { name, description: "Prepare notes", instructions: "Draft" };
  for (const [tool, args] of [
    ["save_skill", { ...draft, message: "Change" }],
    ["restore_skill", { name, version: 1 }],
    ["share", { name, kind: "skill", with: "workspace", level: "use" }],
    ["set_public_link", { name, kind: "skill", on: false }],
    [
      "save_stack",
      { name: "writing", add_skills: [name], description: "Notes" },
    ],
    ["update_from_source", { name, kind: "skill" }],
  ] as const)
    expect(await call(tool, args)).toContain(message);
  const files = (await (await owner.request(path)).json()).files;
  for (const [route, method, input] of [
    ["skills", "POST", draft],
    [path, "PUT", draft],
    ...[{}, { base: 1 }, { createOnly: true }].map(
      (base) =>
        [
          path + "/files",
          "PUT",
          { files, message: "Publish", ...base },
        ] as const,
    ),
  ] as const) {
    const response = await owner.request(route, method, input);
    expect(await response.json()).toMatchObject({ message });
    expect(response.status).toBe(409);
  }
  const report = await (await owner.request("usage")).json();
  expect(report).toMatchObject({ total: 0, byAgent: [], byPerson: [] });
  expect(report.days.every((day: { uses: number }) => day.uses === 0)).toBe(
    true,
  );
  expect(await call("find_skills", { query: "outline" })).not.toContain(
    "outline",
  );
  expect(await call("use_skill", { name: "outline" })).toContain("is archived");
  expect(await call("get_skill", { name: "outline" })).toMatch(/^Archived\./);
  expect((await change({ state: "active" })).status).toBe(200);
  expect(await (await owner.request(path)).json()).toMatchObject({
    state: "deprecated",
    reason: "Old",
  });
  expect((await link()).status).toBe(200);
  expect(await (await owner.request(path + "/versions")).json()).toHaveLength(
    1,
  );
});

test("chat apps see command-only skills in a separate notice during discovery", async () => {
  const owner = await person("Wren", "wren@alder.example");
  await owner.request("workspaces", "POST", { name: "Alder" });
  await db.client.delete(rateLimit);
  const save = await connector(owner.cookie);
  for (const [name, options] of [
    ["terminal", { cli: "draft" }],
    ["service", { mcp: "draft" }],
    ["either", { cli: "draft", mcp: "draft" }],
  ] as const) {
    expect(
      await save("save_skill", {
        name,
        description: "Prepare notes",
        instructions: "Draft",
        message: "Create",
        needs: [{ name: "Draft", ...options }],
      }),
    ).toContain("Saved");
  }
  let skillLines: string[][] | undefined;
  for (const agent of [
    "ChatGPT",
    "Claude",
    "Claude Code",
    "Other agent",
    "Pipit",
  ]) {
    await db.client.delete(rateLimit);
    const { token } = await connection(
      async (input, init) => app.fetch(new Request(input, init)),
      owner.cookie,
      agent,
    );
    async function rpc(method: string, params: object) {
      const r = await app.request("/mcp", {
        method: "POST",
        headers: {
          authorization: "Bearer " + token,
          accept: "application/json, text/event-stream",
          "content-type": "application/json",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      });
      return (await r.json()).result;
    }
    const chat = ["ChatGPT", "Claude"].includes(agent);
    const opening = (
      await rpc("initialize", {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: agent, version: "1" },
      })
    ).instructions;
    const find = (
      await rpc("tools/call", { name: "find_skills", arguments: {} })
    ).content[0].text;
    for (const listing of [opening, find]) {
      expect(listing).toContain("service");
      expect(listing).toContain("either");
      expect(
        listing.includes(
          "1 skill needs a command line (terminal). If you cannot run commands, tell the person they need a coding agent such as Claude Code or Codex.",
        ),
      ).toBe(chat);
    }
    if (chat) {
      for (const tool of ["get_skill", "use_skill"]) {
        const result = await rpc("tools/call", {
          name: tool,
          arguments: { name: "terminal" },
        });
        expect(result.isError).not.toBe(true);
        expect(result.content[0].text).toContain("the draft command");
      }
    }
    const lines = [
      opening.split("\n").filter((s: string) => s.startsWith("- ")),
      find.split("\n").filter((s: string) => s.includes(" · ")),
    ];
    skillLines ??= lines;
    expect(lines).toEqual(skillLines);
    expect(opening).toContain("- terminal:");
    expect(find).toContain("terminal ·");
    const filtered = await rpc("tools/call", {
      name: "find_skills",
      arguments: { query: "service" },
    });
    expect(filtered.content[0].text).not.toContain("need a command line");
    expect(filtered.content[0].text).not.toContain("terminal");
  }
});

test("command notices fit whole names in the opening budget", () => {
  const names = ["first", "second"];
  const all = commandLineNotice(names);
  const one = all.replace(", second", "");
  const none = one.replace(" (first)", "");
  expect(commandLineNotice(names, one.length)).toBe(one);
  expect(commandLineNotice(names, one.length - 1)).toBe(none);
});
