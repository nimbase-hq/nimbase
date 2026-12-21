import { connector as cliConnector } from "../cli/connector.js";
import { expect, test } from "vitest";
import { app, auth, connection, db, person } from "./app.js";
import { createApp } from "../server/app.js";
import { gzipTar } from "./tar.js";
import { eq } from "drizzle-orm";
import {
  membership,
  rateLimit,
  githubInstallation,
  githubRepo,
  stack,
  skill,
} from "../server/db/schema.js";
async function connector(cookie: string, server = app) {
  const { token } = await connection(
    async (input, init) => server.fetch(new Request(input, init)),
    cookie,
  );
  const call = async (name: string, args = {}) => {
    const response = await server.request("/mcp", {
      method: "POST",
      headers: {
        authorization: "Bearer " + token,
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    });
    expect(response.status).toBe(200);
    return String((await response.json()).result.content[0].text);
  };
  return Object.assign(call, { token });
}

test("patch one grant and publish skill and stack links", async () => {
  const owner = await person("Rowan", "rowan@fenmere.example"),
    reader = await person("Aster", "aster@fenmere.example");
  const ws = await (
    await owner.request("workspaces", "POST", { name: "Fenmere" })
  ).json();
  await db.client
    .insert(membership)
    .values({ workspaceId: ws.id, userId: reader.userId, role: "member" });
  await owner.request("teams", "POST", { name: "Support" });
  const call = await connector(owner.cookie),
    read = await connector(reader.cookie);
  await call("save_stack", { name: "writing", description: "Writing notes" });
  await call("save_skill", {
    name: "outline",
    description: "Outline notes",
    instructions: "Draft",
    message: "Draft",
    stack: "writing",
  });
  for (const [kind, name, path] of [
    ["stack", "writing", "k"],
    ["skill", "outline", "s"],
  ]) {
    const share = (target: string, level: string) =>
      call("share", { kind, name, with: target, level });
    for (const target of ["workspace", "Support", "aster@fenmere.example"]) {
      for (const level of ["use", "edit", "use"])
        expect(await share(target, level)).toBe(
          target + " can now " + level + " " + name + ".",
        );
      expect(
        await read("share", { kind, name, with: "workspace", level: "edit" }),
      ).not.toContain("can now");
      expect(
        await read("set_public_link", { kind, name, on: true }),
      ).not.toContain("Anyone with");
      expect(await share(target, "none")).toBe(
        target + " no longer has access to " + name + ".",
      );
      expect(await share(target, "none")).toContain(target + " has no grant");
    }
    expect(await share("Absent", "edit")).toContain("Member or team not found");
    expect(await call("set_public_link", { kind, name, on: true })).toMatch(
      new RegExp("http://localhost:5173/" + path + "/[A-Za-z0-9_-]+$"),
    );
    expect(await call("set_public_link", { kind, name, on: false })).toBe(
      "The public link for " + name + " is off.",
    );
  }
  const viewer = await person("Ash", "ash@fenmere.example");
  await db.client
    .insert(membership)
    .values({ workspaceId: ws.id, userId: viewer.userId, role: "member" });
  const view = await connector(viewer.cookie);
  const grantOutline = (level: string) =>
    call("share", {
      kind: "skill",
      name: "outline",
      with: "aster@fenmere.example",
      level,
    });
  await grantOutline("edit");
  await read("save_stack", {
    name: "review",
    description: "Review notes",
    add_skills: ["outline"],
  });
  expect(
    await read("share", {
      kind: "stack",
      name: "review",
      with: "ash@fenmere.example",
      level: "use",
    }),
  ).toContain("can now use review");
  expect(await view("get_skill", { name: "outline" })).toContain(
    "Outline notes",
  );
  await grantOutline("use");
  expect(await view("get_skill", { name: "outline" })).not.toContain(
    "Outline notes",
  );
  expect(
    await read("set_public_link", { kind: "stack", name: "review", on: true }),
  ).toBe("You cannot publish outline.");
  await owner.request("workspace", "PATCH", { publicLinks: false });
  expect(
    await call("set_public_link", { kind: "stack", name: "writing", on: true }),
  ).toContain("an admin can allow them in the workspace settings");

  for (const [kind, name] of [
    ["stack", "writing"],
    ["skill", "outline"],
  ])
    expect(await call("update_from_source", { kind, name })).toContain(
      "has no import source",
    );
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

  await db.client
    .update(skill)
    .set({ repoId: repo.id, folder: "outline" })
    .where(eq(skill.name, "outline"));
  for (const [kind, name] of [
    ["stack", "writing"],
    ["skill", "outline"],
  ])
    expect(await call("update_from_source", { kind, name })).toContain(
      "An admin can sync it from the web app",
    );
  expect(
    await call("share", {
      kind: "stack",
      name: "writing",
      with: "workspace",
      level: "edit",
    }),
  ).toBe("Connected stacks grant can use access.");
});
test("preview imports and follow their sources", async () => {
  const owner = await person("Wren", "wren@fern.example");
  const ws = await (
    await owner.request("workspaces", "POST", { name: "Fern" })
  ).json();
  let revision = 1;
  const root = "https://github.com/fern/library/tree/main",
    plugin = root + "/kit",
    single = plugin + "/skills/notes";
  const server = createApp(db, auth, null, async () => {
    const doc = (name: string) =>
      "---\nname: " +
      name +
      "\ndescription: Writing notes\n---\nRevision " +
      revision;
    return new Response(
      gzipTar([
        ["pax", "52 comment=" + String(revision).repeat(40) + "\n", "g"],
        [
          "fern/.claude-plugin/marketplace.json",
          JSON.stringify({ plugins: [{ name: "kit", source: "./kit" }] }),
        ],
        [
          "fern/kit/.claude-plugin/plugin.json",
          JSON.stringify({ name: "kit", description: "Writing tools" }),
        ],
        ...(revision === 4
          ? []
          : [
              [
                "fern/kit/hooks/hooks.json",
                revision === 1 ? "{}" : JSON.stringify({ command: "watch" }),
              ] as [string, string],
            ]),
        ...[
          "notes",
          revision === 1 ? "old" : "new",
          ...(revision === 3 ? ["extra"] : []),
        ].map((n): [string, string] => [
          "fern/kit/skills/" + n + "/SKILL.md",
          doc(n),
        ]),
      ]),
    );
  });
  const call = await connector(owner.cookie, server);
  const importLink = (url: string, args = {}) =>
    call("import_from_github", { url, ...args });
  const member = await person("Ash", "ash@fern.example");
  await db.client
    .insert(membership)
    .values({ userId: member.userId, workspaceId: ws.id, role: "member" });
  const memberCall = await connector(member.cookie, server);
  expect(
    await memberCall("import_from_github", {
      url: plugin,
      stack: "kit",
      allow_code: "stale",
    }),
  ).toContain("An admin needs to import it.");
  expect(await importLink(plugin, { stack: "kit" })).toContain(
    "Ask the person",
  );
  expect(await importLink(plugin, { stack: "kit", dry_run: true })).toContain(
    "Runs code: 1 hook. Comes with",
  );
  const importCode = (await importLink(plugin, { stack: "kit" })).slice(-16);
  const submit = (cookie: string, allow_code: boolean) =>
    server.request("/api/imports/github", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({
        url: plugin,
        names: ["notes"],
        stack: { name: "kit", description: "Kit" },
        allow_code,
      }),
    });
  expect((await submit(member.cookie, true)).status).toBe(403);
  function cliImport(token: string) {
    return (...flags: string[]) =>
      cliConnector(
        "import-from-github",
        ["--url", plugin, "--stack", "cli-kit", ...flags],
        async (path, init) =>
          (
            await server.request(path, {
              ...init,
              headers: {
                ...init.headers,
                authorization: "Bearer " + token,
                "content-type": "application/json",
              },
            })
          ).json(),
        () => {},
      );
  }
  const memberImport = cliImport(memberCall.token),
    adminImport = cliImport(call.token);
  await expect(memberImport("--allow-code", importCode)).rejects.toThrow(
    "An admin needs to import it.",
  );
  await expect(adminImport("--allow-code", importCode)).rejects.toThrow(
    "Ask the person",
  );
  expect(importCode).toMatch(/^[0-9a-f]{16}$/);
  expect(await importLink(root)).toContain(plugin);
  expect(await importLink(plugin + "/skills", { dry_run: true })).toContain(
    "Folder of skills",
  );
  expect(await importLink(single, { dry_run: true })).toContain(
    "Skill\nnotes · Writing notes",
  );
  expect(await importLink(plugin, { dry_run: true })).toContain(
    "Left out · hooks",
  );
  expect(await call("find_skills")).not.toContain("notes ·");
  expect(await importLink(plugin + "/skills", { names: ["old"] })).toContain(
    "Imported 1 skill.",
  );
  expect(await importLink(single)).toContain("Imported 1");
  expect(await importLink(single)).toContain("already exists");
  expect(
    await importLink(plugin, {
      allow_code: importCode,
      stack: "kit",
      names: ["notes", "old"],
    }),
  ).toContain("/stacks/kit");
  const [legacy] = await db.client
    .select()
    .from(stack)
    .where(eq(stack.name, "kit"));
  await db.client
    .update(stack)
    .set({ acceptedSource: null })
    .where(eq(stack.id, legacy.id));
  expect(await call("list_stacks")).toContain(
    "Runs code: 1 hook. Comes with 2 skills and 2 other files.",
  );
  await db.client
    .update(stack)
    .set({ acceptedSource: legacy.acceptedSource })
    .where(eq(stack.id, legacy.id));
  const update = (args = {}) =>
    call("update_from_source", { kind: "stack", name: "kit", ...args });
  expect(await call("get_stack", { name: "kit" })).toContain(
    "Runs code: 1 hook. Comes with",
  );
  expect(await call("list_stacks")).toContain("Runs code: 1 hook. Comes with");
  expect(await update()).toBe("Already up to date.");
  await call("save_skill", {
    name: "notes",
    instructions: "Team notes",
    description: "Writing notes",
    message: "Edit",
  });
  const skillUpdate = (args = {}) =>
    call("update_from_source", { kind: "skill", name: "notes", ...args });
  expect(await skillUpdate({ dry_run: true })).toBe(
    "Already up to date. · edited by your team",
  );
  revision = 2;
  await owner.request("skills/notes/state", "PUT", { state: "archived" });
  expect(await importLink(single)).toContain(
    "notes is archived. Restore it first.",
  );
  expect(await call("list_stacks")).toContain("Comes with 1 skill and");
  const refusal = await update({ allow_code: importCode });
  expect(refusal).toContain("Ask the person");
  expect(refusal.slice(-16)).not.toBe(importCode);
  await expect(adminImport("--allow-code", importCode)).rejects.toThrow(
    "Ask the person",
  );
  expect(await update({ dry_run: true })).toContain("Changed hooks/hooks.json");
  expect(
    await update({
      allow_code: refusal.slice(-16),
      update: ["notes"],
      add: ["new"],
    }),
  ).toContain("Select the reviewed skill files together");
  expect(await call("get_stack", { name: "kit" })).not.toContain("new ·");
  await owner.request("skills/notes/state", "PUT", { state: "active" });
  const preview = await update({ dry_run: true });
  for (const line of [
    "Added · new",
    "notes · changed upstream · edited by your team. Update it too: your team's version stays in its history, and the result says how to merge the edits back.",
    "Removed · old",
  ])
    expect(preview).toContain(line);
  expect(await skillUpdate({ dry_run: true })).toContain(
    "Changed upstream · edited by your team. Update it too: your team's version stays in its history, and the result says how to merge the edits back.",
  );
  expect(await call("get_skill", { name: "notes" })).toContain("Team notes");
  const warning =
    "notes had edits from your team. They are in version v0.1.1. Read it and the new version with get_skill, then call save_skill with a version that keeps both the upstream change and your team's edit.";
  expect(
    await update({
      allow_code: refusal.slice(-16),
      add: ["new"],
      update: ["notes"],
      remove: ["old"],
    }),
  ).toContain(warning);
  expect(await call("get_stack", { name: "kit" })).not.toContain("old ·");
  expect(await skillUpdate()).toBe("Already up to date.");
  await call("save_skill", {
    name: "notes",
    instructions: "More team notes",
    description: "Writing notes",
    message: "Edit again",
  });
  revision = 3;
  expect(await skillUpdate()).toContain(warning.replace("v0.1.1", "v0.1.3"));
  expect(
    await update({
      allow_code: (await update()).slice(-16),
      add: ["extra"],
      update: ["new"],
      remove: [],
    }),
  ).toContain("add · extra");
  expect(await update({ dry_run: true })).toBe("Already up to date.");
  await expect(adminImport("--allow-code", refusal.slice(-16))).rejects.toThrow(
    "Ask the person",
  );
  const cliCode = (await importLink(plugin, { stack: "cli-kit" })).slice(-16);
  expect(await adminImport("--allow-code", cliCode)).toBe(0);
  revision = 4;
  await update({
    allow_code: (await update()).slice(-16),
    update: ["notes", "new"],
    remove: ["extra"],
  });
  expect(await call("get_stack", { name: "kit" })).not.toContain("Runs code:");
  expect(
    (await (await owner.request("stacks/kit")).json()).allowedAt,
  ).toBeNull();
});

