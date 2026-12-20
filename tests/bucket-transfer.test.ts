import { test, expect, vi, afterAll } from "vitest";
import { app, person, db } from "./app.js";
import { run } from "../cli/run.js";
import { eq } from "drizzle-orm";
import { blob, pendingUpload } from "../server/db/schema.js";
import { blobStore, digest } from "../server/blob-store.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fs from "node:fs/promises";
import { unzipSync } from "fflate";
const fake = await vi.hoisted(async () => {
  const { fakeBucket } = await import("./fake-bucket.js");
  return fakeBucket();
});
vi.mock("../server/env.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../server/env.js")>();
  return {
    ...original,
    env: {
      ...original.env,
      S3_ENDPOINT: fake.endpoint,
      S3_BUCKET: "transfer",
      S3_ACCESS_KEY_ID: "fixture-access",
      S3_SECRET_ACCESS_KEY: "fixture-secret-key",
    },
  };
});
afterAll(() => fake.close());
test("publishes, syncs and exports a ten megabyte attachment", async () => {
  const user = await person("Fern", "fern@grove.example");
  await user.request("workspaces", "POST", { name: "Grove" });
  const old = Buffer.from([0, 2, 8]);
  await db.client.insert(blob).values({
    binary: true,
    content: old.toString("base64"),
    hash: digest(old),
    size: old.length,
  });
  expect(await blobStore(db.client).get(digest(old))).toEqual(old);
  const home = await fs.mkdtemp(join(tmpdir(), "nimbase-transfer-"));
  try {
    const folder = join(home, ".agents", "skills", "sketch");
    await fs.mkdir(folder, { recursive: true });
    await fs.mkdir(join(home, ".nimbase"));
    await fs.writeFile(
      join(home, ".nimbase", "auth.json"),
      JSON.stringify({
        address: "http://localhost:5173",
        accessToken: "fixture",
        expiry: Date.now() + 60000,
      }),
    );
    const bytes = Buffer.alloc(10 * 1048576);
    await fs.writeFile(
      join(folder, "SKILL.md"),
      "---\nname: sketch\ndescription: Draw shapes\n---\nDraw.",
    );
    await fs.writeFile(join(folder, "icon.bin"), bytes);
    const message: string[] = [];
    const command = (args: string[]) =>
      run(args, {
        home,
        env: {},
        terminal: false,
        write: (s) => message.push(s),
        error: (s) => message.push(s),
        fetch: async (input, init) => {
          if (String(input).startsWith(fake.endpoint)) {
            const headers = new Headers(init?.headers);
            expect(headers.has("authorization") || headers.has("cookie")).toBe(
              false,
            );
            return fetch(input, init);
          }
          const headers = new Headers(init?.headers);
          headers.delete("authorization");
          headers.set("cookie", user.cookie);
          return app.request(String(input), { ...init, headers });
        },
      });
    expect(await command(["publish", "sketch"]), message.join("\n")).toBe(0);
    await fs.rm(folder, { recursive: true });
    expect(await command(["sync", "--yes"]), message.join("\n")).toBe(0);
    expect(digest(await fs.readFile(join(folder, "icon.bin")))).toBe(
      digest(bytes),
    );
    const visitor = await person("Sedge", "sedge@valley.example");
    await visitor.request("workspaces", "POST", { name: "Valley" });
    const detail = await (await user.request("skills/sketch")).json();
    const refs = [
      detail.attachments[0],
      {
        path: "SKILL.md",
        hash: digest(Buffer.from(detail.files[0].content)),
        size: Buffer.byteLength(detail.files[0].content),
      },
    ];
    expect(
      await (await visitor.request("blobs/prepare", "POST", refs)).json(),
    ).toMatchObject(
      refs.map(({ hash }) => ({ hash, target: { method: "PUT" } })),
    );
    for (const manifest of [
      { files: [refs[1]] },
      { files: detail.files, attachments: [refs[0]] },
    ])
      expect(
        (
          await visitor.request("skills/sketch/files", "PUT", {
            ...manifest,
            message: "Save",
          })
        ).status,
      ).toBe(400);
    const abandoned = Buffer.from([0, 7, 1]),
      unused = Buffer.from([0, 7, 2]);
    const targets = await (
      await visitor.request(
        "blobs/prepare",
        "POST",
        [abandoned, unused].map((bytes) => ({
          hash: digest(bytes),
          size: bytes.length,
        })),
      )
    ).json();
    for (const [i, { target }] of targets.entries())
      expect(
        (await fetch(target.url, { ...target, body: [abandoned, unused][i] }))
          .status,
      ).toBe(200);
    expect(
      await (
        await visitor.request("blobs/prepare", "POST", [
          { hash: digest(abandoned), size: abandoned.length },
        ])
      ).json(),
    ).toEqual([{ hash: digest(abandoned), stored: true }]);
    await db.client
      .update(pendingUpload)
      .set({ createdAt: new Date(0) })
      .where(eq(pendingUpload.userId, visitor.userId));
    expect((await visitor.request("blobs/prepare", "POST", [])).status).toBe(
      200,
    );
    for (const path of [
      "/transfer/blobs/" + digest(abandoned),
      new URL(targets[1].target.url).pathname,
    ])
      expect(
        (
          await fetch(fake.endpoint + path, {
            headers: { authorization: "fixture" },
          })
        ).status,
      ).toBe(404);
    const archive = await user.request("skills/sketch/download");
    expect(
      digest(
        unzipSync(new Uint8Array(await archive.arrayBuffer()))[
          "sketch/icon.bin"
        ],
      ),
    ).toBe(digest(bytes));
  } finally {
    await fs.rm(home, { recursive: true, force: true });
  }
});
