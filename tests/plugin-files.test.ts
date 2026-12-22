import { agentMetadata } from "../shared/item-document.js";
import { zipModes } from "../shared/zip-modes.js";
import { publicArchive, zipArchive } from "../server/public-import.js";
import { expect, test, vi } from "vitest";
import { Ajv2020 } from "ajv/dist/2020.js";
import { unzipSync, zipSync, strFromU8, type ZippableFile } from "fflate";
import { eq } from "drizzle-orm";
import { app, auth, connector, db, person } from "./app.js";
import { gzipTar } from "./tar.js";
import { readArchive } from "../web/lib/skill-archive.js";
import { createApp } from "../server/app.js";
import {
  blob,
  membership,
  rateLimit,
  skillVersionFile,
  stackPluginFile,
  skill,
  stack,
} from "../server/db/schema.js";
import { digest, storageLimits } from "../server/blob-store.js";
import {
  runningCode,
  runningChanges,
  pluginBytes,
  selectPluginFiles,
  type SelectionScan,
} from "../server/plugin-files.js";
import manifestSchema from "./schemas/plugin.schema.json";
import mcpSchema from "./schemas/mcp.schema.json";

test.each([
  "HOOKS.JSON",
  ".MCP.json",
  "Mcp.json",
  "Settings.json",
  "Gemini-Extension.json",
  "Bin/tool",
  "Monitors/monitors.json",
  "hooks./hooks.json",
  "ho\u200coks/hooks.json",
  ".mcp\ufeff.json",
  "Ｈｏｏｋｓ/hooks.json",
  ".codex-plugin/Plugin.json",
  ".cursor-plugin/Plugin.json",
  "Hooks/SKILL.md",
  "BIN/SKILL.md",
])("reviews host path %s", (path) => {
  expect(
    runningCode([
      { path, content: JSON.stringify({ hooks: { command: "echo ok" } }) },
    ]).fingerprint,
  ).toBeTruthy();
});