test("pending shares reuse the invite and become grants on acceptance", async () => {
  const admin = await person("Wren", "wren@hollow.example");
  const editor = await person("Lark", "lark@hollow.example");
  const email = "reed@hollow.example";
  const guest = await person("Reed", email);
  const ws = await (
    await admin.request("workspaces", "POST", { name: "Hollow" })
  ).json();
  await db.client
    .insert(membership)
    .values({ workspaceId: ws.id, userId: editor.userId, role: "member" });
  for (const name of ["keep", "remove"]) {
    await admin.request("skills", "POST", {
      name,
      description: "Notes",
      instructions: "Draft",
    });
    const base = "skills/" + name;
    await admin.request(base + "/access", "PUT", {
      grants: [{ kind: "user", id: editor.userId, level: "edit" }],
    });
    expect(
      (await editor.request(base + "/invite-share", "POST", { email })).status,
    ).toBe(403);
    expect(
      (await admin.request(base + "/invite-share", "POST", { email })).status,
    ).toBe(200);
  }
  const original = (await (await admin.request("invites")).json()).invites[0];
  await admin.request("stacks", "POST", { name: "kit", description: "Notes" });
  expect(
    (await admin.request("stacks/kit/invite-share", "POST", { email })).status,
  ).toBe(200);
  expect(
    (
      await admin.request("stacks/kit/pending/" + original.id, "PATCH", {
        level: "edit",
      })
    ).status,
  ).toBe(200);
  const { invites } = await (await admin.request("invites")).json();
  expect(invites).toHaveLength(1);
  const pending = invites[0];
  expect(pending.token).toBe(original.token);
  expect(
    (
      await admin.request("skills/remove/pending/" + pending.id, "PATCH", {
        level: null,
      })
    ).status,
  ).toBe(200);
  expect(
    (await guest.request("invites/" + pending.token + "/accept", "POST"))
      .status,
  ).toBe(200);
  expect(
    (await (await guest.request("skills/keep/access")).json()).grants,
  ).toContainEqual(
    expect.objectContaining({ kind: "user", id: guest.userId, level: "use" }),
  );
  expect((await (await guest.request("stacks/kit/access")).json()).level).toBe(
    "edit",
  );
  expect((await guest.request("skills/remove")).status).toBe(404);
});

