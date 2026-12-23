import { digest } from "../server/blob-store.js";
import { expect, test } from "vitest";
import { app, connector, db, person } from "./app.js";
import { membership } from "../server/db/schema.js";

test("a private name answers exactly like the same missing name", async () => {
  const owner = await person("Reed", "reed@marsh.example");
  const reader = await person("Lark", "lark@marsh.example");
  const ws = await (
    await owner.request("workspaces", "POST", { name: "Marsh" })
  ).json();
  await db.client
    .insert(membership)
    .values({ workspaceId: ws.id, userId: reader.userId, role: "member" });
  const call = await connector(reader.cookie);
  const name = "draft";
  const content = "Private draft notes";
  const hash = digest(Buffer.from(content));
  const ref = { hash, size: Buffer.byteLength(content) };
  const { value } = await (
    await owner.request("access-tokens", "POST", { name: "Fixture" })
  ).json();
  expect(
    await call("save_stack", { name: "writing", description: "Writing notes" }),
  ).toContain("Saved");
  const link = await call("set_public_link", {
    kind: "stack",
    name: "writing",
    on: true,
  });
  expect(link).toContain("/k/");
  const requests: [string, string, unknown?][] = [
    ["blobs/prepare", "POST", [ref]],
    [
      "skills/revise/files",
      "PUT",
      { files: [{ ...ref, path: "sample.txt" }], base: 1, message: "Revise" },
    ],
    ...[
      "skills/draft",
      "skills/draft?window=30",
      "skills/draft/download",
      "skills/draft/versions",
      "skills/draft/versions/1",
      "skills/draft/attachments/" + hash,
      "stacks/draft",
      "stacks/draft/download",
      "stacks/draft/plugin-file?path=sample",
      "stacks/draft/members",
      "stacks/draft/repos",
    ].map((p): [string, string] => [p, "GET"]),
    [
      "skills/draft",
      "PUT",
      { description: "Outline notes", instructions: "Draft" },
    ],
    [
      "skills/draft/item",
      "PUT",
      {
        kind: "agent",
        name,
        description: "Outline notes",
        instructions: "Draft",
      },
    ],
    ["skills/draft/state", "PUT", { state: "archived" }],
    ["skills/draft/files", "PUT", { files: [], base: 1, message: "Revise" }],
    ["stacks/draft/repos", "POST", {}],
    ["stacks/draft/repos/available", "GET"],
    ["stacks/draft/repos/update", "POST", {}],
    ["stacks/draft/repos/absent", "GET"],
    ["stacks/draft/repos/absent", "DELETE"],
    ["stacks/draft/repos/absent/skills/draft/reset", "POST", {}],
    ["stacks/draft/repos/absent/skills/draft/promote", "POST", {}],
    [
      "stacks/draft/code-update",
      "POST",
      { accept: false, fingerprint: "missing" },
    ],
    ["stacks/draft/update-from-origin/preview", "POST", {}],
    [
      "stacks/draft/update-from-origin",
      "POST",
      { sha: "missing", add: [], update: [], remove: [] },
    ],
    ["skills/draft/restore", "POST", { version: 1 }],
    ["skills/draft/update-from-origin", "POST", {}],
    ["stacks/draft", "PUT", { description: "Outline notes" }],
    ["stacks/draft/state", "PUT", { on: true }],
    ...["skills", "stacks"].flatMap((kind): [string, string, unknown?][] => [
      [kind + "/draft", "DELETE"],
      [kind + "/draft/access", "GET"],
      [kind + "/draft/access", "PUT", { grants: [] }],
      [kind + "/draft/link", "PUT", { enabled: true }],
      [kind + "/draft/invite-share", "POST", { email: "fern@marsh.example" }],
      [kind + "/draft/pending/absent", "PATCH", { level: "use" }],
    ]),
  ];
  const calls: [string, object][] = [
    ...[
      "get_skill",
      "use_skill",
      "skill_history",
      "get_stack",
      "save_stack",
    ].map((op): [string, object] => [op, { name }]),
    ["save_stack", { name: "writing" }],
    ["restore_skill", { name, version: 1 }],
    ["get_skill", { name, version: 1 }],
    ["get_skill", { name, file: "sample" }],
    ["use_skill", { name, file: "sample" }],
    [
      "save_skill",
      {
        name: "example",
        stack: name,
        description: "Outline notes",
        instructions: "Draft",
        message: "Create",
      },
    ],
    ["list_stack_repos", { stack: name }],
    ["update_stack_repos", { stack: name }],
    [
      "resolve_repo_edit",
      { stack: name, repo: "marsh/notes", skill: name, action: "use_shared" },
    ],
    [
      "add_stack_to_repos",
      { stack: name, repos: ["marsh/notes"], folder: "skills" },
    ],
    ["get_usage", { skill: name }],
    ["find_skills", { stack: name }],
    ["upload_link", { stack: name }],
    ["set_stack_on", { name, on: true }],
    ...["skill", "stack"].flatMap((kind): [string, object][] => [
      ["share", { kind, name, with: "workspace", level: "use" }],
      ["delete", { kind, name }],
      ["update_from_source", { kind, name, dry_run: true }],
      ["set_public_link", { kind, name, on: true }],
    ]),
    ...["add_skills", "order", "remove_skills"].map(
      (field): [string, object] => [
        "save_stack",
        { name: "writing", [field]: [name] },
      ],
    ),
  ];
  async function responses() {
    const results = [];
    for (const [path, method, body] of requests) {
      const r = await reader.request(path, method, body);
      results.push([path, method, r.status, await r.text()]);
    }
    for (const path of [
      "skills/draft/versions/1",
      "skills/draft/attachments/" + hash + "?version=1",
      "stacks/draft/members",
    ]) {
      const r = await app.request("/api/" + path, {
        headers: { authorization: "Bearer " + value },
      });
      results.push([path, r.status, await r.text()]);
    }
    for (const [op, args] of calls)
      results.push([op, args, await call(op, args)]);
    return results;
  }
  const missing = await responses();
  expect(
    (
      await owner.request("skills", "POST", {
        name,
        description: "Outline notes",
        instructions: "Draft",
        files: [{ path: "sample.txt", content }],
      })
    ).ok,
  ).toBe(true);
  expect(
    (
      await owner.request("stacks", "POST", {
        name,
        description: "Writing notes",
      })
    ).ok,
  ).toBe(true);
  expect(
    (
      await owner.request("skills/draft/access", "PUT", {
        grants: [{ kind: "user", id: reader.userId, level: "edit" }],
      })
    ).ok,
  ).toBe(true);
  expect(
    await call("save_stack", { name: "writing", add_skills: [name] }),
  ).toContain("Added: draft");
  expect(
    (await owner.request("skills/draft/access", "PUT", { grants: [] })).ok,
  ).toBe(true);
  expect(await responses()).toEqual(missing);
});
