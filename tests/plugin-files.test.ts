import { zipModes } from "../shared/zip-modes.js";
import { publicArchive, zipArchive } from "../server/public-import.js";
import { expect, test } from "vitest";
import { Ajv2020 } from "ajv/dist/2020.js";
import { unzipSync, zipSync, strFromU8, type ZippableFile } from "fflate";
import { eq } from "drizzle-orm";
import { app, auth, db, person } from "./app.js";
import { gzipTar } from "./tar.js";
import { readArchive } from "../web/lib/skill-archive.js";
import { createApp } from "../server/app.js";
import {
  blob,
  rateLimit,
  skillVersionFile,
  stackPluginFile,
} from "../server/db/schema.js";
import { digest, storageLimits } from "../server/blob-store.js";
import { pluginBytes, selectPluginFiles } from "../server/plugin-files.js";
import manifestSchema from "./schemas/plugin.schema.json";
import mcpSchema from "./schemas/mcp.schema.json";

test("only regular Unix zip entries carry an executable flag", () => {
  const entries = Object.fromEntries(
    Object.entries({
      dos: [0, 0o100755],
      link: [3, 0o120777],
      missing: [3, 0],
      script: [3, 0o104755],
      plain: [3, 0o104644],
    }).map(([name, [os, mode]]) => [
      name,
      [new Uint8Array(), { os, attrs: mode << 16 }] satisfies ZippableFile,
    ]),
  );
  expect(zipModes(zipSync(entries))).toEqual(
    new Map([
      ["script", true],
      ["plain", false],
    ]),
  );
});
test("a source plugin keeps current skills and sanitized plugin files through zip import and replacement", async () => {
  const owner = await person("Fern", "fern@bundle.example");
  await owner.request("workspaces", "POST", { name: "Grove" });
  let revision = 1;
  const source = createApp(
    db,
    auth,
    null,
    async () =>
      new Response(
        gzipTar([
          ["pax", "52 comment=" + String(revision).repeat(40) + "\n", "g"],
          [
            "root/.claude-plugin/plugin.json",
            JSON.stringify({
              name: "upstream",
              skills: "./packs",
              mcpServers: {
                local: { command: "sample", env: { TOKEN: "secret" } },
              },
            }),
          ],
          [
            "root/.mcp.json",
            JSON.stringify({
              mcpServers: {
                remote: {
                  url: "https://remote.example",
                  headers: { key: "secret" },
                },
              },
            }),
          ],
          ["root/.codex-plugin/marketplace.json", '{"plugins":[]}'],
          ["root/.env", "secret"],
          ["root/deploy.pem", "credential"],
          [
            "root/hooks/hooks.json",
            JSON.stringify({
              command:
                revision === 1
                  ? "${CLAUDE_PLUGIN_ROOT}/scripts/run.sh"
                  : "./bin/new",
            }),
          ],
          ["root/scripts/run.sh", "run", "0", 0o755],
          ["root/packs/leaf/scripts/check", "run", "0", 0o755],
          ["root/agents/leaf.md", "Review leaves."],
          ["root/commands/read.md", "Read leaves."],
          ["root/README.md", "Guide"],
          ["root/" + (revision === 1 ? "bin/data" : "bin/new"), "binary\0one"],
          [
            "root/packs/leaf/SKILL.md",
            "---\nname: leaf\ndescription: Read leaves\n---\nRead.",
          ],
          ["root/unused/extra/SKILL.md", "ignored"],
        ]),
      ),
  );
  const post = (path: string, body: unknown) =>
    source.request("/api/" + path, {
      method: "POST",
      headers: { cookie: owner.cookie, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  const imported = await (
    await post("imports/github", {
      url: "https://github.com/fern/kit",
      names: ["leaf"],
      stack: { name: "kit", description: "Leaves" },
    })
  ).json();
  expect(imported.imported).toEqual(["leaf"]);
  expect(imported.skipped.join(" ")).toContain("Removed env");
  await db.client
    .update(skillVersionFile)
    .set({ modeKnown: false })
    .where(eq(skillVersionFile.executable, false));
  await db.client
    .update(stackPluginFile)
    .set({ modeKnown: false })
    .where(eq(stackPluginFile.executable, false));
  expect(
    await (await post("stacks/kit/update-from-origin/preview", {})).json(),
  ).toMatchObject({ differs: false, pluginFilesChanged: false, changed: [] });
  const apply = await post("stacks/kit/update-from-origin", {
    sha: "1".repeat(40),
    add: [],
    update: [],
    remove: [],
  });
  expect(apply.status).toBe(200);
  expect(await (await owner.request("skills/leaf")).json()).toMatchObject({
    version: 1,
  });
  expect(
    await db.client
      .select({ known: stackPluginFile.modeKnown })
      .from(stackPluginFile)
      .where(eq(stackPluginFile.path, "bin/data")),
  ).toEqual([{ known: false }]);
  await owner.request("skills/leaf", "PUT", {
    description: "Read leaves",
    instructions: "Edited leaves.",
  });
  const summary = async (user: typeof owner) =>
    (await (await user.request("stacks/kit")).json()).pluginFiles;
  const first = await summary(owner);
  expect(first).toMatchObject({
    hooks: 1,
    hasHooks: true,
    paths: [
      ".claude-plugin/plugin.json",
      ".mcp.json",
      "agents/leaf.md",
      "bin/data",
      "commands/read.md",
      "hooks/hooks.json",
      "plugin.json",
      "scripts/run.sh",
    ],
  });
  const download = async (user: typeof owner) =>
    new Uint8Array(
      await (await user.request("stacks/kit/download")).arrayBuffer(),
    );
  const bytes = await download(owner);
  expect(
    (await readArchive(new File([bytes], "kit.zip"), [])).map((s) => s.name),
  ).toEqual(["leaf"]);
  const modes = zipModes(bytes);
  expect(modes.get("scripts/run.sh")).toBe(true);
  expect(modes.get("packs/leaf/scripts/check")).toBe(true);
  expect(
    (await readArchive(new File([bytes], "kit.zip"), []))[0].files.find(
      (f) => f.path === "scripts/check",
    )?.executable,
  ).toBe(true);
  const bundle = unzipSync(bytes);
  expect(JSON.parse(strFromU8(bundle[".claude-plugin/plugin.json"])).name).toBe(
    "kit",
  );
  expect(bundle[".codex-plugin/marketplace.json"]).toBeUndefined();
  expect(strFromU8(bundle["packs/leaf/SKILL.md"])).toContain("Edited leaves.");
  expect(strFromU8(bundle["bin/data"])).toBe("binary\0one");
  expect(
    JSON.parse(strFromU8(bundle[".mcp.json"])).mcpServers.remote.headers.key,
  ).toBe("");
  expect(
    JSON.parse(strFromU8(bundle[".claude-plugin/plugin.json"])).mcpServers.local
      .env.TOKEN,
  ).toBe("");
  const reader = await person("Cedar", "cedar@bundle.example");
  await reader.request("workspaces", "POST", { name: "Glade" });
  const form = new FormData();
  form.set("name", "kit");
  form.set("file", new File([bytes], "kit.zip"));
  const copy = await app.request("/api/imports/zip", {
    method: "POST",
    headers: { cookie: reader.cookie },
    body: form,
  });
  expect(await copy.json()).toMatchObject({ imported: ["leaf"] });
  expect(await summary(reader)).toEqual(first);
  expect(zipModes(await download(reader))).toEqual(modes);
  expect(unzipSync(await download(reader))).toEqual(bundle);
  revision++;
  expect(
    (
      await post("stacks/kit/update-from-origin", {
        sha: "2".repeat(40),
        add: [],
        update: [],
        remove: [],
      })
    ).status,
  ).toBe(200);
  expect((await summary(owner)).paths).toContain("bin/new");
  expect((await summary(owner)).paths).not.toContain("bin/data");
  expect((await summary(owner)).paths).not.toContain("scripts/run.sh");
  for (const user of [owner, reader])
    expect((await user.request("stacks/kit", "DELETE")).status).toBe(204);
  expect(
    await db.client
      .select()
      .from(blob)
      .where(eq(blob.hash, digest(Buffer.from("binary\0one")))),
  ).toEqual([]);
});

test("a local stack generates portable manifests and only remote MCP needs", async () => {
  const owner = await person("Aspen", "aspen@bundle.example");
  await owner.request("workspaces", "POST", { name: "Copse" });
  await owner.request("skills", "POST", {
    name: "leaf",
    description: "Read leaves",
    instructions: "Read.",
    files: [
      {
        path: "nimbase.json",
        content: JSON.stringify({
          needs: [
            { name: "local", mcp: "sample run" },
            { name: "remote", mcp: "https://remote.example/mcp" },
          ],
        }),
      },
    ],
  });
  await owner.request("stacks", "POST", { name: "kit", description: "Leaves" });
  await owner.request("stacks/kit", "PUT", { skills: ["leaf"] });
  const zip = unzipSync(
    new Uint8Array(
      await (await owner.request("stacks/kit/download")).arrayBuffer(),
    ),
  );
  const json = (path: string) => JSON.parse(strFromU8(zip[path]));
  const validator = new Ajv2020();
  expect(validator.validate(manifestSchema, json("plugin.json"))).toBe(true);
  expect(validator.validate(mcpSchema, json("mcp.json"))).toBe(true);
  expect(json(".claude-plugin/plugin.json")).toMatchObject({
    name: "kit",
    description: "Leaves",
  });
  expect(json(".mcp.json")).toEqual({
    mcpServers: { remote: { type: "http", url: "https://remote.example/mcp" } },
  });
  expect(Object.keys(json("mcp.json").mcpServers)).toEqual(["remote"]);
  expect(zip["skills/leaf/SKILL.md"]).toBeDefined();
});

test("plugin file limits keep higher priority files and break ties by path", async () => {
  const entries = Array.from({ length: storageLimits.files }, (_, i) => ({
    path: "themes/" + String(i).padStart(4, "0"),
    size: 1,
  }));
  const paths = [
    "plugin.json",
    "hooks/run",
    "mcp.json",
    "agents/a",
    "commands/c",
    "rules/r",
    "bin/s",
  ];
  const result = await selectPluginFiles(
    [...entries, ...paths.map((path) => ({ path, size: 1 }))],
    "",
    async (entries) => entries.map(() => Buffer.alloc(0)),
  );
  expect(result.files.slice(0, paths.length).map((f) => f.path)).toEqual(paths);
  expect(result.files).toHaveLength(storageLimits.files);
  expect(result.skipped).toEqual(
    entries.slice(-paths.length).map((e) => e.path),
  );
  const full = await selectPluginFiles(
    entries.map((e) => ({ ...e, size: storageLimits.attachment })),
    "",
    async (entries) => entries.map(() => Buffer.alloc(0)),
  );
  expect(full.files).toHaveLength(
    Math.floor(storageLimits.total / storageLimits.attachment),
  );
});

test("a manifest can point to a bare server map without a JSON extension", () => {
  const declared = new Set<string>();
  pluginBytes(
    "plugin.json",
    Buffer.from('{"mcpServers":"./configs/connect"}'),
    [],
    declared,
  );
  const source = {
    remote: {
      env: { TOKEN: "private" },
      headers: { Bearer: "private" },
      url: "https://fern:private@remote.example/path?apiKey=private&view=list",
      args: ["--token", "private", "--auth-header=private", "run"],
    },
  };
  expect(
    JSON.parse(
      pluginBytes(
        "configs/connect",
        Buffer.from(JSON.stringify(source)),
        [],
        declared,
      )!.toString(),
    ),
  ).toEqual({
    remote: {
      env: { TOKEN: "" },
      headers: { Bearer: "" },
      url: "https://remote.example/path?apiKey=&view=list",
      args: ["--token", "", "--auth-header=", "run"],
    },
  });
});

test("archive selections share one request budget across skills", async () => {
  const content = "---\nname: leaf\ndescription: Leaves\n---\nRead.";
  const paths = ["a", "b", "c"].map(
    (folder) => ["root/" + folder + "/SKILL.md", content] as [string, string],
  );
  const original = storageLimits.total;
  try {
    storageLimits.total = Buffer.byteLength(content);
    const tar = gzipTar([
      ["pax", "52 comment=" + "a".repeat(40) + "\n", "g"],
      ...paths,
    ]);
    await expect(
      publicArchive("fern/kit", async () => new Response(tar)),
    ).rejects.toThrow("Selected import files are too large.");
    const zip = zipSync(
      Object.fromEntries(
        paths.map(([path, data]) => [path, Buffer.from(data)]),
      ),
    );
    expect(() => zipArchive(zip, "kit")).toThrow("Archive is too large.");
  } finally {
    storageLimits.total = original;
  }
});

test("zip imports share the GitHub import rate limit and cap the request body", async () => {
  const owner = await person("Linden", "linden@brook.example");
  await owner.request("workspaces", "POST", { name: "Glen" });
  const request = (headers: Record<string, string>) =>
    app.request("/api/imports/zip", {
      method: "POST",
      headers: { cookie: owner.cookie, ...headers },
      body: new FormData(),
    });
  expect(
    (await request({ "content-length": String(25 * 1048576 + 1) })).status,
  ).toBe(413);
  await db.client.insert(rateLimit).values({
    key: "github-import:" + owner.userId,
    count: 10,
    lastRequest: Date.now(),
  });
  expect((await request({})).status).toBe(429);
});

test("repository plugins carry declared runtime files and two levels of references", async () => {
  const fixture: Record<string, string> = {
    "plugin.json": JSON.stringify({
      extensions: { "dev.sample": {} },
      hooks: "custom/config",
    }),
    "marketplace.json": JSON.stringify({ commands: "./extras" }),
    ".agents/plugins/index": "",
    ".cursor-plugin/marketplace.json": "{}",
    "extras/command": "",
    "custom/config": JSON.stringify({
      command: 'sh "${CLAUDE_PLUGIN_ROOT}/scripts/run.sh"',
      args: ["./keys/token.pem", "./../outside.sh"],
    }),
    "scripts/run.sh": 'source "${CLAUDE_PLUGIN_ROOT}/lib/util.sh"',
    "scripts/sibling": "",
    "lib/util.sh": 'source "${PLUGIN_ROOT}/third/unused"',
    "lib/sibling": "",
    "third/unused": "",
    "keys/token.pem": "",
    "keys/unrelated": "",
    "dev.sample/adapter": "",
    "unrelated.example/adapter": "",
    "LICENSE-MIT": "",
    NOTICE: "",
    "README.md": "",
    "docs/guide.md": "",
    "tests/test.ts": "",
    Makefile: "",
    "package.json": "{}",
    "bun.lock": "",
  };
  const select = async () => {
    const entries = Object.entries(fixture).map(([path, content]) => ({
      path: "kit/" + path,
      content,
    }));
    entries.push({ path: "outside.sh", content: "" });
    const result = await selectPluginFiles(entries, "kit", async (batch) =>
      batch.map((e) => Buffer.from(e.content)),
    );
    return result.files.map((f) => f.path).sort();
  };
  const expected = [
    "extras/command",
    "plugin.json",
    "custom/config",
    "scripts/run.sh",
    "scripts/sibling",
    "lib/util.sh",
    "lib/sibling",
    "dev.sample/adapter",
    "LICENSE-MIT",
    "NOTICE",
  ];
  expect(await select()).toEqual(expected.sort());
  fixture["scripts/worker.mjs"] = "";
  expect(await select()).toEqual(
    [...expected, "scripts/worker.mjs", "package.json", "bun.lock"].sort(),
  );
});
