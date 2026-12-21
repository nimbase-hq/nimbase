import { createHash } from "node:crypto";
import { blobStore } from "../server/blob-store.js";
import { sql, eq } from "drizzle-orm";
import { unzipSync } from "fflate";
import { test, expect } from "vitest";
import { blob, pendingUpload } from "../server/db/schema.js";
import { app, person, connector, connection, db } from "./app.js";

test("versions, links and workspace copies retain attachment bytes until their last reference is removed", async () => {
  const owner = await person("Sedge", "sedge@fen.example");
  const visitor = await person("Lark", "lark@vale.example");
  await owner.request("workspaces", "POST", { name: "Fen" });
  await visitor.request("workspaces", "POST", { name: "Vale" });
  const bytes = new Uint8Array([0, 255, 254, 9]);
  const hash = createHash("sha256").update(bytes).digest("hex");
  const ref = { path: "icon.bin", hash, size: bytes.length };
  await db.client.transaction(async (tx) => {
    await blobStore(tx).has([hash], true);
    const held = await tx.execute(
      sql`select 1 from pg_locks where locktype='advisory' and pid=pg_backend_pid() and granted`,
    );
    expect(held.rows).toHaveLength(1);
  });
  const files = [
    {
      path: "SKILL.md",
      content: "---\nname: sketch\ndescription: Draw shapes\n---\nDraw.",
    },
  ];
  const save = () =>
    owner.request("skills/sketch/files", "PUT", {
      files,
      attachments: [ref],
      message: "Add icon",
    });
  expect(await (await save()).json()).toMatchObject({
    message: "Prepare and upload missing attachments before saving.",
  });
  await owner.request("blobs/prepare", "POST", [{ hash, size: bytes.length }]);
  expect(
    (
      await app.request("/api/blobs/" + hash, {
        method: "PUT",
        body: bytes,
        headers: { cookie: owner.cookie },
      })
    ).status,
  ).toBe(204);
  expect((await save()).status).toBe(200);
  expect(
    await (await visitor.request("blobs/prepare", "POST", [ref])).json(),
  ).toMatchObject([{ hash, target: { method: "PUT" } }]);
  expect(
    (
      await visitor.request("skills/sketch/files", "PUT", {
        files,
        attachments: [ref],
        message: "Add icon",
      })
    ).status,
  ).toBe(400);
  await owner.request("stacks", "POST", {
    name: "kit",
    description: "Sketch kit",
  });
  await owner.request("stacks/kit", "PUT", { skills: ["sketch"] });
  const call = await connector(owner.cookie);
  for (const tool of ["use_skill", "get_skill"]) {
    expect(await call(tool, { name: "sketch" })).toContain(
      "icon.bin (binary, 4 bytes)",
    );
    const note = await call(tool, { name: "sketch", file: ref.path });
    const url = new URL(note.split(" ").at(-1)!);
    expect(
      new Uint8Array(await (await app.request(url.pathname)).arrayBuffer()),
    ).toEqual(bytes);
  }
  await call("save_skill", {
    name: "sketch",
    description: "Draw shapes",
    instructions: "Draw.",
    message: "Remove icon",
    delete_files: [ref.path],
  });
  expect(
    (await (await owner.request("skills/sketch")).json()).attachments,
  ).toEqual([]);
  expect(
    (await (await owner.request("skills/sketch/versions/1")).json())
      .attachments,
  ).toEqual([{ ...ref, executable: false }]);
  expect(
    (await owner.request("skills/sketch/restore", "POST", { version: 1 }))
      .status,
  ).toBe(200);
  const skillLink = await (
    await owner.request("skills/sketch/link", "PUT", { enabled: true })
  ).json();
  const stackLink = await (
    await owner.request("stacks/kit/link", "PUT", { enabled: true })
  ).json();
  const skillPath = "/api/public/skills/" + skillLink.token;
  const stackPath = "/api/public/stacks/" + stackLink.token;
  for (const path of [skillPath, stackPath + "/skills/sketch"]) {
    const response = await app.request(path + "/attachments/" + hash);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
  }
  for (const [response, path] of [
    [await app.request(skillPath + "/download"), "sketch/icon.bin"],
    [await app.request(stackPath + "/download"), "skills/sketch/icon.bin"],
    [
      await owner.request("workspace/export"),
      "stacks/kit/skills/sketch/icon.bin",
    ],
  ] as const) {
    expect(
      unzipSync(new Uint8Array(await response.arrayBuffer()))[path],
    ).toEqual(bytes);
  }
  expect(
    (
      await visitor.request("imports/stack/" + stackLink.token, "POST", {
        name: "copied",
        names: ["sketch"],
      })
    ).status,
  ).toBe(201);
  expect(
    (await owner.request("workspace", "DELETE", { name: "Fen" })).status,
  ).toBe(204);
  expect(
    new Uint8Array(
      await (
        await visitor.request("skills/sketch/attachments/" + hash)
      ).arrayBuffer(),
    ),
  ).toEqual(bytes);
  expect((await visitor.request("account", "DELETE")).status).toBe(204);
  expect(
    await db.client
      .select({ hash: blob.hash })
      .from(blob)
      .where(eq(blob.hash, hash)),
  ).toEqual([]);
});

