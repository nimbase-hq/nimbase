import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { unzipSync } from "fflate";
import { test, expect } from "vitest";
import { blob } from "../server/db/schema.js";
import { app, person, connector, db } from "./app.js";

test("versions, links and workspace copies retain attachment bytes until their last reference is removed", async () => {
  const owner = await person("Sedge", "sedge@fen.example");
  const visitor = await person("Lark", "lark@vale.example");
  await owner.request("workspaces", "POST", { name: "Fen" });
  await visitor.request("workspaces", "POST", { name: "Vale" });
  const bytes = new Uint8Array([0, 255, 254, 9]);
  const hash = createHash("sha256").update(bytes).digest("hex");
  const ref = { path: "icon.bin", hash, size: bytes.length };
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
  ).toEqual([ref]);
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