test("the CLI and connector select subagents by name and report workspace name clashes", async () => {
  const owner = await person("Hazel", "hazel@orchard.example");
  await owner.request("workspaces", "POST", { name: "Orchard" });
  const doc = (name: string) =>
    `---\nname: ${name}\ndescription: Review\n---\nRead.`;
  const server = createApp(
    db,
    auth,
    null,
    async () =>
      new Response(
        gzipTar([
          ["pax", "52 comment=" + "7".repeat(40) + "\n", "g"],
          ["root/plugin.json", '{"name":"grove"}'],
          ["root/skills/guide/SKILL.md", doc("guide")],
          ["root/agents/README.md", "Notes."],
          ...[
            "planner",
            "inspector",
            "taken-skill",
            "taken-agent",
            "taken-server",
          ].map((name): [string, string] => [
            "root/agents/" + name + ".md",
            doc(name),
          ]),
        ]),
      ),
  );
  await owner.request("skills", "POST", {
    name: "taken-skill",
    description: "Local",
    instructions: "Local.",
  });
  await owner.request("skills/taken-agent/item", "POST", {
    kind: "agent",
    name: "taken-agent",
    description: "Local",
    instructions: "Local.",
  });
  await owner.request("skills/taken-server/item", "POST", {
    kind: "mcp",
    name: "taken-server",
    server: { description: "Local", command: "local", secrets: [] },
  });
  await db.client.delete(rateLimit);
  const call = await connector(owner.cookie, server);
  const url = "orchard/grove";
  const preview = await call("import_from_github", { url, dry_run: true });
  expect(preview).toContain("Subagents: inspector, planner");
  for (const [name, label] of [
    ["taken-skill", "A skill"],
    ["taken-agent", "A subagent"],
    ["taken-server", "An MCP server"],
  ])
    expect(preview).toContain(
      name + " · Review · " + label + " with this name already exists",
    );
  const lines: string[] = [];
  await cliConnector(
    "import-from-github",
    [
      "--url",
      url,
      "--json",
      JSON.stringify({
        url,
        stack: "review",
        names: ["inspector", "taken-agent"],
      }),
    ],
    async (path, init) =>
      (
        await server.request(path, {
          ...init,
          headers: {
            ...init.headers,
            authorization: "Bearer " + call.token,
            "content-type": "application/json",
          },
        })
      ).json(),
    (s) => lines.push(s),
  );
  expect(lines.join("\n")).toContain("Subagents: inspector");
  expect(lines.join("\n")).not.toContain("Imported 0 skills.");
  expect(lines.join("\n")).not.toContain("Subagents: inspector, taken-agent");
  expect(lines.join("\n")).toContain(
    "taken-agent: A subagent with this name already exists",
  );
  expect((await owner.request("skills/planner")).status).toBe(404);
  expect(
    await call("import_from_github", { url, names: ["planner"] }),
  ).toContain("Import subagents as part of a stack.");
  expect(await call("find_skills")).not.toContain("planner");
  expect(
    await call("import_from_github", { url, names: ["guide"] }),
  ).not.toContain("kept as a plugin file");
  expect(
    await call("import_from_github", {
      url,
      stack: "another",
      names: ["inspector"],
    }),
  ).toContain("inspector: Already here. Added to stack.");
});