test("pending bytes expire, count against the owner's quota and cannot authorize a text reference before upload", async () => {
  const owner = await person("Reed", "reed@brook.example");
  await owner.request("workspaces", "POST", { name: "Brook" });
  const content = "---\nname: reed\ndescription: Guide\n---\nRead.";
  const hash = createHash("sha256").update(content).digest("hex");
  const ref = { path: "SKILL.md", hash, size: Buffer.byteLength(content) };
  const prepare = (refs: { hash: string; size: number }[]) =>
    owner.request("blobs/prepare", "POST", refs);
  expect(
    (
      await prepare(
        Array.from({ length: 17 }, (_, i) => ({
          hash: i.toString(16).padStart(64, "0"),
          size: 3 * 1048576,
        })),
      )
    ).status,
  ).toBe(413);
  expect((await prepare([ref])).status).toBe(200);
  expect(
    (
      await app.request("/api/blobs/" + hash, {
        method: "PUT",
        headers: { cookie: owner.cookie },
        body: content,
      })
    ).status,
  ).toBe(204);
  const other = await person("Ash", "ash@woods.example");
  await other.request("workspaces", "POST", { name: "Woods" });
  expect(
    await (await other.request("blobs/prepare", "POST", [ref])).json(),
  ).toMatchObject([{ target: { method: "PUT" } }]);
  expect(
    (
      await other.request("skills/reed/files", "PUT", {
        files: [ref],
        message: "Save",
      })
    ).status,
  ).toBe(400);
  await db.client
    .update(pendingUpload)
    .set({ createdAt: new Date(0) })
    .where(eq(pendingUpload.hash, hash));
  expect((await prepare([])).status).toBe(200);
  expect(
    await db.client.select().from(blob).where(eq(blob.hash, hash)),
  ).toEqual([]);
  expect(
    (
      await owner.request("skills/reed/files", "PUT", {
        files: [
          { path: "SKILL.md", content },
          { path: "config/.env.local", content: "private" },
        ],
        message: "Save",
      })
    ).status,
  ).toBe(400);
});

test("archived project attachments require a locked version and stacks identify archived members", async () => {
  const owner = await person("Ibis", "ibis@reeds.example");
  await owner.request("workspaces", "POST", { name: "Reeds" });
  const bytes = new Uint8Array([0, 9]);
  const hash = createHash("sha256").update(bytes).digest("hex");
  await owner.request("blobs/prepare", "POST", [{ hash, size: bytes.length }]);
  await app.request("/api/blobs/" + hash, {
    method: "PUT",
    body: bytes,
    headers: { cookie: owner.cookie },
  });
  await owner.request("skills/reeds/files", "PUT", {
    files: [
      {
        path: "SKILL.md",
        content: "---\nname: reeds\ndescription: Guide\n---\nRead.",
      },
    ],
    attachments: [{ hash, size: bytes.length, path: "icon.bin" }],
    message: "Add guide",
  });
  await owner.request("stacks", "POST", {
    name: "kit",
    description: "Guide kit",
  });
  await owner.request("stacks/kit", "PUT", { skills: ["reeds"] });
  await owner.request("skills/reeds/state", "PUT", { state: "archived" });
  const { token } = await connection(
    async (input, init) => app.fetch(new Request(input, init)),
    owner.cookie,
    "Nimbase CLI",
  );
  const get = (path: string) =>
    app.request("/api/" + path, {
      headers: { authorization: "Bearer " + token },
    });
  const path = "skills/reeds/attachments/" + hash + "?version=0.1.0";
  expect((await get(path)).status).toBe(404);
  expect(
    new Uint8Array(await (await get(path + "&locked=1")).arrayBuffer()),
  ).toEqual(bytes);
  expect(await (await get("stacks/kit/members")).json()).toEqual({
    names: [],
    archived: ["reeds"],
    skipped: 0,
  });
});
