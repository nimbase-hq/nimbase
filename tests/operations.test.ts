import { expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { app, connector, db, person } from "./app.js";
import {
  membership,
  skillUse,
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
    "Saved v1 at " + origin + "/skills/outline and added to writing.",
  );
  expect(
    await call("save_skill", {
      ...draft,
      instructions: "Revise",
      stack: "writing",
    }),
  ).toBe("Saved v2 at " + origin + "/skills/outline");
  expect(await call("get_skill", { name: "outline", version: 1 })).toBe(
    "outline · v1 of 2 · you can edit\nDescription: Outline notes\nStacks: writing\nShared with: No one\nPublic link: off\n\nDraft\n\nOther files, read with get_skill and file:\n- sample.txt",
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
    "Nimbase skill: outline · v2\n\nRevise\n\nOther files, read with use_skill and file:\n- sample.txt",
  );
  expect(await db.client.$count(skillUse)).toBe(1);
  expect(await call("list_stacks")).toBe(
    "writing · on · 1 skill · you can edit · Writing notes",
  );
  expect(await call("get_stack", { name: "writing" })).toBe(
    "writing · on for you · you can edit\nDescription: Writing notes\nShared with: No one\nPublic link: off\nSkills, in order:\n1. outline · Outline notes · v2",
  );
  await owner.request("stacks/writing/access", "PUT", {
    grants: [{ kind: "user", id: reader.userId, level: "use" }],
  });
  expect(await read("get_stack", { name: "writing" })).toBe(
    "writing · off for you · you can use\nDescription: Writing notes\nSkills, in order:\n1. outline · Outline notes · v2",
  );
  expect(await read("list_stacks")).toBe(
    "writing · off · 1 skill · you can use · Writing notes · new",
  );
  expect(await read("get_skill", { name: "outline" })).toBe(
    "outline · v2 · you can use\nDescription: Outline notes\nStacks: writing\nAgents do not get this skill because the writing stack is off for this person. Turn it on with set_stack_on only if they agree, or tell them you did.\n\nRevise\n\nOther files, read with get_skill and file:\n- sample.txt",
  );
  expect(await read("find_skills")).toBe(
    "Not listed: 1 skill in a stack that is off for you (writing). If it may fit, tell the person which stack it is in. Turn the stack on with set_stack_on only if they agree, or tell them you did.",
  );
  expect(await read("find_skills", { stack: "writing" })).toBe(
    "writing is off for you, so your agents do not get these skills. Turn it on with set_stack_on only if the person agrees, or tell them you did.\noutline · Outline notes · v2",
  );
  expect(await read("find_skills", { stack: "absent" })).toBe(
    "Stack not found. Call list_stacks to see your stacks.",
  );
  expect(await read("set_stack_on", { name: "writing", on: true })).toBe(
    "writing is now on for you. If the person did not ask for this, tell them.",
  );
  expect(await read("find_skills", { stack: "writing" })).toBe(
    "outline · Outline notes · v2",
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
    "Saved revise v1 at " + origin + "/skills/revise and added to writing.",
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
    "1. revise · Revise notes · v1\n2. outline · Outline notes · v2",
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
    "outline · v2 ·",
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
    "Nimbase skill: review-notes · v1\n\nCheck the observed result.",
  );
  expect(await db.client.$count(skillUse)).toBe(beforeUses + 1);
});
