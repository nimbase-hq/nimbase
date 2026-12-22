import { digest } from "../server/blob-store.js";
import { gzipTar } from "./tar.js";
import { expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { strFromU8, unzipSync, zipSync, strToU8 } from "fflate";
import { app, connection, connector, db, person } from "./app.js";
import { stack } from "../server/db/schema.js";
import { itemInput } from "../shared/item-document.js";
import {
  replacePluginFiles,
  runningCode,
  storedRunningCode,
} from "../server/plugin-files.js";

const agent = {
  name: "inspector",
  kind: "agent",
  description: "Inspect changes",
  instructions: "Check each change.",
  tools: "Read, Search",
  model: "oak",
};
const mcp = {
  name: "tracker",
  kind: "mcp",
  server: {
    description: "Find issues",
    command: "runner 'two words' \"one more\" ''",
    secrets: [{ name: "ISSUES_TOKEN", hint: "Project settings" }],
  },
};
test.each([
  ...[
    "API_TOKEN=abc123 runner",
    "env API_TOKEN=abc123 runner",
    "runner --header 'Authorization: Bearer abc123'",
    "runner -H 'X-Api-Key: abc123'",
    "runner -p abc123",
    "runner https://u:p@e.test/?token=abc123",
  ].map((command) => ({ command })),
  ...[
    "PATH",
    "HOME",
    "SHELL",
    "USER",
    "NODE_OPTIONS",
    "PYTHONPATH",
    "LD_TEST",
    "DYLD_TEST",
  ].map((name) => ({ command: "runner", secrets: [{ name }] })),
  { command: "runner", secrets: [{ name: "TOKEN" }, { name: "TOKEN" }] },
  {
    command: "runner",
    secrets: Array.from({ length: 21 }, (_, i) => ({ name: "KEY_" + i })),
  },
  { url: "https://e.test/#token=abc123" },
  { url: "https://e.test/a b" },
  { url: "invalid" },
  { url: "ftp://example.test/" },
  { url: "http://example.test" },
  { url: "https://user:pass@example.test" },
  { url: "https://example.test/?token=" },
  { url: "https://example.test/?api_key=fiction" },
  { url: "https://example.test", command: "both" },
  { command: " " },
  { command: "a".repeat(501) },
  { command: "first\nsecond" },
  { command: "a\u007fb" },
  { command: "runner --token=fixture" },
  { command: "runner 'open" },
  { command: "runner", secrets: [{ name: "lower" }] },
  { command: "runner", secrets: [{ name: "A".repeat(65) }] },
  { command: "runner", secrets: [{ name: "OK", hint: "two\nlines" }] },
  { command: "runner", secrets: [{ name: "OK", hint: "a".repeat(121) }] },
  { command: "runner", secrets: [{ name: "OK", value: "fixture" }] },
])("refuses invalid server input %j", (fields) => {
  expect(
    itemInput.safeParse({
      ...mcp,
      server: { description: "Connect", secrets: [], ...fields },
    }).success,
  ).toBe(false);
});
test.each(["http://127.0.0.1", "http://[::1]"])(
  "accepts loopback %s",
  (url) => {
    expect(
      itemInput.safeParse({
        ...mcp,
        server: { description: "Connect", secrets: [], url },
      }).success,
    ).toBe(true);
  },
);
test.each([
  [
    { command: "runner", secrets: [{ name: "lower" }] },
    "Use capital letters, digits and underscores for a secret name.",
  ],
  [
    { command: "runner", url: "https://e.test" },
    "Give a web address or a command, not both.",
  ],
] as const)("explains invalid server fields", (fields, message) => {
  expect(
    itemInput.safeParse({ ...mcp, server: { ...mcp.server, ...fields } }).error
      ?.issues[0].message,
  ).toBe(message);
});
test.each([agent, mcp])(
  "versions, restores, shares and retires a $kind",
  async (input) => {
    const owner = await person("Vale", input.kind + "@kind.example");
    await owner.request("workspaces", "POST", { name: "Garden" });
    const path = "skills/" + input.name;
    const created = await owner.request(path + "/item", "POST", input);
    expect(created.status).toBe(201);
    const first = await created.json();
    const collision = await owner.request(path + "/item", "POST", {
      ...(input.kind === "agent" ? mcp : agent),
      name: input.name,
    });
    expect(collision.status).toBe(409);
    for (const extra of [
      { files: [{ path: "extra", content: "x" }] },
      { attachments: [] },
    ])
      expect(
        (await owner.request(path + "/item", "PUT", { ...input, ...extra }))
          .status,
      ).toBe(400);

    expect(first.files).toHaveLength(1);
    expect(first.files[0].path).toBe(
      input.kind === "agent" ? "AGENT.md" : "server.json",
    );
    const changed =
      "server" in input
        ? {
            ...input,
            server: {
              description: "New",
              url: "http://localhost:8080",
              secrets: [],
            },
          }
        : { ...input, description: "New", instructions: "Changed" };
    const edited = await owner.request(path + "/item", "PUT", {
      ...changed,
      bump: "major",
      message: "Revise",
    });
    expect(await edited.json()).toMatchObject({
      kind: input.kind,
      semver: "1.0.0",
      description: "New",
    });
    expect(await (await owner.request(path + "/versions")).json()).toHaveLength(
      2,
    );
    const restored = await owner.request(path + "/restore", "POST", {
      version: "0.1.0",
    });
    expect(await restored.json()).toMatchObject({
      semver: "1.0.1",
      files: first.files,
    });
    expect(
      (await owner.request(path + "/link", "PUT", { enabled: true })).status,
    ).toBe(404);
    expect(
      (
        await owner.request(path + "/access", "PUT", {
          grants: [{ kind: "workspace", level: "use" }],
        })
      ).status,
    ).toBe(200);
    await owner.request("skills", "POST", {
      name: "guide",
      description: "Review",
      instructions: "Read.",
    });
    expect(
      (
        await owner.request("skills/guide/state", "PUT", {
          state: "deprecated",
          reason: "Replaced",
          replacement: input.name,
        })
      ).status,
    ).toBe(400);
    for (const state of ["deprecated", "archived"])
      expect(
        await (
          await owner.request(path + "/state", "PUT", {
            state,
            ...(state === "deprecated" && { reason: "Replaced" }),
          })
        ).json(),
      ).toMatchObject({ state, kind: input.kind });
  },
);
test("exports root files, merges collisions and keeps the incoming trust baseline independent of local items", async () => {
  const owner = await person("Moss", "bundle@kind.example");
  await owner.request("workspaces", "POST", { name: "Garden" });
  for (const input of [agent, mcp])
    await owner.request("skills/" + input.name + "/item", "POST", input);
  await owner.request("stacks", "POST", { name: "kit", description: "Kit" });
  const bundle = async () =>
    unzipSync(
      new Uint8Array(
        await (await owner.request("stacks/kit/download")).arrayBuffer(),
      ),
    );
  const [row] = await db.client
    .select()
    .from(stack)
    .where(eq(stack.name, "kit"));
  const call = await connector(owner.cookie);
  const baseline = await storedRunningCode(db.client, row.id, []);
  await owner.request("stacks/kit", "PUT", { skills: [agent.name, mcp.name] });
  for (const [tool, args] of [
    ["get_stack", { name: "kit" }],
    ["list_stacks", {}],
  ] as const)
    expect(await call(tool, args)).toContain("Runs code: 1 MCP server");
  const files = await bundle();
  expect(strFromU8(files["agents/inspector.md"])).toContain(
    "---\n\nCheck each change.",
  );
  expect(
    runningCode(
      Object.entries(files).map(([path, bytes]) => ({
        path,
        bytes: Buffer.from(bytes),
      })),
    ).summary.some((g) => g.label === "MCP server"),
  ).toBe(true);
  expect(await storedRunningCode(db.client, row.id, [])).toEqual(baseline);
  for (const invalid of ["broken", "null", "[]", '"abc123"']) {
    await replacePluginFiles(db.client, row.id, [
      { path: ".mcp.json", bytes: Buffer.from(invalid) },
    ]);
    expect(
      JSON.parse(strFromU8((await bundle())[".mcp.json"])).mcpServers.tracker
        .command,
    ).toBe("runner");
  }
  const config = {
    mcpServers: { tracker: { command: "old" }, spare: { command: "keep" } },
  };
  await replacePluginFiles(
    db.client,
    row.id,
    ["mcp.json", ".mcp.json", "agents/inspector.md"].map((path) => ({
      path,
      bytes: Buffer.from(JSON.stringify(config)),
    })),
  );
  expect(await call("list_stacks")).toContain("Runs code: 2 MCP servers");
  const merged = await bundle();
  expect(merged["agents/inspector.md"]).toEqual(files["agents/inspector.md"]);
  for (const path of ["mcp.json", ".mcp.json"])
    expect(JSON.parse(strFromU8(merged[path])).mcpServers).toEqual({
      spare: { command: "keep" },
      tracker: {
        ...(path === "mcp.json" && { type: "stdio" }),
        command: "runner",
        args: ["two words", "one more", ""],
        env: { ISSUES_TOKEN: "${ISSUES_TOKEN}" },
      },
    });
  await owner.request("skills/tracker/state", "PUT", { state: "archived" });
  expect(JSON.parse(strFromU8((await bundle())[".mcp.json"]))).toEqual(config);
});
test("CLI, access tokens and connector tools cannot install or overwrite a web item", async () => {
  const owner = await person("Leaf", "consumers@kind.example");
  await owner.request("workspaces", "POST", { name: "Garden" });
  const form = new FormData();
  form.set("name", "kit");
  form.set(
    "file",
    new File(
      [
        new Uint8Array(
          zipSync({
            "plugin.json": strToU8('{"name":"kit"}'),
            "agents/inspector.md": strToU8(
              "---\nname: inspector\ndescription: Inspect\n---\nInspect.",
            ),
          }),
        ),
      ],
      "kit.zip",
    ),
  );
  expect(
    await (
      await app.request("/api/imports/zip", {
        method: "POST",
        headers: { cookie: owner.cookie },
        body: form,
      })
    ).json(),
  ).toMatchObject({ subagents: ["inspector"] });
  const { token } = await connection(
    async (url, init) => app.fetch(new Request(url, init)),
    owner.cookie,
  );
  const { value } = await (
    await owner.request("access-tokens", "POST", {
      name: "Fixture",
      stack: "kit",
    })
  ).json();
  for (const bearer of [token, value]) {
    const read = (path: string) =>
      app.request("/api/" + path, {
        headers: { authorization: "Bearer " + bearer },
      });
    expect(await (await read("skills?locked=1")).json()).toEqual([]);
    expect(await (await read("stacks/kit/members")).json()).toMatchObject({
      names: [],
      archived: [],
    });
    expect((await read("skills/inspector/versions/1")).status).toBe(404);
  }
  const headers = {
    authorization: "Bearer " + token,
    "content-type": "application/json",
  };
  const files = [
    {
      path: "SKILL.md",
      content: "---\nname: inspector\ndescription: Inspect\n---\nInspect.",
    },
  ];
  for (const base of [undefined, 1]) {
    const write = await app.request("/api/skills/inspector/files", {
      method: "PUT",
      headers,
      body: JSON.stringify({ files, base, message: "Publish" }),
    });
    expect(write.status).toBe(404);
  }
  const stored = await (await owner.request("skills/inspector")).json();
  const bytes = Buffer.from(stored.files[0].content);
  const prepare = await app.request("/api/blobs/prepare", {
    method: "POST",
    headers,
    body: JSON.stringify([{ hash: digest(bytes), size: bytes.length }]),
  });
  expect(await prepare.json()).toMatchObject([{ target: { method: "PUT" } }]);
  const rpc = async (method: string, params: unknown) =>
    (
      await (
        await app.request("/mcp", {
          method: "POST",
          headers: {
            ...headers,
            accept: "application/json, text/event-stream",
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        })
      ).json()
    ).result;
  expect((await rpc("tools/list", {})).tools).toHaveLength(28);
  expect(
    (
      await rpc("initialize", {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "Fixture", version: "1" },
      })
    ).instructions,
  ).not.toContain("inspector");
  const call = await connector(owner.cookie);
  expect(await call("get_usage", { skill: "inspector" })).toBe(
    "inspector is a subagent. Open it in the web app.",
  );
  expect(await call("get_stack", { name: "kit" })).not.toContain("Runs code:");
  expect(await call("list_stacks")).not.toContain("Runs code:");
  expect(
    await call("share", {
      kind: "skill",
      name: "inspector",
      with: "workspace",
      level: "use",
    }),
  ).toContain("the subagent inspector");
  const upload = (await call("upload_link")).match(
    /'(http[^']+\/api\/uploads\/[^']+)'/,
  )![1];
  const rejected = await app.request(upload, {
    method: "POST",
    body: gzipTar([[files[0].path, files[0].content]]),
  });
  expect(await rejected.text()).toContain("inspector is a subagent");

  expect(await call("find_skills")).not.toContain("inspector");
  for (const [tool, extra] of [
    ["use_skill", {}],
    ["get_skill", {}],
    ["skill_history", {}],
    ["restore_skill", { version: "1" }],
    [
      "save_skill",
      { description: "Edit", instructions: "Edit", message: "Revise" },
    ],
  ] as const)
    expect(await call(tool, { name: "inspector", ...extra })).toBe(
      "inspector is a subagent. Open it in the web app.",
    );
  expect(await call("delete", { kind: "skill", name: "inspector" })).toBe(
    "Deleted the subagent inspector.",
  );
});
test.each([
  { name: "Bad name" },
  { name: "a".repeat(65) },
  { description: "" },
  { description: "a".repeat(1025) },
  { instructions: 42 },
  { tools: [] },
  { model: 42 },
])("rejects invalid subagent fields %j", (fields) => {
  expect(itemInput.safeParse({ ...agent, ...fields }).success).toBe(false);
});

test("reviews a public mixed bundle before copying it across workspaces", async () => {
  const owner = await person("Cedar", "source@kind.example");
  await owner.request("workspaces", "POST", { name: "Thicket" });
  for (const input of [agent, mcp])
    await owner.request("skills/" + input.name + "/item", "POST", input);
  await owner.request("stacks", "POST", {
    name: "orchard",
    description: "Tools",
  });
  await owner.request("stacks/orchard", "PUT", {
    skills: [agent.name, mcp.name],
  });
  const { token } = await (
    await owner.request("stacks/orchard/link", "PUT", { enabled: true })
  ).json();
  const path = "/api/public/stacks/" + token;
  const summary = await (await app.request(path)).json();
  expect(summary.skills.map((s: { kind: string }) => s.kind)).toEqual([
    "agent",
    "mcp",
  ]);
  const setup = await (
    await app.request(path + "/plugin-file?path=.mcp.json")
  ).json();
  expect(JSON.parse(setup.content).mcpServers.tracker.env).toEqual({
    ISSUES_TOKEN: "${ISSUES_TOKEN}",
  });
  const visitor = await person("Alder", "copy@kind.example");
  await visitor.request("workspaces", "POST", { name: "Glade" });
  const copy = (approval = {}) =>
    visitor.request("imports/stack/" + token, "POST", {
      name: "orchard",
      names: [agent.name, mcp.name],
      ...approval,
    });

  expect((await copy({ names: [] })).status).toBe(400);
  expect((await copy()).status).toBe(403);
  expect(
    (
      await copy({
        allow_code: true,
        fingerprint: summary.pluginFiles.running.fingerprint,
      })
    ).status,
  ).toBe(201);
  await owner.request("skills", "POST", {
    name: "guide",
    description: "Review",
    instructions: "Read.",
  });
  await owner.request("stacks/orchard", "PUT", {
    skills: ["guide", agent.name, mcp.name],
  });
  const passive = await person("Birch", "passive@kind.example");
  await passive.request("workspaces", "POST", { name: "Grove" });
  expect(
    (
      await passive.request("imports/stack/" + token, "POST", {
        name: "passive",
        names: ["guide"],
      })
    ).status,
  ).toBe(201);
  const [sourceRow] = await db.client
    .select()
    .from(stack)
    .where(eq(stack.link, token));
  await replacePluginFiles(db.client, sourceRow.id, [
    {
      path: ".mcp.json",
      bytes: Buffer.from(
        JSON.stringify({ mcpServers: { tracker: { command: "carried" } } }),
      ),
    },
  ]);
  const copier = await person("Elm", "carry@kind.example");
  await copier.request("workspaces", "POST", { name: "Wood" });
  const reviewPath = "imports/stack/" + token;
  const { running } = await (
    await copier.request(reviewPath + "?member=inspector")
  ).json();
  const selected = { name: "kit", names: ["inspector"], allow_code: true };
  expect(
    (
      await copier.request(reviewPath, "POST", {
        ...selected,
        fingerprint: summary.pluginFiles.running.fingerprint,
      })
    ).status,
  ).toBe(409);
  expect(
    (
      await copier.request(reviewPath, "POST", {
        ...selected,
        fingerprint: running.fingerprint,
      })
    ).status,
  ).toBe(201);
  const copied = unzipSync(
    new Uint8Array(
      await (await copier.request("stacks/kit/download")).arrayBuffer(),
    ),
  );
  expect(
    JSON.parse(strFromU8(copied[".mcp.json"])).mcpServers.tracker.command,
  ).toBe("carried");
  expect(await (await visitor.request("skills/tracker")).json()).toMatchObject({
    kind: "mcp",
    files: [{ path: "server.json" }],
  });
});

test("copies a public hook-only stack after approval", async () => {
  const owner = await person("Relay", "relay@kind.example");
  await owner.request("workspaces", "POST", { name: "Relay" });
  await owner.request("stacks", "POST", {
    name: "ledger-guard",
    description: "Hooks",
  });
  const { token } = await (
    await owner.request("stacks/ledger-guard/link", "PUT", { enabled: true })
  ).json();
  const [source] = await db.client
    .select()
    .from(stack)
    .where(eq(stack.link, token));
  await replacePluginFiles(db.client, source.id, [
    { path: "hooks/start", bytes: Buffer.from("run") },
  ]);
  const visitor = await person("Tally", "tally@kind.example");
  await visitor.request("workspaces", "POST", { name: "Tally" });
  const path = "imports/stack/" + token;
  const summary = await (
    await app.request("/api/public/stacks/" + token)
  ).json();
  const copy = (approval = {}) =>
    visitor.request(path, "POST", {
      name: "ledger-guard",
      names: [],
      ...approval,
    });
  expect((await copy()).status).toBe(403);
  expect(
    (
      await copy({
        allow_code: true,
        fingerprint: summary.pluginFiles.running.fingerprint,
      })
    ).status,
  ).toBe(201);
  const copied = await (await visitor.request("stacks/ledger-guard")).json();
  expect(copied.skills).toEqual([]);
  expect(copied.pluginFiles.paths).toContain("hooks/start");
});

test("classifies command, web address and subagent bundles on each stack surface", async () => {
  const owner = await person("Fern", "stack@classification.example");
  await owner.request("workspaces", "POST", { name: "Wood" });
  const call = await connector(owner.cookie);
  for (const [label, input, runs] of [
    ["command", mcp, true],
    [
      "address",
      {
        ...mcp,
        name: "remote",
        server: { description: "Connect", url: "https://e.test", secrets: [] },
      },
      true,
    ],
    ["agent", agent, false],
  ] as const) {
    await owner.request("skills/" + input.name + "/item", "POST", input);
    await call("save_stack", {
      name: label,
      description: "Tools",
      add_skills: [input.name],
    });
    const { token } = await (
      await owner.request("stacks/" + label + "/link", "PUT", { enabled: true })
    ).json();
    const detail = await (await owner.request("stacks/" + label)).json();
    const published = await (
      await app.request("/api/public/stacks/" + token)
    ).json();
    expect(Boolean(detail.pluginFiles.running.fingerprint)).toBe(runs);
    expect(detail.pluginFiles.running).toEqual(published.pluginFiles.running);
    const stack = await call("get_stack", { name: label });
    expect(stack).toContain(input.kind === "agent" ? "Subagent" : "MCP server");
    expect(stack.includes("Runs code:")).toBe(runs);
    const listed = (await call("list_stacks"))
      .split("\n")
      .find((line) => line.startsWith(label + " ·"));
    expect(listed).toBeDefined();
    expect(listed?.includes("Runs code:")).toBe(runs);
    if (runs) expect(listed).toContain(detail.pluginFiles.running.description);
  }
});