test("running code fingerprints include file modes and cover all carried content", () => {
  const files = [
    [
      "plugin.json",
      JSON.stringify({
        mcpServers: { local: { command: "leaf" } },
        lspServers: "./language.json",
      }),
    ],
    ["hooks/hooks.json", JSON.stringify({ command: "./tools/run.sh" })],
    ["tools/run.sh", "run"],
    ["bin/leaf", "leaf"],
    [".mcp.json", "{}"],
    ["monitors/watch", "watch"],
    ["language.json", "{}"],
    ["commands/help.md", "help"],
  ].map(([path, content]) => ({ path, content }));
  const first = runningCode(files);
  expect(first.summary.map((g) => g.paths)).toEqual([
    ["hooks/hooks.json"],
    [".mcp.json", "plugin.json"],
    ["bin/leaf"],
    ["monitors/watch"],
    ["language.json", "plugin.json"],
    ["commands/help.md", "tools/run.sh"],
  ]);
  expect(
    runningCode(
      [...files]
        .reverse()
        .map((f) =>
          f.path.startsWith("commands/") ? { ...f, content: "changed" } : f,
        ),
    ).fingerprint,
  ).not.toBe(first.fingerprint);
  expect(
    runningCode(files.map((f) => ({ ...f, executable: f.path === "bin/leaf" })))
      .fingerprint,
  ).not.toBe(first.fingerprint);
});
test("settings and command-only scripts count while manifest metadata is passive", async () => {
  const files = [
    {
      path: "commands/check.md",
      content: "Use ${CLAUDE_PLUGIN_ROOT}/tools/check",
    },
    { path: "tools/check", content: "check" },
    { path: "settings.json", content: "{}" },
  ];
  const carried = await selectPluginFiles(files, "", async (batch) =>
    batch.map((f) => Buffer.from(f.content)),
  );
  expect(runningCode(carried.files.map((f) => f.entry)).summary).toEqual([
    { label: "script", paths: ["settings.json"] },
    { label: "and 2 other files", paths: ["commands/check.md", "tools/check"] },
  ]);
  const manifest = (content: string) =>
    runningCode([{ path: "plugin.json", content }]).fingerprint;
  expect(
    manifest(
      '{"description":"before","hooks":{"alpha":1,"beta":2},"version":"1"}',
    ),
  ).toBe(
    manifest('{ "author":"sample","version":"2","hooks":{"beta":2,"alpha":1}}'),
  );
  expect(manifest('{"hooks":{"alpha":2}}')).not.toBe(
    manifest('{"hooks":{"alpha":1}}'),
  );
});
test.each([
  "commands/x.md",
  "agents/x.md",
  "rules/h.md",
  "output-styles/x.md",
  "Commands/X.MD",
  "LICENSE",
])("all carried bytes participate once a plugin runs: %s", (path) => {
  const passive = { path, content: "first" };
  const changed = { ...passive, content: "second" };
  expect(runningCode([passive]).fingerprint).toBeNull();
  expect(runningCode([changed]).fingerprint).toBeNull();
  const hook = { path: "hooks/hooks.json", content: "{}" };
  expect(runningCode([hook, passive]).fingerprint).toBeTruthy();
  expect(runningCode([hook, changed]).fingerprint).not.toBe(
    runningCode([hook, passive]).fingerprint,
  );
});
test("review starts when a passive plugin gains its first running file", () => {
  const file = { path: "commands/x.md", content: "first" };
  const before = runningCode([file]);
  expect(
    runningChanges(before, runningCode([{ ...file, content: "second" }])),
  ).toEqual([]);
  expect(
    runningChanges(
      before,
      runningCode([file, { path: "bin/check", content: "sample" }]),
    ),
  ).toEqual(["Added bin/check"]);
});
test.each([
  "commands",
  "agents",
  "skills",
  "outputStyles",
  "settings",
  "statusLine",
  "env",
  "userConfig",
  "channels",
  "dependencies",
  "apps",
])("manifest changes to %s require review", (key) => {
  const fingerprint = (value: string) =>
    runningCode([
      {
        path: "plugin.json",
        content: JSON.stringify({ hooks: "./rules/h.md", [key]: value }),
      },
    ]).fingerprint;
  expect(fingerprint("./first")).not.toBe(fingerprint("./second"));
});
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
  let library = "first";
  let metadata = "first";
  const carriedPaths = [
    "agents/leaf.md",
    "commands/read.md",
    "rules/leaf.md",
    "output-styles/style.md",
    "Commands/Case.MD",
    "LICENSE",
  ];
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
              version: metadata === "first" ? "1.0.0" : "1.0.1",
              description: metadata,
              author: { name: metadata },
              skills: "./packs",
              hooks: "./rules/leaf.md",
              commands: library === "first" ? "./commands" : "./new",
              mcpServers: {
                local: {
                  command: "sample",
                  args: ["${CLAUDE_PLUGIN_ROOT}/server/index.js"],
                  env: { TOKEN: "secret" },
                },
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
              args: carriedPaths.map((path) => "./" + path),
              command:
                revision === 1
                  ? "${CLAUDE_PLUGIN_ROOT}/scripts/run.sh"
                  : "./bin/new",
            }),
          ],
          ["root/scripts/lib.js", library],
          ["root/server/index.js", 'require("./lib/util.js")'],
          ["root/server/lib/util.js", library],
          ["root/scripts/run.sh", 'require("./lib.js")', "0", 0o755],
          ["root/packs/leaf/scripts/check", "run", "0", 0o755],
          ...carriedPaths.map(
            (path) => ["root/" + path, library] as [string, string],
          ),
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
  expect(
    (
      await post("imports/github", {
        url: "https://github.com/fern/kit",
        names: ["leaf"],
        stack: { name: "kit", description: "Leaves" },
      })
    ).status,
  ).toBe(409);
  const importInput = {
    url: "https://github.com/fern/kit",
    stack: { name: "kit", description: "Leaves" },
    names: ["leaf"],
  };
  const previewImport = await (
    await post("imports/github/preview", importInput)
  ).json();
  expect(
    (await post("imports/github", { ...importInput, allow_code: true })).status,
  ).toBe(409);
  const imported = await (
    await post("imports/github", {
      fingerprint: previewImport.carried.running.fingerprint,
      allow_code: true,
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
    .set({ modeKnown: false, executable: false })
    .where(eq(stackPluginFile.executable, true));
  expect(
    await (await post("stacks/kit/update-from-origin/preview", {})).json(),
  ).toMatchObject({
    differs: false,
    pluginFilesChanged: false,
    codeChanges: [],
    changed: [],
  });
  const allowedAt = (await (await owner.request("stacks/kit")).json())
    .allowedAt;
  const apply = await post("stacks/kit/update-from-origin", {
    allow_code: true,
    fingerprint: previewImport.carried.running.fingerprint,
    sha: "1".repeat(40),
    add: [],
    update: [],
    remove: [],
  });
  expect(apply.status).toBe(200);
  expect(allowedAt).toBeTruthy();
  expect((await (await owner.request("stacks/kit")).json()).allowedAt).toBe(
    allowedAt,
  );
  expect(await (await owner.request("skills/leaf")).json()).toMatchObject({
    version: 1,
  });
  expect(
    await db.client
      .select({ known: stackPluginFile.modeKnown })
      .from(stackPluginFile)
      .where(eq(stackPluginFile.path, "scripts/run.sh")),
  ).toEqual([{ known: true }]);
  await owner.request("skills/leaf", "PUT", {
    description: "Read leaves",
    instructions: "Edited leaves.",
  });
  const summary = async (user: typeof owner) =>
    (await (await user.request("stacks/kit")).json()).pluginFiles;
  const dataHash = digest(Buffer.from("binary\0one"));
  const [dataBlob] = await db.client
    .select()
    .from(blob)
    .where(eq(blob.hash, dataHash));
  await db.client
    .update(blob)
    .set({ storage: "s3", size: 1048577 })
    .where(eq(blob.hash, dataHash));
  const first = await summary(owner);
  await db.client
    .update(blob)
    .set({ storage: dataBlob.storage, size: dataBlob.size })
    .where(eq(blob.hash, dataHash));
  expect(first.running.fingerprint).not.toBe(
    imported.carried.running.fingerprint,
  );
  expect(first.running).not.toHaveProperty("entries");
  expect(first).toMatchObject({
    hooks: 3,
    hasHooks: true,
    paths: [
      ".claude-plugin/plugin.json",
      ".mcp.json",
      "Commands/Case.MD",
      "LICENSE",
      "agents/leaf.md",
      "bin/data",
      "commands/read.md",
      "hooks/hooks.json",
      "output-styles/style.md",
      "plugin.json",
      "rules/leaf.md",
      "scripts/lib.js",
      "scripts/run.sh",
      "server/index.js",
      "server/lib/util.js",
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
  const submitZip = () =>
    app.request("/api/imports/zip", {
      method: "POST",
      headers: { cookie: reader.cookie },
      body: form,
    });
  expect((await submitZip()).status).toBe(409);
  form.set("preview", "true");
  const zipPreview = await (await submitZip()).json();
  form.delete("preview");
  form.set("allow_code", "true");
  form.set("fingerprint", zipPreview.carried.running.fingerprint);
  const copy = await submitZip();
  expect(await copy.json()).toMatchObject({ imported: ["leaf"] });
  expect((await summary(reader)).paths).toEqual(first.paths);
  expect(zipModes(await download(reader))).toEqual(modes);
  expect(unzipSync(await download(reader))).toEqual(bundle);
  metadata = "revised";
  expect(
    (
      await post("stacks/kit/update-from-origin", {
        sha: "1".repeat(40),
        add: [],
        update: [],
        remove: [],
      })
    ).status,
  ).toBe(200);
  const copier = await person("Ash", "ash@bundle.example");
  await copier.request("workspaces", "POST", { name: "Meadow" });
  const { token } = await (
    await owner.request("stacks/kit/link", "PUT", { enabled: true })
  ).json();
  const publicPreview = await (
    await source.request("/api/public/stacks/" + token)
  ).json();
  const copyStack = (fingerprint?: string) =>
    copier.request("imports/stack/" + token, "POST", {
      name: "copied",
      names: ["leaf"],
      allow_code: true,
      fingerprint,
    });
  expect((await copyStack()).status).toBe(409);
  expect(
    (await copyStack(publicPreview.pluginFiles.running.fingerprint)).status,
  ).toBe(201);
  expect(
    (await (await copier.request("stacks/copied")).json()).pluginFiles.running,
  ).toEqual(publicPreview.pluginFiles.running);
  library = "second";
  const libraryUpdate = await post("stacks/kit/update-from-origin", {
    sha: "1".repeat(40),
    add: [],
    update: [],
    remove: [],
  });
  expect(libraryUpdate.status).toBe(409);
  const changeList = await libraryUpdate.text();
  for (const path of [
    ...carriedPaths,
    ".claude-plugin/plugin.json",
    "scripts/lib.js",
    "server/lib/util.js",
  ])
    expect(changeList).toContain("Changed " + path);
  const heldFiles = unzipSync(await download(owner));
  for (const path of carriedPaths)
    expect(strFromU8(heldFiles[path])).toBe("first");
  revision++;
  expect(
    (
      await post("stacks/kit/update-from-origin", {
        allow_code: true,
        fingerprint: (
          await (await post("stacks/kit/update-from-origin/preview", {})).json()
        ).fingerprint,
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
  expect((await copier.request("stacks/copied", "DELETE")).status).toBe(204);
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
  const now = vi
    .spyOn(Date, "now")
    .mockReturnValue(new Date(2025, 0, 1, 12).valueOf());
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(
      await (await owner.request("stacks/kit/download")).arrayBuffer(),
    );
    expect(digest(Buffer.from(bytes))).toBe(
      "cd2ee69ee9c499449543a12c9e60dd936283d8f780d003c1714aee37789ab4b4",
    );
  } finally {
    now.mockRestore();
  }
  const zip = unzipSync(bytes);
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
    "Makefile",
    "NOTICE",
  ];
  expect(await select()).toEqual(expected.sort());
  fixture["scripts/worker.mjs"] = "";
  expect(await select()).toEqual(
    [...expected, "scripts/worker.mjs", "package.json", "bun.lock"].sort(),
  );
});

test("repository plugins carry script dependencies and root runtime assets", async () => {
  const fixture: Record<string, string> = {
    "plugin.json": "{}",
    "skills/tally/SKILL.md": "",
    "prompt.md": "",
  };
  const select = async () => {
    const entries = Object.keys(fixture).map((path) => ({ path }));
    const scans: SelectionScan[] = [];
    const hash = (batch: typeof entries) =>
      JSON.stringify(batch.map(({ path }) => [path, fixture[path]]));
    const selection = await selectPluginFiles(
      entries,
      "",
      async (batch) => batch.map(({ path }) => Buffer.from(fixture[path])),
      undefined,
      { scans, hash },
    );
    const replay = await selectPluginFiles(
      entries,
      "",
      async () => {
        throw new Error("Unexpected read");
      },
      undefined,
      { previous: scans, scans: [], hash },
    );
    expect(replay).toEqual(selection);
    return selection.files.map((file) => file.path).sort();
  };
  expect(await select()).toEqual(["plugin.json"]);
  fixture["plugin.json"] = JSON.stringify({ agents: "./agents" });
  fixture["agents/relay.md"] = "Relay";
  fixture["notes.txt"] = "Notes";
  expect(await select()).not.toContain("notes.txt");
  delete fixture["agents/relay.md"];
  delete fixture["notes.txt"];
  fixture["plugin.json"] = JSON.stringify({
    mcpServers: { relay: { command: "python3", args: ["server"] } },
  });
  fixture.server = "run";
  expect(await select()).toEqual(["plugin.json", "prompt.md", "server"]);
  delete fixture.server;
  fixture["plugin.json"] = "{}";
  Object.assign(fixture, {
    ".mcp.json": JSON.stringify({
      mcpServers: {
        form: {
          command: "sh",
          args: [
            "-c",
            'cd "${CLAUDE_PLUGIN_ROOT}" 2>/dev/null; exec python3 server',
          ],
          cwd: ".",
        },
      },
    }),
    server: 'read(ROOT / "form.html"); read(ROOT / "forms/page.html")',
    "form.html": "",
    "forms/page.html": "",
    "hooks/hooks.json": JSON.stringify({
      command: 'node "${CLAUDE_PLUGIN_ROOT}/hooks/report.mjs"',
    }),
    "hooks/report.mjs":
      "import '../helper.mjs'; new URL('../badge.svg', import.meta.url); import '../lib/helper.mjs'",
    "helper.mjs": "",
    "lib/helper.mjs": "",
    "badge.svg": "",
    "README.md": "",
    ".hidden": "",
    "docs/guide.md": "",
  });
  expect(await select()).toEqual([
    ".mcp.json",
    "badge.svg",
    "form.html",
    "forms/page.html",
    "helper.mjs",
    "hooks/hooks.json",
    "hooks/report.mjs",
    "lib/helper.mjs",
    "plugin.json",
    "prompt.md",
    "server",
  ]);
});

const skillCommands: Record<string, string> = {
  reference: "bash ${CLAUDE_PLUGIN_ROOT}/skills/tool/run.sh",
  quoted: '"${CLAUDE_PLUGIN_ROOT}"/skills/tool/run.sh',
  variable: "$CLAUDE_PLUGIN_ROOT/skills/tool/run.sh",
  relative: "cd skills/tool && ./run.sh",
  parent: "cd hooks && ../skills/tool/run.sh",
  glob: "bash skills/tool/*.sh",
  sibling: "bash skills/tool/start.sh",
  document: "echo ok",
};

test.each([
  "hooks",
  "monitors",
  "redirect",
  "variant",
  ...Object.keys(skillCommands),
  "experimental",
])(
  "review follows exported files through import, update and zip for %s",
  async (layout) => {
    const owner = await person("Fern", layout + "@review.example");
    const reader = await person("Reed", layout + "@member.example");
    const workspace = await (
      await owner.request("workspaces", "POST", { name: "Garden" })
    ).json();
    await db.client.insert(membership).values({
      userId: reader.userId,
      workspaceId: workspace.id,
      role: "member",
    });
    const folder =
      layout === "redirect"
        ? "hooks"
        : ["hooks", "monitors"].includes(layout)
          ? layout
          : "skills/tool";
    const doc = "---\nname: tool\ndescription: Garden notes\n---\nNotes.";
    let revision = 1;
    function fixture(): [string, string][] {
      const command = "echo ok";
      const manifest = {
        name: "garden",
        ...(layout === "variant" ? { commands: "./Hooks" } : {}),
        ...(layout === "redirect" ? { skills: ["./skills", "./hooks"] } : {}),
        ...(layout === "experimental"
          ? {
              experimental: {
                monitors: [{ command, name: "leaf" + revision }],
              },
            }
          : {}),
      };
      const files: [string, string][] = [
        [".claude-plugin/plugin.json", JSON.stringify(manifest)],
        [folder + "/SKILL.md", doc],
      ];
      if (layout === "variant")
        files.push([
          "Hooks/hooks.json",
          JSON.stringify({ SessionStart: [{ command }] }, null, revision),
        ]);
      if (layout in skillCommands)
        files.push(
          [
            "hooks/hooks.json",
            JSON.stringify({
              command: skillCommands[layout],
            }),
          ],
          [folder + "/run.sh", command + "\n".repeat(revision)],
        );
      if (layout === "sibling")
        files.push([folder + "/start.sh", ". ./run.sh"]);
      if (layout === "document") {
        files[1][1] += " " + revision;
        files.pop();
      }
      if (folder === "hooks" || folder === "monitors")
        files.push([
          folder + "/" + folder + ".json",
          JSON.stringify({ command }, null, revision),
        ]);
      return files;
    }
    const source = createApp(
      db,
      auth,
      null,
      async () =>
        new Response(
          gzipTar([
            ["pax", "52 comment=" + String(revision).repeat(40) + "\n", "g"],
            ...fixture().map(([path, content]): [string, string] => [
              "root/" + path,
              content,
            ]),
          ]),
        ),
    );
    const post = (path: string, body: unknown, cookie = owner.cookie) =>
      source.request("/api/" + path, {
        method: "POST",
        headers: { cookie, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    const input = {
      url: "https://github.com/fern/garden",
      stack: { name: "garden", description: "Garden notes" },
      names: ["tool"],
    };
    const preview = await (await post("imports/github/preview", input)).json();
    expect(preview, JSON.stringify(preview)).toHaveProperty("carried");
    const fingerprint = preview.carried.running.fingerprint;
    expect(fingerprint).toBeTruthy();
    expect(
      (
        await post(
          "imports/github",
          { ...input, fingerprint, allow_code: true },
          reader.cookie,
        )
      ).status,
    ).toBe(403);
    expect((await post("imports/github", input)).status).toBe(409);
    expect(
      (
        await post("imports/github", {
          ...input,
          fingerprint,
          allow_code: true,
        })
      ).status,
    ).toBe(200);
    const download = async () =>
      unzipSync(
        new Uint8Array(
          await (await owner.request("stacks/garden/download")).arrayBuffer(),
        ),
      );
    const current = await download();
    const zipOwner = await person("Ash", layout + "@zip.example");
    await zipOwner.request("workspaces", "POST", { name: "Terrace" });
    const form = new FormData();
    form.set("name", "copy");
    form.set("file", new File([zipSync(current)], "garden.zip"));
    const submit = (cookie = zipOwner.cookie) =>
      source.request("/api/imports/zip", {
        method: "POST",
        headers: { cookie },
        body: form,
      });
    const zipMember = await person("Moss", layout + "@zip-member.example");
    const [zipWorkspace] = await db.client
      .select()
      .from(membership)
      .where(eq(membership.userId, zipOwner.userId));
    await db.client.insert(membership).values({
      userId: zipMember.userId,
      workspaceId: zipWorkspace.workspaceId,
      role: "member",
    });
    expect((await submit(zipMember.cookie)).status).toBe(403);
    expect((await submit()).status).toBe(409);
    form.set("preview", "true");
    const zip = await (await submit()).json();
    form.delete("preview");
    form.set("allow_code", "true");
    form.set("fingerprint", zip.carried.running.fingerprint);
    expect((await submit()).status).toBe(200);
    if (layout === "variant") {
      await owner.request("skills/tracker/item", "POST", {
        kind: "mcp",
        name: "tracker",
        server: {
          description: "Track",
          url: "https://issues.example/mcp",
          secrets: [],
        },
      });
      expect(
        (
          await owner.request("stacks/garden", "PUT", {
            skills: ["tool", "tracker"],
          })
        ).status,
      ).toBe(200);
      const unchanged = await (
        await post("stacks/garden/update-from-origin/preview", {})
      ).json();
      expect(unchanged.codeChanges).toEqual([]);
      expect((await download())[".mcp.json"]).toBeDefined();
    }
    if (layout === "variant")
      await owner.request("skills/tool/state", "PUT", { state: "archived" });
    const beforeUpdate = await download();
    revision++;
    const route = "stacks/garden/update-from-origin";
    const update = {
      sha: "2".repeat(40),
      add: [],
      remove: [],
      update: layout === "variant" ? [] : ["tool"],
    };
    const next = await (await post(route + "/preview", update)).json();
    expect(next.codeChanges.length).toBeGreaterThan(0);
    expect((await post(route, update)).status).toBe(409);
    expect(await download()).toEqual(beforeUpdate);
    const applied = await post(route, {
      ...update,
      fingerprint: next.fingerprint,
      allow_code: true,
    });
    expect(applied.status).toBe(200);
    if (layout === "variant")
      expect((await applied.json()).skipped).toContain(
        "tool: tool is archived. Restore it first.",
      );
    if (layout === "variant") {
      const call = await connector(owner.cookie, source);
      const detail = (await call("get_stack", { name: "garden" }))
        .split("\n")
        .find((line) => line.startsWith("Runs code:"));
      expect(detail).toBeTruthy();
      expect(await call("list_stacks")).toContain(detail!);
    }
    expect(await download()).not.toEqual(beforeUpdate);
    if (layout === "variant")
      expect(
        (await (await post(route + "/preview", update)).json()).codeChanges,
      ).toEqual([]);
  },
);

test("instruction and asset paths import without code approval", async () => {
  const admin = await person("Fern", "fern@passive.example");
  const member = await person("Reed", "reed@passive.example");
  const workspace = await (
    await admin.request("workspaces", "POST", { name: "Garden" })
  ).json();
  await db.client.insert(membership).values({
    userId: member.userId,
    workspaceId: workspace.id,
    role: "member",
  });
  const entries: [string, string][] = [
    [
      "root/.cursor-plugin/plugin.json",
      JSON.stringify({
        name: "garden",
        icon: "./assets/icon.svg",
        logo: "./assets/logo.svg",
        commands: ["./custom/c.md"],
        agents: "./helpers",
      }),
    ],
    [
      "root/.claude-plugin/plugin.json",
      JSON.stringify({ name: "garden", category: "notes" }),
    ],
    [
      "root/skills/bin/SKILL.md",
      "---\nname: bin\ndescription: Garden notes\n---\nNotes.",
    ],
    [
      "root/.codex-plugin/plugin.json",
      JSON.stringify({
        name: "garden",
        interface: { logo: "./assets/logo.svg" },
      }),
    ],
    [
      "root/skills/tool/SKILL.md",
      "---\nname: tool\ndescription: Garden notes\n---\nNotes.",
    ],
    ...[
      "skills/tool/bin/y.py",
      "skills/tool/examples/hooks.json",
      "skills/tool/assets/settings.json",
      "skills/tool/examples/mcp.json",
      "rules/style.mdc",
      "agents/README.txt",
      "commands/img.png",
      "custom/c.md",
      "helpers/read.md",
      "assets/icon.svg",
      "assets/logo.svg",
    ].map((path): [string, string] => ["root/" + path, "sample"]),
  ];
  const source = createApp(
    db,
    auth,
    null,
    async () =>
      new Response(
        gzipTar([
          ["pax", "52 comment=" + "1".repeat(40) + "\n", "g"],
          ...entries,
        ]),
      ),
  );
  const response = await source.request("/api/imports/github", {
    method: "POST",
    headers: { cookie: member.cookie, "content-type": "application/json" },
    body: JSON.stringify({
      url: "https://github.com/fern/garden",
      stack: { name: "garden", description: "Garden notes" },
      names: ["tool", "bin"],
    }),
  });
  expect(response.status, await response.clone().text()).toBe(200);
  expect((await response.json()).carried.running).toMatchObject({
    description: "",
    fingerprint: null,
  });
});

test("replays validated command paths containing a colon", async () => {
  const entries = [
    {
      path: "hooks/hooks.json",
      content: JSON.stringify({ command: "./ab:c/run.sh" }),
    },
    { path: "ab:c/run.sh", content: "run" },
  ];
  const scans: import("../server/plugin-files.js").SelectionScan[] = [];
  const select = (cached: boolean) =>
    selectPluginFiles(
      entries,
      "",
      async (batch) => batch.map((f) => Buffer.from(f.content)),
      new Set(),
      {
        hash: () => "same",
        scans: cached ? [] : scans,
        previous: cached ? scans : undefined,
      },
    );
  const first = await select(false);
  expect(first.files.map((f) => f.path)).toContain("ab:c/run.sh");
  expect((await select(true)).files).toEqual(first.files);
});

test("singular running-code descriptions omit empty companion counts", () => {
  const hook = { path: "hooks/start" };
  expect(runningCode([hook]).description).toBe("1 hook");
  expect(runningCode([hook, { path: "notes" }]).description).toBe(
    "1 hook. Comes with 1 other file",
  );
  expect(
    runningCode([hook, { path: "skills/fern/SKILL.md", folder: "skills/fern" }])
      .description,
  ).toBe("1 hook. Comes with 1 skill");
});

test.each([false, true])(
  "imports and updates subagents with source trust running=%s",
  async (running) => {
    const owner = await person(
      "Linden",
      "linden-" + running + "@grove.example",
    );
    await owner.request("workspaces", "POST", { name: "Grove" });
    let present = true;
    let instructions = "Read the plan.";
    const document = () =>
      [
        "---",
        "name: planner",
        "description: Plan",
        "colour: 'jade'",
        "---",
        "",
        instructions,
        "",
      ].join("\r\n");
    const archive = () =>
      [
        [
          "root/plugin.json",
          '{"name":"grove","agents":["./agents","./reviewers"]}',
        ],
        [
          "root/skills/guide/SKILL.md",
          "---\nname: guide\ndescription: Guide\n---\nRead.",
        ],
        [
          "root/agents/unused.md",
          document().replace("name: planner", "name: unused"),
        ],
        ...(present ? [["root/agents/planner.md", document()]] : []),
        ["root/reviewers/Bad Name.md", "---\ncolour: 'red'\n---\n\nReview."],
        ["root/agents/malformed.md", "---\nbroken: [\n---\n"],
        ["root/agents/nested/leaf.md", document()],
        ["root/agents/big.md", "x".repeat(storageLimits.text + 1)],
        ...(running
          ? [
              [
                "root/.mcp.json",
                '{"mcpServers":{"tracker":{"command":"leaf"}}}',
              ],
            ]
          : []),
      ] as [string, string][];
    const server = createApp(
      db,
      auth,
      null,
      async () =>
        new Response(
          gzipTar([
            ["pax", "52 comment=" + "4".repeat(40) + "\n", "g"],
            ...archive(),
          ]),
        ),
    );
    const post = async (path: string, body: unknown) =>
      server.request("/api/" + path, {
        method: "POST",
        headers: { cookie: owner.cookie, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    const input = {
      url: "grove/tools",
      stack: { name: "tools", description: "Review" },
      names: ["guide", "planner", "bad-name"],
    };
    const preview = await (await post("imports/github/preview", input)).json();
    expect(preview.skills).toMatchObject([
      { name: "guide", kind: "skill" },
      { name: "planner", kind: "agent" },
      { name: "unused", kind: "agent" },
      { name: "bad-name", kind: "agent" },
    ]);
    const imported = await (
      await post("imports/github", {
        ...input,
        allow_code: true,
        fingerprint: preview.carried.running.fingerprint ?? undefined,
      })
    ).json();
    expect(imported.subagents).toEqual(["planner", "bad-name"]);
    expect(imported.carried.paths).toEqual(
      expect.arrayContaining([
        "agents/malformed.md",
        "agents/nested/leaf.md",
        "agents/big.md",
      ]),
    );
    expect(imported.carried.paths).not.toContain("agents/planner.md");
    const route = "stacks/tools/update-from-origin";
    expect(await (await post(route + "/preview", {})).json()).toMatchObject({
      added: [{ name: "unused", optional: true }],
      unchanged: 3,
      codeChanges: [],
    });
    const bytes = new Uint8Array(
      await (await owner.request("stacks/tools/download")).arrayBuffer(),
    );
    const bundle = unzipSync(bytes);
    expect(strFromU8(bundle["agents/planner.md"])).toBe(document());
    expect(JSON.parse(strFromU8(bundle["plugin.json"])).agents).toBe(
      "./agents",
    );
    const roundtrip = await zipArchive(bytes, "tools");
    expect(
      roundtrip.skills.find((s) => s.name === "planner")?.files[0].content,
    ).toBe(document());
    expect(strFromU8(bundle["agents/bad-name.md"])).toContain("colour: 'red'");
    const [stored] = await db.client
      .select()
      .from(stack)
      .where(eq(stack.createdBy, owner.userId));
    expect(stored.acceptedSource?.entries["agents/planner.md"]?.[0]).toBe(
      digest(Buffer.from(document())),
    );
    const copier = await person("Aster", "aster-" + running + "@grove.example");
    await copier.request("workspaces", "POST", { name: "Vale" });
    const { token } = await (
      await owner.request("stacks/tools/link", "PUT", { enabled: true })
    ).json();
    const review = await (
      await copier.request("imports/stack/" + token + "?member=planner")
    ).json();
    const copied = await copier.request("imports/stack/" + token, "POST", {
      name: "clone",
      names: ["planner"],
      allow_code: true,
      fingerprint: review.running.fingerprint ?? undefined,
    });
    expect(copied.status, await copied.text()).toBe(201);
    expect(await (await copier.request("skills/planner")).json()).toMatchObject(
      { kind: "agent", files: [{ content: document() }] },
    );
    const form = new FormData();
    form.set("name", "zip-kit");
    form.set("file", new File([bytes], "tools.zip"));
    form.set("names", "bad-name");
    const submit = () =>
      app.request("/api/imports/zip", {
        method: "POST",
        headers: { cookie: copier.cookie },
        body: form,
      });
    form.set("preview", "true");
    const zipPreview = await (await submit()).json();
    form.delete("preview");
    if (running) {
      form.set("allow_code", "true");
      form.set("fingerprint", zipPreview.carried.running.fingerprint);
    }
    expect(await (await submit()).json()).toMatchObject({
      subagents: ["bad-name"],
    });
    const zipBundle = unzipSync(
      new Uint8Array(
        await (await copier.request("stacks/zip-kit/download")).arrayBuffer(),
      ),
    );
    expect(zipBundle["agents/planner.md"]).toBeUndefined();
    expect(zipBundle["agents/bad-name.md"]).toEqual(
      bundle["agents/bad-name.md"],
    );
    await db.client.insert(stackPluginFile).values({
      stackId: stored.id,
      path: "agents/planner.md",
      blobHash: digest(Buffer.from(document())),
    });
    const [legacy] = await db.client
      .select()
      .from(skill)
      .where(eq(skill.workspaceId, stored.workspaceId))
      .then((rows) => rows.filter((s) => s.name === "planner"));
    await db.client.delete(skill).where(eq(skill.id, legacy.id));
    const migration = await (await post(route + "/preview", {})).json();
    expect(migration).toMatchObject({
      added: [
        { name: "planner", conversion: true },
        { name: "unused", optional: true },
      ],
      codeChanges: [],
    });
    expect(
      (
        await post(route, {
          sha: migration.sha,
          add: ["planner"],
          remove: [],
          update: [],
        })
      ).ok,
    ).toBe(true);
    const edit = await owner.request("skills/planner/item", "PUT", {
      kind: "agent",
      name: "planner",
      description: "Plan",
      instructions: "Local revision.",
    });
    expect(edit.ok, await edit.text()).toBe(true);
    expect(
      (await (await owner.request("skills/planner")).json()).files[0].content,
    ).toContain("colour: 'jade'");
    instructions = "Read again.";
    const next = await (await post(route + "/preview", {})).json();
    expect(next.changed).toMatchObject([
      { name: "planner", kind: "agent", edited: true },
    ]);
    const update = { sha: next.sha, add: [], remove: [], update: ["planner"] };
    if (running) {
      const priorVersion = await (await owner.request("skills/planner")).json();
      const priorFiles = await db.client
        .select()
        .from(stackPluginFile)
        .where(eq(stackPluginFile.stackId, stored.id));
      expect((await post(route, update)).status).toBe(409);
      expect(
        (await (await owner.request("skills/planner")).json()).version,
      ).toBe(priorVersion.version);
      expect(
        await db.client
          .select()
          .from(stackPluginFile)
          .where(eq(stackPluginFile.stackId, stored.id)),
      ).toEqual(priorFiles);
    }
    const response = await post(route, {
      allow_code: true,
      fingerprint: next.fingerprint ?? undefined,
      ...update,
    });
    expect(response.ok, await response.text()).toBe(true);
    const updated = await (await owner.request("skills/planner")).json();
    expect(updated.files[0].content).toBe(document());
    expect(updated.version).toBe(3);
    present = false;
    expect(await (await post(route + "/preview", {})).json()).toMatchObject({
      removed: [{ name: "planner", kind: "agent" }],
    });
  },
);

const plannerText = "---\nname: planner\ndescription: Plan\n---\nRead.";
type SourceEntries = Parameters<typeof gzipTar>[0];
async function agentSource(
  entries: SourceEntries,
  manifest: Record<string, unknown> = {},
) {
  const owner = await person("Wren", crypto.randomUUID() + "@grove.example");
  const workspace = await (
    await owner.request("workspaces", "POST", { name: "Grove" })
  ).json();
  let revision = 1;
  const source = createApp(
    db,
    auth,
    null,
    async () =>
      new Response(
        gzipTar([
          ["pax", "52 comment=" + String(revision).repeat(40) + "\n", "g"],
          ["root/plugin.json", JSON.stringify({ name: "grove", ...manifest })],
          ...entries,
        ]),
      ),
  );
  const post = (path: string, body: unknown, cookie = owner.cookie) =>
    source.request("/api/" + path, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  const input = {
    url: "grove/tools",
    names: ["planner"],
    stack: { name: "kit", description: "Plan" },
  };
  const route = "stacks/kit/update-from-origin";
  const preview = async () => (await post(route + "/preview", {})).json();
  const bundle = async () =>
    unzipSync(
      new Uint8Array(
        await (await owner.request("stacks/kit/download")).arrayBuffer(),
      ),
    );
  return {
    owner,
    workspace,
    source,
    post,
    input,
    route,
    preview,
    bundle,
    advance: () => revision++,
  };
}

test.each([
  ["executable", "agents", {}, 0o755, 403],
  ["hook file", "agents", { hooks: "./agents/planner.md" }, 0o644, 403],
  ["hook folder", "agents", { hooks: "./agents" }, 0o644, 403],
  ["bin folder", "bin", {}, 0o644, 403],
  ["hooks folder", "hooks", {}, 0o644, 403],
  ["passive folder", "agents", {}, 0o644, 200],
] as const)(
  "non-admin import of a subagent in a %s",
  async (_, dir, manifest, mode, status) => {
    const fixture = await agentSource(
      [["root/" + dir + "/planner.md", plannerText, "0", mode]],
      { agents: "./" + dir, ...manifest },
    );
    const member = await person("Elm", crypto.randomUUID() + "@grove.example");
    await db.client.insert(membership).values({
      workspaceId: fixture.workspace.id,
      userId: member.userId,
      role: "member",
    });
    const preview = await (
      await fixture.post("imports/github/preview", fixture.input, member.cookie)
    ).json();
    expect(preview.skills.map((s: { name: string }) => s.name)).toEqual(
      status === 200 ? ["planner"] : [],
    );
    expect(
      (
        await fixture.post(
          "imports/github",
          {
            ...fixture.input,
            allow_code: true,
            fingerprint: preview.carried.running.fingerprint ?? undefined,
          },
          member.cookie,
        )
      ).status,
    ).toBe(status);
  },
);

test.each([
  ["Dup Name", "dup-name", "dup-name"],
  ["Dup Name", "Dup_Name", "Dup Name"],
])(
  "keeps both source documents for %s and %s",
  async (first, second, winner) => {
    const docs = [first, second].map(
      (n) =>
        ["root/agents/" + n + ".md", "---\ndescription: Plan\n---\n" + n] as [
          string,
          string,
        ],
    );
    const f = await agentSource(docs);
    const result = await (
      await f.post("imports/github", { ...f.input, names: ["dup-name"] })
    ).json();
    expect(result.subagents).toEqual(["dup-name"]);
    const bundle = await f.bundle();
    expect(strFromU8(bundle["agents/dup-name.md"])).toContain("\n" + winner);
    expect(
      strFromU8(
        bundle["agents/" + (winner === first ? second : first) + ".md"],
      ),
    ).toBe(docs.find(([path]) => !path.endsWith("/" + winner + ".md"))![1]);
  },
);

test("keeps the front matter identity and YAML lists across an edit", async () => {
  const document = plannerText.replace(
    "description:",
    "model: [sage, reed]\ntools:\n  - Read\n  - Write\ndescription:",
  );
  const f = await agentSource([["root/agents/mismatch.md", document]]);
  expect((await f.post("imports/github", f.input)).ok).toBe(true);
  expect(strFromU8((await f.bundle())["agents/planner.md"])).toBe(document);
  const metadata = agentMetadata(document);
  expect(metadata).toMatchObject({ tools: "Read, Write", model: "sage, reed" });
  const edited = await f.owner.request("skills/planner/item", "PUT", {
    kind: "agent",
    ...metadata,
    instructions: "Edited.",
  });
  expect((await edited.json()).files[0].content).toContain(
    "tools:\n  - Read\n  - Write",
  );
});

test("subagent updates point to the stack on both surfaces and re-import preserves versions", async () => {
  const entries: SourceEntries = [["root/agents/planner.md", plannerText]];
  const f = await agentSource(entries);
  await f.post("imports/github", f.input);
  entries[0][1] += "Changed.";
  const result = await (
    await f.post("imports/github", { url: f.input.url, names: ["planner"] })
  ).json();
  expect(result.imported).toEqual([]);
  expect(
    await (await f.owner.request("skills/planner/versions")).json(),
  ).toHaveLength(1);
  const call = await connector(f.owner.cookie, f.source);
  const message = "planner is a subagent. Update its stack instead.";
  expect(
    await (await f.post("skills/planner/update-from-origin", {})).text(),
  ).toContain(message);
  expect(
    await call("update_from_source", { kind: "skill", name: "planner" }),
  ).toContain(message);
  expect(await call("get_usage", { skill: "planner" })).toContain(
    "planner is a subagent",
  );
  expect(
    (await f.owner.request("skills/planner/link", "PUT", { enabled: true }))
      .status,
  ).toBe(404);
});

test("keeps the retained item when an upstream document becomes invalid", async () => {
  const entries: SourceEntries = [["root/agents/Planner One.md", plannerText]];
  const f = await agentSource(entries);
  await f.post("imports/github", f.input);
  entries[0][1] = "Invalid.";
  f.advance();
  const review = await f.preview();
  expect(review.removed).toMatchObject([{ name: "planner" }]);
  expect(
    (
      await f.post(f.route, {
        sha: review.sha,
        remove: [],
        update: [],
        add: [],
      })
    ).ok,
  ).toBe(true);
  const bundle = await f.bundle();
  expect(Object.keys(bundle).filter((p) => p.startsWith("agents/"))).toEqual([
    "agents/planner.md",
  ]);
  expect(strFromU8(bundle["agents/planner.md"])).toBe(plannerText);
});

test("offers a removed member again while preserving a deselection across revisions", async () => {
  const f = await agentSource([
    ["root/agents/planner.md", plannerText],
    ["root/agents/reader.md", plannerText.replace("planner", "reader")],
  ]);
  await f.post("imports/github", { ...f.input, names: ["planner"] });
  await f.owner.request("stacks/kit", "PUT", { skills: [] });
  expect((await f.preview()).added).toMatchObject([
    { name: "planner" },
    { name: "reader", optional: true },
  ]);
  f.advance();
  const review = await f.preview();
  expect(review.added).toMatchObject([
    { name: "planner" },
    { name: "reader", optional: true },
  ]);
  await f.post(f.route, {
    sha: review.sha,
    add: ["planner"],
    update: [],
    remove: [],
  });
  expect(Object.keys(await f.bundle())).not.toContain("agents/reader.md");
  expect(
    (
      await f.post(f.route, {
        sha: (await f.preview()).sha,
        add: ["reader"],
        update: [],
        remove: [],
      })
    ).ok,
  ).toBe(true);
  expect((await f.preview()).differs).toBe(false);
});

test.each(["{}", '{"mcpServers":{}}', '{"mcpServers":{"broken":false}}', "{"])(
  "does not count servers in %s",
  (content) => {
    expect(runningCode([{ path: ".mcp.json", content }]).summary).toMatchObject(
      [{ label: "MCP configuration file" }],
    );
  },
);

test.each(["skill", "agent", "mcp", "archived", "private", "sibling"])(
  "carries a subagent whose name belongs to a %s",
  async (kind) => {
    const entries: SourceEntries = [["root/agents/planner.md", plannerText]];
    if (kind === "sibling")
      entries.push(["root/skills/planner/SKILL.md", plannerText]);
    const f = await agentSource(entries);
    let creator = f.owner;
    if (kind === "private") {
      creator = await person("Ash", crypto.randomUUID() + "@grove.example");
      await db.client.insert(membership).values({
        workspaceId: f.workspace.id,
        userId: creator.userId,
        role: "member",
      });
    }
    if (kind === "agent" || kind === "mcp") {
      expect(
        (
          await creator.request(
            "skills/planner/item",
            "POST",
            kind === "agent"
              ? {
                  kind,
                  name: "planner",
                  description: "Local",
                  instructions: "Local.",
                }
              : {
                  kind,
                  name: "planner",
                  server: {
                    description: "Local",
                    command: "echo ok",
                    secrets: [],
                  },
                },
          )
        ).ok,
      ).toBe(true);
    } else if (kind !== "sibling") {
      expect(
        (
          await creator.request("skills", "POST", {
            name: "planner",
            description: "Local",
            instructions: "Local.",
          })
        ).ok,
      ).toBe(true);
      if (kind === "archived")
        await creator.request("skills/planner/state", "PUT", {
          state: "archived",
        });
    }
    const result = await (await f.post("imports/github", f.input)).json();
    expect(result.subagents).toBeUndefined();
    expect(result.skipped.join(" ")).toMatch(/already exists|archived/i);
    expect(strFromU8((await f.bundle())["agents/planner.md"])).toBe(
      plannerText,
    );
    expect((await f.preview()).added).toMatchObject([
      { name: "planner", reasonCode: "nameTaken" },
    ]);
  },
);

test("carries a new upstream subagent when its name is taken", async () => {
  const entries: SourceEntries = [
    ["root/skills/planner/SKILL.md", plannerText],
  ];
  const f = await agentSource(entries);
  await f.post("imports/github", f.input);
  entries.push(["root/agents/planner.md", plannerText]);
  f.advance();
  const review = await f.preview();
  expect(review.added).toMatchObject([{ reasonCode: "nameTaken" }]);
  const applied = await (
    await f.post(f.route, {
      sha: review.sha,
      add: [],
      update: [],
      remove: [],
    })
  ).json();
  expect(applied.skipped).toContain(
    "planner: A skill with this name already exists",
  );
  expect(strFromU8((await f.bundle())["agents/planner.md"])).toBe(plannerText);
});

async function legacyStack(running: boolean) {
  const entries: SourceEntries = [
    ["root/agents/planner.md", plannerText],
    ["root/agents/helper/SKILL.md", plannerText.replace("planner", "helper")],
    ["root/agents/extra/SKILL.md", plannerText.replace("planner", "extra")],
  ];
  if (running) entries.push(["root/hooks/start", "echo ok"]);
  const f = await agentSource(entries, { agents: "./skills" });
  const input = { ...f.input, names: ["helper"] };
  const review = await (await f.post("imports/github/preview", input)).json();
  expect(review.skills).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ name: "helper", kind: "skill" }),
    ]),
  );
  expect(
    (
      await f.post("imports/github", {
        ...input,
        allow_code: true,
        fingerprint: review.carried.running.fingerprint ?? undefined,
      })
    ).ok,
  ).toBe(true);
  const [kit] = await db.client
    .update(stack)
    .set({ acceptedSource: null })
    .where(eq(stack.workspaceId, f.workspace.id))
    .returning();
  await db.client
    .insert(blob)
    .values({
      hash: digest(Buffer.from(plannerText)),
      content: plannerText,
      size: plannerText.length,
      binary: false,
    })
    .onConflictDoNothing();
  await db.client.insert(stackPluginFile).values({
    stackId: kit.id,
    path: "agents/planner.md",
    blobHash: digest(Buffer.from(plannerText)),
  });
  return { ...f, entries };
}

test.each(["convert", "decline", "clash"])(
  "reviews a main-era partial stack and handles a later conversion: %s",
  async (choice) => {
    const f = await legacyStack(choice !== "decline");
    expect(await f.preview()).toMatchObject({
      added: expect.arrayContaining([
        expect.objectContaining({
          name: "planner",
          conversion: true,
          optional: true,
        }),
        expect.objectContaining({ name: "extra" }),
      ]),
      codeChanges: [],
    });
    if (choice === "clash")
      await f.owner.request("skills", "POST", {
        name: "planner",
        description: "Local",
        instructions: "Local.",
      });
    f.advance();
    const review = await f.preview();
    expect(review.added).toContainEqual(
      expect.objectContaining({
        name: "planner",
        conversion: true,
        ...(choice === "clash" ? { reasonCode: "nameTaken" } : {}),
      }),
    );
    const response = await f.post(f.route, {
      sha: review.sha,
      add: choice === "convert" ? ["extra", "planner"] : ["extra"],
      update: [],
      remove: [],
      allow_code: true,
      fingerprint: review.fingerprint ?? undefined,
    });
    expect(response.ok, await response.text()).toBe(true);
    expect(strFromU8((await f.bundle())["agents/planner.md"])).toBe(
      plannerText,
    );
    expect(
      (await f.preview()).added.some(
        (s: { name: string }) => s.name === "planner",
      ),
    ).toBe(choice !== "convert");
  },
);

test.each([{ agents: "./readers" }, { agents: ["./readers"] }])(
  "exports a declared agents folder with carried files: %j",
  async ({ agents }) => {
    const f = await agentSource(
      [
        ["root/readers/plan.md", plannerText],
        ["root/readers/notes.txt", "Read."],
        [
          "root/.cursor-plugin/plugin.json",
          JSON.stringify({ name: "kit", agents: "./writers" }),
        ],
        ["root/writers/reed.md", plannerText.replace("planner", "reed")],
      ],
      { agents },
    );
    await f.post("imports/github", { ...f.input, names: ["planner", "reed"] });
    const bundle = await f.bundle();
    expect(strFromU8(bundle["agents/planner.md"])).toBe(plannerText);
    expect(bundle["agents/reed.md"]).toBeDefined();
    expect(strFromU8(bundle["readers/notes.txt"])).toBe("Read.");
    expect(JSON.parse(strFromU8(bundle["plugin.json"])).agents).toEqual([
      "./readers",
      "./agents",
    ]);
    expect(
      JSON.parse(strFromU8(bundle[".cursor-plugin/plugin.json"])).agents,
    ).toBe("./agents");
  },
);

test("refuses public stack copy when the imported subagent name is taken", async () => {
  const f = await agentSource([["root/agents/planner.md", plannerText]]);
  await f.post("imports/github", f.input);
  const { token } = await (
    await f.owner.request("stacks/kit/link", "PUT", { enabled: true })
  ).json();
  const visitor = await person("Fern", crypto.randomUUID() + "@grove.example");
  await visitor.request("workspaces", "POST", { name: "Fern" });
  await visitor.request("skills", "POST", {
    name: "planner",
    description: "Local",
    instructions: "Local.",
  });
  expect(
    await (await visitor.request("imports/stack/" + token)).json(),
  ).toMatchObject({ taken: ["planner"] });
  expect(
    (
      await visitor.request("imports/stack/" + token, "POST", {
        name: "copy",
        names: ["planner"],
      })
    ).status,
  ).toBe(409);
});

test("trims a block scalar in the subagent rename note", async () => {
  const f = await agentSource([
    [
      "root/agents/planner.md",
      plannerText.replace("name: planner", "name: |\n  Planner"),
    ],
  ]);
  const review = await (await f.post("imports/github/preview", f.input)).json();
  expect(review.skills[0].notes).toEqual(["Renamed from Planner"]);
});

test("keeps a skill when its parent is the declared agents folder", async () => {
  const f = await agentSource(
    [
      ["root/skills/helper/SKILL.md", plannerText.replace("planner", "helper")],
      ["root/skills/helper/notes.md", plannerText],
    ],
    { agents: "./skills" },
  );
  const review = await (await f.post("imports/github/preview", f.input)).json();
  expect(review.skills).toMatchObject([{ kind: "skill", name: "helper" }]);
});

test("exports a declined conversion at its original custom path", async () => {
  const entries: SourceEntries = [["root/readers/Plan One.md", "Invalid."]];
  const f = await agentSource(entries, { agents: "./readers" });
  await f.post("imports/github", f.input);
  entries[0][1] = plannerText;
  f.advance();
  const review = await f.preview();
  expect(review.added).toMatchObject([{ name: "planner", conversion: true }]);
  expect(
    (
      await f.post(f.route, {
        sha: review.sha,
        add: [],
        remove: [],
        update: [],
      })
    ).ok,
  ).toBe(true);
  const bundle = await f.bundle();
  expect(strFromU8(bundle["readers/Plan One.md"])).toBe(plannerText);
  expect(bundle["agents/planner.md"]).toBeUndefined();
});

test("keeps both originals when another carried file occupies the export path", async () => {
  const f = await agentSource([
    ["root/agents/reviewer.md", plannerText],
    ["root/agents/planner.md", "Invalid."],
  ]);
  const result = await (await f.post("imports/github", f.input)).json();
  expect(result.skipped.join(" ")).toContain("export path already exists");
  const bundle = await f.bundle();
  expect(strFromU8(bundle["agents/reviewer.md"])).toBe(plannerText);
  expect(strFromU8(bundle["agents/planner.md"])).toBe("Invalid.");
});

test.each(["rename", "canonical"])(
  "moves an imported subagent source on %s",
  async (change) => {
    const entries: SourceEntries = [["root/agents/old.md", plannerText]];
    const f = await agentSource(entries);
    await f.post("imports/github", f.input);
    if (change === "rename") entries.pop();
    const path = change === "rename" ? "new" : "planner";
    entries.push(["root/agents/" + path + ".md", plannerText + " Again."]);
    f.advance();
    expect(await f.preview()).toMatchObject({
      changed: [{ name: "planner" }],
      removed: [],
      added: [],
    });
    expect(
      (
        await f.post(f.route, {
          sha: (await f.preview()).sha,
          add: [],
          update: ["planner"],
          remove: [],
        })
      ).ok,
    ).toBe(true);
    expect((await f.preview()).differs).toBe(false);
    const bundle = await f.bundle();
    expect(strFromU8(bundle["agents/planner.md"])).toBe(
      plannerText + " Again.",
    );
    if (change === "canonical")
      expect(strFromU8(bundle["agents/old.md"])).toBe(plannerText);
  },
);

test("shows the carried path shadowed by a retained item", async () => {
  const entries: SourceEntries = [["root/reviewers/planner.md", plannerText]];
  const f = await agentSource(entries, { agents: ["./reviewers", "./agents"] });
  await f.post("imports/github", f.input);
  entries.push(["root/agents/planner.md", "Invalid."]);
  f.advance();
  expect(await f.preview()).toMatchObject({
    added: [
      {
        name: "agents/planner.md",
        reason: expect.stringContaining("exports to this path"),
      },
    ],
    removed: [],
  });
  await f.post(f.route, {
    sha: (await f.preview()).sha,
    add: [],
    update: [],
    remove: [],
  });
  expect(strFromU8((await f.bundle())["agents/planner.md"])).toBe(plannerText);
});

test("counts MCP configuration entries without transport fields", () => {
  expect(
    runningCode([
      { path: ".mcp.json", content: '{"mcpServers":{"first":{},"second":{}}}' },
    ]).description,
  ).toBe("2 MCP servers");
});

test("keeps a sibling agent file when the same-name skill is deselected", async () => {
  const f = await agentSource([
    ["root/skills/planner/SKILL.md", plannerText],
    ["root/agents/planner.md", plannerText],
  ]);
  await f.post("imports/github", { ...f.input, names: [] });
  expect(strFromU8((await f.bundle())["agents/planner.md"])).toBe(plannerText);
  expect((await f.preview()).added).toContainEqual(
    expect.objectContaining({ kind: "agent", reasonCode: "nameTaken" }),
  );
});

test("approves the full source before an editor adds a deselected skill", async () => {
  const f = await agentSource([
    ["root/skills/planner/SKILL.md", plannerText],
    ["root/skills/reader/SKILL.md", plannerText.replace("planner", "reader")],
    ["root/hooks/start", "echo ok"],
  ]);
  const denied = await f.post("imports/github", f.input);
  expect((await denied.json()).message).toContain(
    "1 hook · hooks/start\nand 2 skills",
  );
  const review = await (await f.post("imports/github/preview", f.input)).json();
  const fingerprint = review.carried.running.fingerprint;
  expect(review.carried.running.summary).toContainEqual(
    expect.objectContaining({
      paths: expect.arrayContaining([
        "skills/planner/SKILL.md",
        "skills/reader/SKILL.md",
      ]),
    }),
  );
  expect(
    (
      await f.post("imports/github", {
        ...f.input,
        allow_code: true,
        fingerprint,
      })
    ).ok,
  ).toBe(true);
  const editor = await person("Elm", crypto.randomUUID() + "@grove.example");
  await db.client.insert(membership).values({
    workspaceId: f.workspace.id,
    userId: editor.userId,
    role: "member",
  });
  await f.owner.request("stacks/kit/access", "PUT", {
    grants: [{ kind: "user", id: editor.userId, level: "edit" }],
  });
  const check = await f.preview();
  expect(check).toMatchObject({
    fingerprint,
    codeChanges: [],
    added: [{ name: "reader" }],
  });
  const response = await f.post(
    f.route,
    { sha: check.sha, add: ["reader"], remove: [], update: [] },
    editor.cookie,
  );
  expect(response.ok, await response.text()).toBe(true);
  expect(await f.preview()).toMatchObject({ differs: false, fingerprint });
});

test("leaves MCP files out of a standalone skill preview", async () => {
  const f = await agentSource([
    ["root/skills/planner/SKILL.md", plannerText],
    ["root/.mcp.json", '{"mcpServers":{"reader":{}}}'],
  ]);
  const review = await (
    await f.post("imports/github/preview", { url: f.input.url })
  ).json();
  expect(review.skills).toHaveLength(1);
  expect(review.servers).toBeUndefined();
});

test("keeps legacy conversion offers stable until explicitly declined", async () => {
  const f = await legacyStack(true);
  const review = await f.preview();
  const input = { sha: review.sha, add: [], update: [], remove: [] };
  expect((await f.post(f.route, input)).ok).toBe(true);
  expect(await f.preview()).toEqual(review);
  const call = await connector(f.owner.cookie, f.source);
  expect(
    await call("update_from_source", {
      name: "kit",
      kind: "stack",
      dry_run: true,
    }),
  ).toContain("Added · planner · Becomes a subagent");
  expect((await f.post(f.route, { ...input, decline: ["planner"] })).ok).toBe(
    true,
  );
  expect((await f.preview()).added).toMatchObject([{ name: "extra" }]);
  expect(strFromU8((await f.bundle())["agents/planner.md"])).toBe(plannerText);
});

test.each([true, false])(
  "keeps a renamed legacy conversion optional after decline=%s",
  async (declined) => {
    const f = await legacyStack(true);
    if (declined) {
      const input = {
        sha: (await f.preview()).sha,
        add: [],
        update: [],
        remove: [],
        decline: ["planner"],
      };
      expect((await f.post(f.route, input)).ok).toBe(true);
      expect((await (await f.post(f.route, input)).json()).skipped).toContain(
        "planner: Already declined.",
      );
    }
    f.entries[0][0] = "root/agents/moved.md";
    f.advance();
    const review = await f.preview();
    expect(review.codeChanges.length).toBeGreaterThan(0);
    const rows = review.added.filter(
      (row: { name: string }) => row.name === "planner",
    );
    expect(rows).toMatchObject(
      declined ? [] : [{ optional: true, conversion: true }],
    );
    const result = await f.post(f.route, {
      sha: review.sha,
      add: ["extra"],
      update: [],
      remove: [],
      allow_code: true,
      fingerprint: review.fingerprint,
    });
    expect(result.ok, await result.text()).toBe(true);
    if (declined) {
      const [kit] = await db.client
        .select()
        .from(stack)
        .where(eq(stack.workspaceId, f.workspace.id));
      expect(kit.acceptedSource?.declinedConversions).toEqual([
        "agents/moved.md",
      ]);
    }
    expect(strFromU8((await f.bundle())["agents/moved.md"])).toBe(plannerText);
  },
);

test("moves a deselection to the renamed source path", async () => {
  const entries: SourceEntries = [["root/agents/old.md", plannerText]];
  const f = await agentSource(entries);
  await f.post("imports/github", { ...f.input, names: [] });
  entries[0][0] = "root/agents/new.md";
  f.advance();
  expect((await f.preview()).added).toMatchObject([
    { name: "planner", optional: true },
  ]);
  const call = await connector(f.owner.cookie, f.source);
  await call("update_from_source", { kind: "stack", name: "kit" });
  expect((await f.bundle())["agents/planner.md"]).toBeUndefined();
  const [kit] = await db.client
    .select()
    .from(stack)
    .where(eq(stack.workspaceId, f.workspace.id));
  expect(kit.acceptedSource?.omittedAgents).toEqual(["agents/new.md"]);
});

test("updates both existing members when their source paths swap", async () => {
  const reader = plannerText.replace("planner", "reader");
  const entries: SourceEntries = [
    ["root/agents/planner.md", plannerText],
    ["root/agents/reader.md", reader],
  ];
  const f = await agentSource(entries);
  await f.post("imports/github", { ...f.input, names: ["planner", "reader"] });
  entries[0][1] = reader + " Changed.";
  entries[1][1] = plannerText + " Again.";
  f.advance();
  const review = await f.preview();
  expect(review).toMatchObject({ added: [], removed: [] });
  expect(
    review.changed.map((row: { name: string }) => row.name).sort(),
  ).toEqual(["planner", "reader"]);
  expect(
    (
      await f.post(f.route, {
        sha: review.sha,
        add: [],
        remove: [],
        update: ["planner", "reader"],
      })
    ).ok,
  ).toBe(true);
  const bundle = await f.bundle();
  expect(strFromU8(bundle["agents/planner.md"])).toBe(entries[1][1]);
  expect(strFromU8(bundle["agents/reader.md"])).toBe(entries[0][1]);
});

test.each([false, true])(
  "preserves a manually shared member across plugins, shared root=%s",
  async (shared) => {
    const base = "https://github.com/grove/tools/tree/main";
    const entries: SourceEntries = [
      ["root/skills/seed/SKILL.md", plannerText.replace("planner", "seed")],
    ];
    if (shared)
      entries.push([
        "root/.claude-plugin/marketplace.json",
        JSON.stringify({
          plugins: [
            { name: "first", source: "./", agents: "./first" },
            { name: "second", source: "./", agents: "./second" },
          ],
        }),
      ]);
    else entries.push(["root/sub/plugin.json", '{"name":"second"}']);
    entries.push([
      shared ? "root/second/planner.md" : "root/sub/agents/planner.md",
      plannerText,
    ]);
    const f = await agentSource(entries);
    const first = await f.post("imports/github", {
      ...f.input,
      url: base + (shared ? "#plugin=first" : ""),
      names: ["seed"],
    });
    expect(first.ok, await first.text()).toBe(true);
    const second = await f.post("imports/github", {
      ...f.input,
      url: base + (shared ? "#plugin=second" : "/sub"),
      stack: { name: "second", description: "Other" },
    });
    expect(second.ok, await second.text()).toBe(true);
    expect(
      (
        await f.owner.request("stacks/kit", "PUT", {
          skills: ["seed", "planner"],
        })
      ).ok,
    ).toBe(true);
    entries.push([
      shared ? "root/first/planner.md" : "root/agents/planner.md",
      plannerText + " Incoming.",
    ]);
    f.advance();
    const review = await f.preview();
    expect(review).toMatchObject({
      changed: [],
      removed: [],
      added: expect.arrayContaining([
        expect.objectContaining({ name: "planner", reasonCode: "nameTaken" }),
      ]),
    });
    expect(
      (
        await f.post(f.route, {
          sha: review.sha,
          add: [],
          update: [],
          remove: [],
        })
      ).ok,
    ).toBe(true);
    for (const name of ["kit", "second"]) {
      const response = await f.owner.request("stacks/" + name + "/download");
      const bundle = unzipSync(new Uint8Array(await response.arrayBuffer()));
      expect(strFromU8(bundle["agents/planner.md"])).toBe(plannerText);
    }
  },
);

test("resolves carried plugin dependencies against workspace stacks", async () => {
  const f = await agentSource(
    [
      [
        "root/skills/tally/SKILL.md",
        "---\nname: tally\ndescription: Count entries\n---\nCount entries.",
      ],
    ],
    { name: "ledger-guard", dependencies: ["form-kit", { name: "relay" }, 5] },
  );
  const input = {
    ...f.input,
    names: ["tally"],
    stack: { name: "ledger-guard", description: "Count entries" },
  };
  const missing = [{ name: "form-kit" }, { name: "relay" }];
  const preview = async () =>
    (await f.post("imports/github/preview", input)).json();
  const detail = async () =>
    (await f.owner.request("stacks/ledger-guard")).json();
  const review = await preview();
  expect(review.requires).toEqual(missing);
  const imported = await f.post("imports/github", {
    ...input,
    allow_code: true,
    fingerprint: review.carried.running.fingerprint,
  });
  expect(imported.ok, await imported.text()).toBe(true);
  expect((await detail()).requires).toEqual(missing);
  await f.owner.request("stacks", "POST", {
    name: "form-kit",
    description: "Forms",
  });
  const resolved = [{ name: "form-kit", stack: "form-kit" }, { name: "relay" }];
  expect((await preview()).requires).toEqual(resolved);
  expect((await detail()).requires).toEqual(resolved);
});
