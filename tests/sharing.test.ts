import { expect, test } from "vitest";
import { app, auth, connection, db, person } from "./app.js";
import { createApp } from "../server/app.js";
import { gzipTar } from "./tar.js";
import { eq } from "drizzle-orm";
import {
  membership,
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
  return async (name: string, args = {}) => {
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
  await owner.request("workspaces", "POST", { name: "Fern" });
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
        ["fern/kit/hooks/hooks.json", "{}"],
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
    await importLink(plugin, { stack: "kit", names: ["notes", "old"] }),
  ).toContain("/stacks/kit");
  const update = (args = {}) =>
    call("update_from_source", { kind: "stack", name: "kit", ...args });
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
  expect(await update({ update: ["notes"], add: ["new"] })).toContain(
    "notes is archived. Restore it first.",
  );
  expect(await call("get_stack", { name: "kit" })).toContain("new ·");
  await owner.request("skills/notes/state", "PUT", { state: "active" });
  await call("save_stack", { name: "kit", remove_skills: ["new"] });
  await owner.request("skills/new", "DELETE");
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
  expect(await update()).toContain(warning);
  expect(await call("get_stack", { name: "kit" })).toContain("old ·");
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
    await update({ add: ["extra"], update: ["new"], remove: ["old"] }),
  ).toContain("remove · old");
  expect(await update({ dry_run: true })).toBe("Already up to date.");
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
