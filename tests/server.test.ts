import { guides } from "../server/mcp/guide.js";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { inviteMessage } from "../server/email.js";
import { agentName } from "../server/mcp/routes.js";
import { gzipTar } from "./tar.js";
import { unzipSync, strFromU8 } from "fflate";
import { betterAuth } from "better-auth";
import { randomBytes } from "node:crypto";
import { env, envSchema } from "../server/env.js";
import { devAuthEnabled } from "../server/dev-sign-in.js";
import { and, eq } from "drizzle-orm";
import { vi, expect, test } from "vitest";
import { createApp } from "../server/app.js";
import { createAuth } from "../server/auth.js";
import { connect, migrate } from "../server/db/client.js";
import {
  user as userTable,
  stack as stackTable,
  invite as inviteTable,
  membership,
  oauthConsent,
  agentConnection,
  oauthClient,
  agentFeedback,
  oauthAccessToken,
  oauthRefreshToken,
  blob,
  skillUse,
  skillVersion,
  githubRepo,
  githubInstallation,
  skill,
} from "../server/db/schema.js";
import { saveSkill, readSkill } from "../server/skills.js";
import * as api from "../shared/skills.js";
import { app, auth, db, person, connection } from "./app.js";
test("checks database health and anonymous session access", async () => {
  expect(await (await app.request("/api/health")).json()).toEqual({
    ok: true,
    database: "pglite",
  });
  expect(await (await app.request("/api/session")).json()).toEqual({
    user: null,
    workspace: null,
    githubEnabled: false,
    emailLink: "log",
    legal: null,
    devSignIn: false,
    providers: [],
  });
  expect((await app.request("/api/skills")).status).toBe(401);
});
test.each(["TERMS_URL", "PRIVACY_URL"])("rejects %s alone", (key) => {
  expect(
    envSchema.safeParse({
      ...env,
      TERMS_URL: "",
      PRIVACY_URL: "",
      [key]: "https://example.org/legal",
    }).success,
  ).toBe(false);
});
test("returns configured legal links", async () => {
  const terms = "https://example.org/terms";
  const privacy = "https://example.org/privacy";
  const previous = { TERMS_URL: env.TERMS_URL, PRIVACY_URL: env.PRIVACY_URL };
  Object.assign(env, { TERMS_URL: terms, PRIVACY_URL: privacy });
  try {
    expect(await (await app.request("/api/session")).json()).toMatchObject({
      legal: { terms, privacy },
    });
  } finally {
    Object.assign(env, previous);
  }
});
test("creates a workspace and saves isolated, numbered skill versions", async () => {
  const callum = await person("Callum Fraser", "callum@brackenmoor.example");
  const hannah = await person("Hannah Lindqvist", "hannah@brackenmoor.example");
  const workspace = { name: "Brackenmoor" };
  const result = await callum.request("workspaces", "POST", workspace);
  expect(result.status).toBe(201);
  const mine = api.workspace.parse(await result.json());
  expect(await (await callum.request("session")).json()).toEqual({
    workspace: mine,
    githubEnabled: false,
    emailLink: "log",
    legal: null,
    devSignIn: false,
    providers: [],
    user: {
      id: callum.userId,
      name: "Callum Fraser",
      email: "callum@brackenmoor.example",
    },
  });
  expect((await callum.request("workspaces", "POST", workspace)).status).toBe(
    409,
  );
  const input = {
    name: "draft",
    description: "Prepare notes",
    instructions: "Write notes.",
    files: [
      { path: "a", content: "same" },
      { path: "b", content: "same" },
    ],
  };
  expect(
    (await callum.request("skills", "POST", { ...input, name: "Draft" }))
      .status,
  ).toBe(400);
  for (const [field, message] of [
    ["name", "Add a name."],
    ["description", "Add a description."],
  ])
    expect(
      await (
        await callum.request("skills", "POST", { ...input, [field]: "" })
      ).json(),
    ).toEqual({ message });
  const created = api.skillDetail.parse(
    await (await callum.request("skills", "POST", input)).json(),
  );
  expect(created).toMatchObject({
    instructions: input.instructions,
    version: 1,
    semver: "0.1.0",
    message: "Create skill",
    authorName: "Callum Fraser",
  });
  expect(await db.client.select().from(blob)).toHaveLength(2);
  expect((await callum.request("skills", "POST", input)).status).toBe(409);
  expect(await (await callum.request("skills/draft")).json()).toEqual({
    ...created,
    usage: { total: 0, lastUsed: null, byAgent: [], byPerson: [] },
  });
  const update = {
    description: "New description",
    instructions: "New instructions",
    message: " ",
  };
  for (let i = 0; i < 2; i++) {
    const saved = api.skillDetail.parse(
      await (await callum.request("skills/draft", "PUT", update)).json(),
    );
    expect(saved).toMatchObject({
      description: update.description,
      version: 2,
      semver: "0.1.1",
      message: "Update SKILL.md",
    });
    expect(saved.files).toEqual(
      expect.arrayContaining(
        input.files.map((f) => ({ ...f, executable: false })),
      ),
    );
  }
  expect(await db.client.select().from(skillVersion)).toHaveLength(2);
  expect(await (await callum.request("skills?created=me")).json()).toEqual([
    expect.objectContaining({
      name: "draft",
      version: 2,
      createdByMe: true,
      stacks: [],
    }),
  ]);
  const other = api.workspace.parse(
    await (
      await hannah.request("workspaces", "POST", { name: "Second workspace" })
    ).json(),
  );
  expect((await hannah.request("skills/draft")).status).toBe(404);
  expect(await (await hannah.request("skills")).json()).toEqual([]);
  await expect(
    readSkill(
      db.client,
      { userId: callum.userId, workspaceId: other.id },
      "draft",
    ),
  ).rejects.toMatchObject({ status: 403 });
  const access = { userId: callum.userId, workspaceId: mine.id };
  for (const files of [
    [],
    [
      {
        path: "SKILL.md",
        content: "---\nname: other\ndescription: Example\n---\n",
      },
    ],
    [...created.files, { path: "../escape", content: "" }],
    [...created.files, { path: "large", content: "é".repeat(600000) }],
  ]) {
    await expect(
      saveSkill(db.client, access, "draft", {
        kind: "files",
        files,
        message: "Edit",
      }),
    ).rejects.toMatchObject({ status: 400 });
  }
});

test.each(["move", "restore"])(
  "preserves the script mode on %s",
  async (action) => {
    const owner = await person("Reed Vale", action + "@vale.example");
    await owner.request("workspaces", "POST", { name: "Vale" });
    await owner.request("skills", "POST", {
      name: "draft",
      description: "Guide",
      instructions: "Guide",
      files: [{ path: "run.sh", content: "run", executable: true }],
    });
    const detail = async () =>
      (await (await owner.request("skills/draft")).json()).files;
    const doc = (await detail()).find(
      (f: { path: string }) => f.path === "SKILL.md",
    );
    await owner.request("skills/draft/files", "PUT", {
      files:
        action === "move"
          ? [doc, { path: "scripts/run.sh", content: "run" }]
          : [doc],
      message: "Move script",
    });
    if (action === "restore") {
      if (db.kind !== "pglite") throw Error("Expected PGlite");
      await db.client.$client.query(
        "update skill_version_file set mode_known=false where path='run.sh' and version_id in (select v.id from skill_version v join skill s on s.id=v.skill_id join membership m on m.workspace_id=s.workspace_id where m.user_id=$1)",
        [owner.userId],
      );
      await owner.request("skills/draft/restore", "POST", { version: 1 });
    }
    const script = (await detail()).find((f: { path: string }) =>
      f.path.endsWith("run.sh"),
    );
    expect(script.path).toBe(action === "move" ? "scripts/run.sh" : "run.sh");
    expect(script.executable).toBe(action === "move" ? true : undefined);
  },
);
test("enables development sign-in only on loopback outside production", () => {
  const local = {
    APP_URL: "http://localhost:5173",
    NIMBASE_AUTH_DISABLED: "true",
  };
  for (const host of ["localhost", "127.0.0.1", "[::1]"])
    for (const flag of ["true", "1"])
      expect(
        devAuthEnabled({
          ...local,
          APP_URL: "http://" + host,
          NIMBASE_AUTH_DISABLED: flag,
        }),
      ).toBe(true);
  for (const override of [
    { NODE_ENV: "production" },
    { APP_URL: "https://localhost.example" },
    { NIMBASE_AUTH_DISABLED: "TRUE" },
    { NIMBASE_AUTH_DISABLED: "" },
  ])
    expect(devAuthEnabled({ ...local, ...override })).toBe(false);
});
test("guards request origin and reuses the sample identity with a session cookie", async () => {
  const local = connect("", "memory://");
  try {
    await migrate(local);
    const origin = "http://localhost:5173";
    const app = createApp(
      local,
      createAuth(local, {
        ...env,
        APP_URL: origin,
        NODE_ENV: "test",
        NIMBASE_AUTH_DISABLED: "true",
        NIMBASE_AUTH_DISABLED_AS: "",
      }),
    );
    const sign = (headers: Record<string, string>) =>
      app.request(origin + "/api/auth/dev/sign-in", {
        method: "POST",
        headers,
      });
    for (const headers of [
      { host: "localhost:5173", origin: "http://localhost:4000" },
      { host: "outside.example", origin: "" },
      { host: "outside.example" },
    ])
      expect((await sign(headers as Record<string, string>)).status).toBe(403);
    const first = await sign({ origin });
    expect(first.status).toBe(200);
    const identity = await first.json();
    expect(identity.email).toBe("callum@brackenmoor.example");
    expect(await (await sign({ host: "localhost:5173" })).json()).toEqual(
      identity,
    );
    const session = await app.request("/api/session", {
      headers: { cookie: first.headers.get("set-cookie")!.split(";")[0] },
    });
    expect(await session.json()).toMatchObject({
      devSignIn: true,
      user: { ...identity, name: "Callum Fraser" },
    });
  } finally {
    if (local.kind === "pglite") await local.client.$client.close();
  }
});

test("registers, authorizes and refreshes a workspace-scoped connector", async () => {
  const challenge = await app.request("/mcp", { method: "POST" });
  expect(challenge.status).toBe(401);
  expect(challenge.headers.get("www-authenticate")).toContain(
    "/.well-known/oauth-protected-resource/mcp",
  );
  expect((await challenge.json())._meta["mcp/www_authenticate"]).toEqual([
    challenge.headers.get("www-authenticate"),
  ]);
  expect(challenge.headers.get("www-authenticate")).not.toContain("error=");
  expect(
    (
      await app.request("/mcp", {
        method: "POST",
        headers: { authorization: "Bearer stale" },
      })
    ).headers.get("www-authenticate"),
  ).toContain('error="invalid_token"');
  for (const path of [
    "oauth-protected-resource",
    "oauth-authorization-server",
    "openid-configuration",
    "openid-configuration/api/auth",
  ])
    expect((await app.request("/.well-known/" + path)).status).toBe(200);
  const owner = await person("Callum Fraser", "connector@brackenmoor.example");
  const other = await person("Hannah Lindqvist", "other@brackenmoor.example");
  const send: typeof fetch = async (input, init) =>
    app.fetch(new Request(input, init));
  const { token } = await connection(send, owner.cookie);
  async function rpc(method: string, params: unknown, bearer = token) {
    const r = await app.request("/mcp", {
      method: "POST",
      headers: {
        authorization: "Bearer " + bearer,
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    expect(r.status).toBe(200);
    return (await r.json()).result;
  }
  const call = (name: string, args = {}) =>
    rpc("tools/call", { name, arguments: args });
  expect(
    (await rpc("tools/list", {})).tools
      .map((t: { name: string }) => t.name)
      .sort(),
  ).toEqual([
    "delete",
    "find_skills",
    "get_guide",
    "get_skill",
    "get_stack",
    "get_usage",
    "get_workspace",
    "import_from_github",
    "list_stacks",
    "report_issue",
    "restore_skill",
    "save_skill",
    "save_stack",
    "set_public_link",
    "set_stack_on",
    "share",
    "skill_history",
    "update_from_source",
    "upload_link",
    "use_skill",
  ]);
  for (const tool of (await rpc("tools/list", {})).tools)
    expect(tool).toMatchObject({
      title: expect.any(String),
      annotations: {
        readOnlyHint: expect.any(Boolean),
        destructiveHint: expect.any(Boolean),
        openWorldHint: expect.any(Boolean),
      },
    });
  expect((await call("get_guide")).isError).toBe(true);
  await owner.request("workspaces", "POST", { name: "Brackenmoor" });
  await other.request("workspaces", "POST", { name: "Brackenmoor" });
  await other.request("skills", "POST", {
    name: "private",
    description: "Private",
    instructions: "Private",
  });
  expect((await call("use_skill", { name: "private" })).isError).toBe(true);
  for (const [topic, text] of Object.entries(guides))
    expect((await call("get_guide", { topic })).content[0].text).toBe(text);
  expect((await call("get_guide", { topic: "unknown" })).isError).toBe(true);
  expect((await call("get_guide")).content[0].text).toBe(guides.nimbase);
  expect((await call("get_guide")).content[0].text).toContain("# Nimbase");
  expect((await call("find_skills")).content[0].text).toBe(
    "No skills found.\n\nThis person has no skills of their own here yet. If you can run shell commands, offer once to bring in the skills on their laptop. Follow get_guide topic onboarding.",
  );
  const input = {
    name: "draft",
    description: "Prepare notes",
    instructions: "Write notes.",
    message: "Create draft",
    files: [
      { path: "a", content: "A" },
      { path: "b", content: "B", executable: true },
    ],
  };
  expect((await call("save_skill", input)).content[0].text).toContain("v0.1.0");
  expect(
    (await call("save_skill", { ...input, files: [], delete_files: ["a"] }))
      .content[0].text,
  ).toContain("v0.1.1");
  expect((await call("save_skill", { ...input, message: "" })).isError).toBe(
    true,
  );
  expect(
    (await call("find_skills", { query: "NOTES Draf" })).content[0].text,
  ).toContain("v0.1.1");
  expect((await call("use_skill", { name: "draft" })).content[0].text).toBe(
    "Nimbase skill: draft · v0.1.1\n\nWrite notes.\n\nOther files, read with use_skill and file:\n- b",
  );
  for (const version of [1, "0.1.0", "v0.1.0"]) {
    expect(
      (await call("get_skill", { name: "draft", version })).content[0].text,
    ).toContain("v0.1.0 of v0.1.1");
    expect(
      await (await owner.request("skills/draft/versions/" + version)).json(),
    ).toMatchObject({ number: 1, semver: "0.1.0" });
  }
  const mode = async () =>
    (await (await owner.request("skills/draft")).json()).files.find(
      (f: { path: string }) => f.path === "b",
    ).executable;
  expect(await mode()).toBe(true);
  if (db.kind !== "pglite") throw Error("Expected PGlite");
  const client = db.client.$client;
  const query = client.query.bind(client);
  let hang = false;
  const writes = vi
    .spyOn(client, "query")
    .mockImplementation(async (...args) => {
      if (args[0].startsWith('insert into "skill_use"')) {
        if (hang) return new Promise(() => {});
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      return query(...args);
    });
  try {
    expect(
      (await call("use_skill", { name: "draft", file: "b" })).content[0].text,
    ).toBe("B");
    const recorded = await db.client
      .select()
      .from(skillUse)
      .where(eq(skillUse.userId, owner.userId));
    expect(recorded).toHaveLength(2);
    expect(recorded[0]).toMatchObject({
      userId: owner.userId,
      agent: "Claude Code",
      createdAt: expect.any(Date),
    });
    hang = true;
    expect(
      (await call("use_skill", { name: "draft", file: "b" })).content[0].text,
    ).toBe("B");
  } finally {
    writes.mockRestore();
  }
  expect((await call("use_skill", { name: "draft", file: "a" })).isError).toBe(
    true,
  );
  expect((await (await owner.request("skills/draft")).json()).usage.total).toBe(
    2,
  );
  await db.client.$client.exec(
    "alter table skill_use add constraint refuse_event check (false) not valid",
  );
  try {
    expect(
      (await call("use_skill", { name: "draft" })).isError,
    ).toBeUndefined();
  } finally {
    await db.client.$client.exec(
      "alter table skill_use drop constraint refuse_event",
    );
  }
  expect((await (await owner.request("skills/draft")).json()).usage.total).toBe(
    2,
  );
  const historyLines = (
    await call("skill_history", { name: "draft" })
  ).content[0].text.split("\n");
  expect(historyLines).toHaveLength(2);
  expect(historyLines[0]).toMatch(/^v0.1.1 .*Callum Fraser.*Claude Code/);
  expect((await call("skill_history", { name: "missing" })).isError).toBe(true);
  await client.query(
    "update skill_version_file set mode_known=false, executable=false where path='b' and version_id in (select v.id from skill_version v join skill s on s.id=v.skill_id where s.name='draft' and v.number=1)",
  );
  expect(
    (await call("restore_skill", { name: "draft", version: 1 })).content[0]
      .text,
  ).toMatch(/v0.1.2 .*\/skills\/draft$/);
  expect(await mode()).toBe(true);
  expect(
    (
      await call("save_skill", {
        ...input,
        files: [{ path: "b", content: "Updated" }],
      })
    ).isError,
  ).toBeUndefined();
  expect(await mode()).toBe(true);
  expect(
    (await call("restore_skill", { name: "draft", version: 99 })).isError,
  ).toBe(true);
  expect(
    (
      await call("share", {
        kind: "skill",
        name: "draft",
        with: "workspace",
        level: "use",
      })
    ).content[0].text,
  ).toContain("workspace can now use draft");
  for (const target of ["Absent", "absent@fenmere.example"])
    expect(
      (
        await call("share", {
          kind: "skill",
          name: "draft",
          with: target,
          level: "edit",
        })
      ).isError,
    ).toBe(true);
  expect(
    (await call("report_issue", { what_happened: "Missing example" }))
      .content[0].text,
  ).toContain("Thanks");
  expect((await call("report_issue", { what_happened: "" })).isError).toBe(
    true,
  );
  expect(await (await owner.request("skills")).json()).toMatchObject([
    { authorAgent: "Claude Code", authorName: "Callum Fraser" },
  ]);
  expect(await (await owner.request("agents")).json()).toMatchObject([
    { name: "Claude Code" },
  ]);
  expect(await db.client.select().from(agentFeedback)).toMatchObject([
    {
      userId: owner.userId,
      agentName: "Claude Code",
      whatHappened: "Missing example",
    },
  ]);
  expect(await (await other.request("agents")).json()).toEqual([]);
  const initialize = (bearer = token) =>
    rpc(
      "initialize",
      {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "Cursor", version: "1" },
      },
      bearer,
    );
  expect((await initialize()).instructions).toContain(
    "Skills in this workspace:\n- draft: Prepare notes",
  );
  await owner.request("skills/draft/state", "PUT", {
    state: "deprecated",
    reason: "Old",
  });
  expect((await initialize()).instructions).toContain(
    "draft: Prepare notes · Deprecated · Old",
  );
  const behind = "Skill files on this laptop are behind Nimbase.";
  expect((await owner.request("sync", "PUT")).status).toBe(204);
  expect((await initialize()).instructions).not.toContain(behind);
  for (let i = 0; i < 12; i++)
    await owner.request("skills", "POST", {
      name: "notes-" + i,
      description: "a".repeat(150),
      instructions: "",
    });
  const { instructions } = await initialize();
  expect(instructions).toContain(behind);
  expect(instructions).toContain("turn on automatic updates");
  expect(instructions.length).toBeLessThanOrEqual(4096);
  expect(instructions.slice(0, 512)).toContain("find_skills");
  expect(instructions.slice(0, 512)).toContain(
    "get_guide with topic onboarding",
  );
  expect(instructions).toMatch(
    /And \d+ more\. Call find_skills to see them\.$/,
  );
  expect(instructions).not.toContain("a".repeat(121));
  expect(await rpc("tools/list", {})).not.toHaveProperty("instructions");
  const command = (await call("upload_link")).content[0].text;
  const url = command.match(/'(https?:[^']+)'/)[1];
  const post = (entries: Parameters<typeof gzipTar>[0], target = url) => {
    return app.request(target, {
      method: "POST",
      headers: { "x-message": "Add the notes" },
      body: gzipTar(entries),
    });
  };
  const doc = "---\nname: folder\ndescription: Folder notes\n---\nRead notes.";
  const entries: Parameters<typeof gzipTar>[0] = [
    ["./SKILL.md", doc],
    ["./._SKILL.md", "metadata"],
    [".git/HEAD", "ref: refs/heads/main"],
    ["pax", "21 path=./notes/info\n", "x"],
    ["short", "Notes", "0", 0o4755],
    ["assets/logo.png", "\0".repeat(1024 * 1024 + 1)],
  ];
  const large = "x".repeat(1024 * 1024);
  expect(
    (
      await post([
        ...entries,
        ...Array.from({ length: 25 }, (_, i): [string, string] => [
          String(i),
          large,
        ]),
      ])
    ).status,
  ).toBe(413);
  expect((await post([["file", large.repeat(16)]])).status).toBe(413);
  const uploaded = await post(entries);
  expect(uploaded.status).toBe(200);
  expect(await uploaded.text()).toBe(
    "Saved folder v0.1.0 at " + new URL(url).origin + "/skills/folder",
  );
  expect(await (await post(entries)).text()).toContain(
    "folder is already up to date (v0.1.0).",
  );
  await owner.request("skills/folder/state", "PUT", { state: "archived" });
  const refused = await post(entries);
  expect(refused.status).toBe(409);
  expect(await refused.text()).toContain(
    "folder is archived. Restore it first.",
  );
  await owner.request("skills/folder/state", "PUT", { state: "active" });
  const detail = await (await owner.request("skills/folder")).json();
  expect(detail).toMatchObject({
    version: 1,
    message: "Add the notes",
    authorAgent: "Claude Code",
    files: [
      { path: "SKILL.md", content: doc },
      { path: "notes/info", content: "Notes", executable: true },
    ],
  });
  expect(
    (
      await owner.request("skills/folder/files", "PUT", {
        files: detail.files,
        message: "Save text",
        base: 1,
      })
    ).status,
  ).toBe(200);
  expect(
    (await (await owner.request("skills/folder")).json()).attachments,
  ).toEqual(detail.attachments);
  expect(
    (
      await app.request("/api/blobs/" + detail.attachments[0].hash, {
        method: "PUT",
        headers: { cookie: owner.cookie },
        body: new Uint8Array([255]),
      })
    ).status,
  ).toBe(400);
  for (const [archive, message] of [
    [[], "SKILL.md"],
    [[["SKILL.md", "x".repeat(1024 * 1024 + 1)]], "SKILL.md"],
    [Array.from({ length: 501 }, (_, i) => [String(i), ""]), "500 files"],
    [[["SKILL.md", "---\n" + "é".repeat(4097) + "\n---\n"]], "8 KB"],
    [[["SKILL.md", ""]], "SKILL.md"],
  ] as [typeof entries, string][]) {
    const response = await post(archive);
    expect(response.status).toBe(400);
    expect(response.headers.get("content-type")).toContain("text/plain");
    expect(await response.text()).toContain(message);
  }
  expect(
    (await post(entries, url.slice(0, -1) + (url.endsWith("a") ? "b" : "a")))
      .status,
  ).toBe(404);
  const preserved = "license: 'Sample'\nmetadata: { edition: 2 }";
  const imported = await post([
    [
      "SKILL.md",
      "---\nname: Field Guide\n" +
        preserved +
        "\ndescription: " +
        "word ".repeat(240).trim() +
        "\n---\nBody",
    ],
  ]);
  expect(await imported.text()).toContain("Renamed from Field Guide");
  const route = "skills/field-guide";
  const detailAfterEdit = async () => (await owner.request(route)).json();
  expect((await detailAfterEdit()).description.length).toBeLessThanOrEqual(
    1024,
  );
  expect(
    (
      await owner.request(route, "PUT", {
        description: "Web edit",
        instructions: "Updated",
      })
    ).status,
  ).toBe(200);
  expect((await detailAfterEdit()).files[0].content).toContain(
    preserved + "\ndescription: Web edit",
  );
  expect(
    (
      await call("save_skill", {
        name: "field-guide",
        description: "Agent edit",
        instructions: "Changed",
        message: "Edit",
      })
    ).isError,
  ).toBeFalsy();
  expect((await detailAfterEdit()).files[0].content).toContain(
    preserved + "\ndescription: Agent edit",
  );
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now + 600000);
  try {
    expect((await post(entries)).status).toBe(404);
  } finally {
    clock.mockRestore();
  }
  const { workspace: ws } = await (await owner.request("session")).json();
  await db.client.insert(githubInstallation).values({
    id: "77",
    workspaceId: ws.id,
    account: "brackenmoor",
    connectedBy: owner.userId,
  });
  const [repo] = await db.client
    .insert(githubRepo)
    .values({
      workspaceId: ws.id,
      installationId: "77",
      repoId: "88",
      fullName: "brackenmoor/skills",
      defaultBranch: "main",
      connectedBy: owner.userId,
    })
    .returning();
  await db.client
    .update(skill)
    .set({ repoId: repo.id, folder: "folder" })
    .where(and(eq(skill.workspaceId, ws.id), eq(skill.name, "folder")));
  const refusal =
    "This skill lives in GitHub. Change it in brackenmoor/skills. An admin can enable two-way sync for this repo.";
  const blocked = await post(entries);
  expect(blocked.status).toBe(409);
  expect(await blocked.text()).toBe(refusal);
  for (const result of [
    await call("save_skill", { ...input, name: "folder" }),
    await call("restore_skill", { name: "folder", version: 1 }),
  ]) {
    expect(result.isError).toBe(true);
    expect(result._meta.status).toBe(409);
    expect(result.content[0].text).toContain(refusal);
  }
  await db.client
    .update(membership)
    .set({ lastSyncedAt: new Date(0) })
    .where(eq(membership.userId, other.userId));
  const second = await connection(send, other.cookie, "ChatGPT");
  const chatInstructions = (await initialize(second.token)).instructions;
  expect(chatInstructions).toContain("- private:");
  expect(chatInstructions).not.toContain(behind);
  await rpc("tools/list", {}, second.token);
  expect((await owner.request("agents/Claude%20Code", "DELETE")).status).toBe(
    204,
  );
  await rpc("tools/list", {}, second.token);
  expect((await second.revoke()).status).toBe(200);
  expect(await (await owner.request("agents")).json()).toEqual([]);
  for (const table of [oauthAccessToken, oauthRefreshToken, oauthConsent])
    expect(
      (await db.client.select({ userId: table.userId }).from(table)).map(
        (row) => row.userId,
      ),
    ).not.toContain(owner.userId);

  expect(
    (
      await app.request("/mcp", {
        method: "POST",
        headers: { authorization: "Bearer " + token },
      })
    ).status,
  ).toBe(401);
});

test("lists each agent once by most recent use", async () => {
  const owner = await person("Callum Fraser", "sidebar@brackenmoor.example");
  const names = ["Claude Code", "ChatGPT", "Claude Code"];
  for (const [index, name] of names.entries()) {
    const clientId = "sidebar-" + index;
    await db.client
      .insert(oauthClient)
      .values({ id: clientId, clientId, redirectUris: [] });
    await db.client.insert(agentConnection).values({
      userId: owner.userId,
      clientId,
      name,
      lastUsedAt: new Date(Date.UTC(2026, 0, index + 1)),
    });
  }
  expect(await (await owner.request("agents")).json()).toEqual([
    { name: "Claude Code", lastUsedAt: "2026-01-03T00:00:00.000Z" },
    { name: "ChatGPT", lastUsedAt: "2026-01-02T00:00:00.000Z" },
  ]);
});

test("lists workspace members and restricts renaming to admins", async () => {
  const admin = await person("Callum Fraser", "admin@brackenmoor.example");
  const member = await person("Hannah Lindqvist", "member@brackenmoor.example");
  const ws = api.workspace.parse(
    await (
      await admin.request("workspaces", "POST", { name: "Brackenmoor" })
    ).json(),
  );
  await db.client
    .insert(membership)
    .values({ workspaceId: ws.id, userId: member.userId, role: "member" });
  expect(await (await member.request("people")).json()).toEqual([
    {
      name: "Callum Fraser",
      email: "admin@brackenmoor.example",
      id: admin.userId,
      teams: [],
      role: "admin",
    },
    {
      name: "Hannah Lindqvist",
      email: "member@brackenmoor.example",
      id: member.userId,
      teams: [],
      role: "member",
    },
  ]);
  expect(
    (await member.request("workspace", "PATCH", { name: "Brackenmoor East" }))
      .status,
  ).toBe(403);
  expect(
    await (
      await admin.request("workspace", "PATCH", { name: "Brackenmoor East" })
    ).json(),
  ).toEqual({ ...ws, name: "Brackenmoor East" });
  expect(await (await member.request("session")).json()).toMatchObject({
    workspace: { name: "Brackenmoor East" },
  });
});

test("links GitHub and Google sign-ins with the same verified email", async () => {
  const profile = {
    name: "Callum Fraser",
    email: "linked@brackenmoor.example",
    emailVerified: true,
  };
  const provider = {
    clientId: "test",
    verifyIdToken: async (token: string) => token === "verified",
  };
  const linked = betterAuth({
    ...auth.options,
    socialProviders: { github: provider, google: provider },
  });
  for (const provider of (await linked.$context).socialProviders)
    provider.getUserInfo = async () => ({
      user: profile,
      data: { id: 123, sub: "subject" },
    });
  async function signIn(id: "github" | "google") {
    const response = await linked.api.signInSocial({
      body: { provider: id, idToken: { token: "verified" } },
      asResponse: true,
    });
    expect(response.status).toBe(200);
    return (await response.json()).user.id;
  }
  const first = await signIn("github");
  expect(first).toBeTruthy();
  profile.emailVerified = false;
  const unverified = await linked.api.signInSocial({
    body: { provider: "google", idToken: { token: "verified" } },
    asResponse: true,
  });
  expect(unverified.status).toBe(401);
  profile.emailVerified = true;
  expect(await signIn("google")).toBe(first);
});

test("workspace sharing follows live grants, roles, teams and invite membership across HTTP and MCP", async () => {
  const admin = await person(
    "Callum Fraser",
    "callum.sharing@brackenmoor.example",
  );
  const creator = await person(
    "Hannah Lindqvist",
    "hannah.sharing@brackenmoor.example",
  );
  const reader = await person(
    "Ravi Subramanian",
    "ravi.sharing@brackenmoor.example",
  );
  const outsider = await person("Ellis Reed", "ellis@fenmere.example");
  const ws = await (
    await admin.request("workspaces", "POST", { name: "Brackenmoor" })
  ).json();
  await outsider.request("workspaces", "POST", { name: "Fenmere" });
  const email = "guest@brackenmoor.example";
  const invite = async (owner = admin) =>
    api.inviteResult.parse(
      await (
        await owner.request("invites", "POST", { emails: [email] })
      ).json(),
    ).invites[0].token;
  expect(await (await admin.request("invites")).json()).toEqual({
    email: false,
    invites: [],
  });
  for (const emails of [["bad"], Array(21).fill(email)])
    expect((await admin.request("invites", "POST", { emails })).status).toBe(
      400,
    );
  expect(
    (
      await admin.request("invites", "POST", {
        emails: [email, "callum.sharing@brackenmoor.example"],
      })
    ).status,
  ).toBe(409);
  expect((await (await admin.request("invites")).json()).invites).toEqual([]);
  expect(
    (await (await admin.request("invites", "POST", { emails: [email] })).json())
      .unsent,
  ).toEqual([email]);
  const old = await invite(),
    token = await invite();
  expect(Buffer.from(token, "base64url")).toHaveLength(32);
  expect((await app.request("/api/invites/" + old)).status).toBe(404);
  expect(await (await app.request("/api/invites/" + token)).json()).toEqual({
    workspace: "Brackenmoor",
  });
  const accept = "invites/" + token + "/accept";
  expect((await app.request("/api/" + accept, { method: "POST" })).status).toBe(
    401,
  );
  expect((await creator.request("invites/unknown/accept", "POST")).status).toBe(
    404,
  );
  await creator.request("workspaces", "POST", { name: "Empty" });
  for (const p of [creator, reader, creator])
    expect(
      await (
        await p.request("invites/" + (await invite()) + "/accept", "POST")
      ).json(),
    ).toEqual({
      ...ws,
      role: "member",
    });
  const memberLink = "invites/" + (await invite()) + "/accept";
  expect(await (await admin.request(memberLink, "POST")).json()).toEqual(ws);
  expect((await reader.request(memberLink, "POST")).status).toBe(404);
  const blockedLink = "invites/" + (await invite()) + "/accept";
  const draft = { name: "guide", description: "Draft", instructions: "Ready" };
  await outsider.request("skills", "POST", draft);
  expect((await outsider.request(blockedLink, "POST")).status).toBe(409);
  expect(await (await outsider.request(blockedLink, "POST")).json()).toEqual({
    message: "You already belong to Fenmere.",
  });
  const otherToken = await invite(outsider);
  expect(
    (await admin.request("invites/" + otherToken + "/accept", "POST")).status,
  ).toBe(409);
  const [pending] = (await (await admin.request("invites")).json()).invites;
  for (const [path, method] of [
    ["invites", "GET"],
    ["invites", "POST"],
    ["invites/" + pending.id + "/send", "POST"],
    ["invites/" + pending.id, "DELETE"],
  ])
    expect((await reader.request(path, method)).status).toBe(403);
  for (const [path, method] of [
    ["invites/" + pending.id + "/send", "POST"],
    ["invites/" + pending.id, "DELETE"],
  ])
    expect((await outsider.request(path, method)).status).toBe(404);
  await db.client
    .update(inviteTable)
    .set({ expiresAt: new Date(0) })
    .where(eq(inviteTable.id, pending.id));
  expect((await app.request("/api/invites/" + pending.token)).status).toBe(404);
  expect((await reader.request(blockedLink, "POST")).status).toBe(404);
  const renewed = await (
    await admin.request("invites/" + pending.id + "/send", "POST")
  ).json();
  expect(renewed.invites[0].token).toBe(pending.token);
  expect(Date.parse(renewed.invites[0].expiresAt)).toBeGreaterThan(Date.now());
  expect((await admin.request("invites/" + pending.id, "DELETE")).status).toBe(
    204,
  );
  expect((await app.request("/api/invites/" + pending.token)).status).toBe(404);
  const team = (
    await (await admin.request("teams", "POST", { name: "Platform" })).json()
  ).id;
  const otherTeam = (
    await (await outsider.request("teams", "POST", { name: "Platform" })).json()
  ).id;
  expect(
    (await admin.request("teams", "POST", { name: "Platform" })).status,
  ).toBe(409);
  for (const [path, method] of [
    ["teams", "POST"],
    ["teams/" + team, "PATCH"],
    ["teams/" + team, "DELETE"],
  ])
    expect((await reader.request(path, method, { name: "Else" })).status).toBe(
      403,
    );
  expect(
    (
      await admin.request("teams/" + team, "PATCH", {
        memberIds: [outsider.userId],
      })
    ).status,
  ).toBe(400);
  await admin.request("teams/" + team, "PATCH", {
    name: "Support",
    memberIds: [reader.userId],
  });
  expect(await (await reader.request("teams")).json()).toEqual([
    {
      name: "Support",
      id: team,
      members: [{ id: reader.userId, name: "Ravi Subramanian" }],
    },
  ]);
  expect(await (await reader.request("people")).json()).toContainEqual(
    expect.objectContaining({ id: reader.userId, teams: ["Support"] }),
  );
  const path = "skills/guide",
    accessPath = path + "/access";
  await creator.request("skills", "POST", draft);
  expect(await (await admin.request(path)).json()).toMatchObject({
    createdByMe: false,
    access: "edit",
    sharedWith: { link: false, workspace: false, teams: 0, people: 0 },
  });
  const conn = await connection(
    async (input, init) => app.fetch(new Request(input, init)),
    reader.cookie,
  );
  const rpc = (method: string, params: unknown) =>
    app.request("/mcp", {
      method: "POST",
      headers: {
        authorization: "Bearer " + conn.token,
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
  const tool = async (name: string, args: unknown) =>
    (await (await rpc("tools/call", { name, arguments: args })).json()).result;
  const use = () => tool("use_skill", { name: "guide" });
  const save = () => tool("save_skill", { ...draft, message: "Save" });
  const initialize = async () =>
    (
      await (
        await rpc("initialize", {
          protocolVersion: "2025-03-26",
          capabilities: {},
          clientInfo: { name: "Agent", version: "1" },
        })
      ).json()
    ).result.instructions;
  expect(await initialize()).not.toContain("- guide:");
  expect((await tool("find_skills", {})).content[0].text).toBe(
    "No skills found.\n\nThis person has no skills of their own here yet. If you can run shell commands, offer once to bring in the skills on their laptop. Follow get_guide topic onboarding.",
  );
  for (const [suffix, method] of [
    ["", "GET"],
    ["", "PUT"],
    ["", "DELETE"],
    ["/access", "GET"],
    ["/access", "PUT"],
  ]) {
    const res = await reader.request(
      path + suffix,
      method,
      method === "PUT" ? { ...draft, grants: [] } : undefined,
    );
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual(
      await (
        await reader.request(
          "skills/missing" + suffix,
          method,
          method === "PUT" ? { ...draft, grants: [] } : undefined,
        )
      ).json(),
    );
  }
  expect(await use()).toEqual(await tool("use_skill", { name: "missing" }));
  expect((await save()).content[0].text).toContain("Skill not found.");
  const set = (grants: unknown[]) =>
    creator.request(accessPath, "PUT", { grants });
  const direct = { kind: "user", id: reader.userId },
    group = { kind: "team", id: team },
    all = { kind: "workspace" };
  const stackPath = "stacks/ordered";
  const create = { name: "ordered", description: "Ordered skills" };
  expect((await creator.request("stacks", "POST", create)).status).toBe(201);
  expect((await creator.request("stacks", "POST", create)).status).toBe(409);
  expect((await reader.request(stackPath)).status).toBe(404);
  expect((await outsider.request(stackPath)).status).toBe(404);
  await creator.request("skills", "POST", {
    ...draft,
    name: "extra",
    files: [{ path: "notes/example", content: "Example" }],
  });
  await admin.request("skills", "POST", { ...draft, name: "restricted" });
  const updateStack = (skills: string[]) =>
    creator.request(stackPath, "PUT", { skills });
  expect((await updateStack(["restricted"])).status).toBe(404);
  expect(await (await updateStack(["guide", "extra"])).json()).toMatchObject({
    level: "edit",
    canDelete: true,
    skills: [{ name: "guide" }, { name: "extra" }],
  });
  expect(await (await creator.request("skills")).json()).toContainEqual(
    expect.objectContaining({
      name: "guide",
      createdByMe: true,
      stacks: ["ordered"],
    }),
  );
  const stackGrants = (grants: unknown[]) =>
    creator.request(stackPath + "/access", "PUT", { grants });
  const restricted = "skills/restricted";
  await admin.request(restricted + "/access", "PUT", {
    grants: [{ kind: "user", id: creator.userId, level: "edit" }],
  });
  await updateStack(["restricted"]);
  expect(await (await creator.request("skills")).json()).toContainEqual(
    expect.objectContaining({
      name: "restricted",
      createdByMe: false,
      sharedWithMe: true,
      stacks: ["ordered"],
    }),
  );
  await stackGrants([{ ...direct, level: "edit" }]);
  const stackList = async (member: typeof reader) =>
    (await member.request("stacks")).json();
  expect(await stackList(reader)).toMatchObject([
    { on: false, isNew: true, sharedBy: "Hannah Lindqvist" },
  ]);
  expect(await stackList(creator)).toMatchObject([{ on: true, isNew: false }]);
  expect(await (await reader.request(stackPath)).json()).toMatchObject({
    on: false,
    isNew: false,
    sharedBy: "Hannah Lindqvist",
  });
  expect(await stackList(reader)).toMatchObject([{ isNew: false }]);
  expect((await reader.request(restricted)).status).toBe(200);
  await admin.request(restricted + "/access", "PUT", { grants: [] });
  const refused = await creator.request(stackPath + "/link", "PUT", {
    enabled: true,
  });
  expect(refused.status).toBe(404);
  expect(await refused.json()).toEqual({
    message: "Skill not found.",
  });
  for (const member of [reader, creator]) {
    expect((await member.request(restricted)).status).toBe(404);
    expect((await member.request(restricted, "PUT", draft)).status).toBe(404);
    expect(await (await member.request(stackPath)).json()).toMatchObject({
      skills: [],
    });
  }
  expect((await admin.request(restricted)).status).toBe(200);
  await updateStack(["guide", "extra"]);
  await stackGrants([{ ...group, level: "use" }]);
  expect(
    (await reader.request(stackPath + "/link", "PUT", { enabled: true }))
      .status,
  ).toBe(403);
  expect(await (await reader.request("stacks")).json()).toMatchObject([
    { level: "use", skillCount: 2 },
  ]);
  const agentGet = (path: string) =>
    app.request("/api/" + path, {
      headers: { authorization: "Bearer " + conn.token },
    });
  const switchStack = (on: boolean) =>
    reader.request(stackPath + "/state", "PUT", { on });
  const search = async (query: string) =>
    (await tool("find_skills", { query })).content[0].text as string;
  expect(await initialize()).toContain(
    "Stacks that are off for you: ordered. Their skills are not listed. Tell the person if one may fit.",
  );
  expect(await search("extra absent")).toContain("Not listed: 1 skill");
  expect(await initialize()).not.toContain("- guide:");
  expect((await use()).content[0].text).toBe(
    "guide is in the ordered stack, which is off for this person. Tell them. Turn it on with set_stack_on only if they agree, or tell them you did.",
  );
  expect((await tool("find_skills", {})).content[0].text).toBe(
    "Not listed: 2 skills in stacks that are off for you (ordered). If one may fit, tell the person which stack it is in. Turn a stack on with set_stack_on only if they agree, or tell them you did.\n\nThis person has no skills of their own here yet. If you can run shell commands, offer once to bring in the skills on their laptop. Follow get_guide topic onboarding.",
  );
  expect(await (await agentGet("skills")).json()).toEqual([]);
  const hiddenSkill = await agentGet(path);
  expect(hiddenSkill.status).toBe(403);
  expect(await hiddenSkill.json()).toMatchObject({
    message: "Turn on ordered to use this skill.",
  });
  await set([{ ...direct, level: "use" }]);
  expect(await (await agentGet("skills")).json()).toMatchObject([
    { name: "guide" },
  ]);
  expect(await search("unrelated")).toBe(
    'No skill matches "unrelated". All 1 skills:\n' +
      (await tool("find_skills", {})).content[0].text,
  );
  expect(await search("guide absent")).not.toContain("Not listed");
  await set([]);
  const otherStack = "stacks/alternate";
  await creator.request("stacks", "POST", { ...create, name: "alternate" });
  await creator.request(otherStack, "PUT", { skills: ["guide"] });
  await creator.request(otherStack + "/access", "PUT", {
    grants: [{ ...direct, level: "use" }],
  });
  await reader.request(otherStack + "/state", "PUT", { on: true });
  expect(await stackList(reader)).toMatchObject([
    { on: true, isNew: false },
    { on: false },
  ]);
  expect((await use()).content[0].text).toBe(
    "Nimbase skill: guide · v0.1.0\n\nReady",
  );
  await creator.request(otherStack, "DELETE");
  await switchStack(true);
  expect(await initialize()).not.toContain("Stacks that are off");
  const ranked = await search("draft guide unrelated");
  expect(ranked.split("\n").map((line) => line.split(" · ")[0])).toEqual([
    "guide",
    "extra",
    "",
    "This person has no skills of their own here yet. If you can run shell commands, offer once to bring in the skills on their laptop. Follow get_guide topic onboarding.",
  ]);
  expect(await initialize()).toContain("- guide:");
  expect((await agentGet(path)).status).toBe(200);
  await switchStack(false);
  const adminConnection = await connection(
    async (input, init) => app.fetch(new Request(input, init)),
    admin.cookie,
  );
  const adminSkills = async () =>
    (
      await app.request("/api/skills", {
        headers: { authorization: "Bearer " + adminConnection.token },
      })
    ).json();
  expect(await adminSkills()).not.toContainEqual(
    expect.objectContaining({ name: "guide" }),
  );
  await db.client
    .update(stackTable)
    .set({ defaultOn: true })
    .where(
      and(eq(stackTable.workspaceId, ws.id), eq(stackTable.name, "ordered")),
    );
  expect(await stackList(admin)).toMatchObject([{ on: true, isNew: false }]);
  expect(await adminSkills()).toContainEqual(
    expect.objectContaining({ name: "guide" }),
  );
  await admin.request(stackPath + "/state", "PUT", { on: false });
  expect(await adminSkills()).not.toContainEqual(
    expect.objectContaining({ name: "guide" }),
  );
  expect(await stackList(reader)).toMatchObject([{ on: false, isNew: false }]);
  expect(await stackList(creator)).toMatchObject([{ on: true }]);
  expect((await reader.request("skills/restricted")).status).toBe(404);
  expect((await reader.request(stackPath, "PUT", { skills: [] })).status).toBe(
    403,
  );
  expect(
    (
      await app.request("/api/" + path + "/files", {
        method: "PUT",
        headers: {
          authorization: "Bearer " + conn.token,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          files: (await (await reader.request(path)).json()).files,
          message: "Save",
        }),
      })
    ).status,
  ).toBe(403);
  expect(
    (await reader.request(path + "/restore", "POST", { version: 1 })).status,
  ).toBe(403);
  expect(
    (await reader.request(path + "/link", "PUT", { enabled: true })).status,
  ).toBe(403);
  expect(
    (await tool("restore_skill", { name: "guide", version: 1 })).isError,
  ).toBe(true);
  expect(
    (
      await tool("share", {
        kind: "skill",
        name: "guide",
        with: "workspace",
        level: "edit",
      })
    ).isError,
  ).toBe(true);
  await stackGrants([{ ...direct, level: "edit" }]);
  expect((await reader.request(stackPath, "DELETE")).status).toBe(403);
  expect(
    (await reader.request(stackPath, "PUT", { skills: ["restricted"] })).status,
  ).toBe(404);
  await admin.request("skills/restricted/access", "PUT", {
    grants: [{ ...direct, level: "use" }],
  });
  expect(
    (await reader.request(stackPath, "PUT", { skills: ["restricted"] })).status,
  ).toBe(403);
  expect(await (await reader.request(stackPath)).json()).toMatchObject({
    skills: [{ name: "restricted" }, { name: "guide" }, { name: "extra" }],
  });
  await stackGrants([{ ...all, level: "use" }]);
  await set([{ ...direct, level: "edit" }]);
  expect(await (await reader.request(path)).json()).toMatchObject({
    access: "edit",
  });
  expect(await (await reader.request("skills/extra")).json()).toMatchObject({
    access: "use",
  });
  await stackGrants([{ ...direct, level: "edit" }]);
  for (const [target, level] of [
    ["workspace", "use"],
    ["Support", "edit"],
    ["ravi.sharing@brackenmoor.example", "edit"],
    ["Support", "use"],
  ]) {
    expect(
      (
        await tool("share", {
          kind: "skill",
          name: "guide",
          with: target,
          level,
        })
      ).isError,
    ).toBeFalsy();
  }
  expect(await (await creator.request(accessPath)).json()).toMatchObject({
    grants: expect.arrayContaining([
      {
        kind: "team",
        id: team,
        level: "use",
        name: "Support",
        detail: "Team · 1 people",
      },
    ]),
  });
  expect(
    (await (await creator.request(accessPath)).json()).grants,
  ).toHaveLength(3);
  await set([]);
  await updateStack(["extra"]);
  expect((await reader.request(path)).status).toBe(404);
  expect(await (await reader.request("skills/extra")).json()).toMatchObject({
    access: "edit",
  });
  const extra = "skills/extra";
  await reader.request(extra, "PUT", {
    description: "Changed",
    instructions: "New",
  });
  expect(
    await (await reader.request(extra + "/versions/1")).json(),
  ).toMatchObject({
    number: 1,
    files: expect.arrayContaining([
      { path: "notes/example", content: "Example", executable: false },
    ]),
  });
  for (let i = 0; i < 2; i++)
    expect(
      await (
        await reader.request(extra + "/restore", "POST", { version: 1 })
      ).json(),
    ).toMatchObject({
      version: 3,
      message: "Restore v0.1.0",
      instructions: "Ready",
      description: "Draft",
      authorName: "Ravi Subramanian",
    });
  expect(
    await (await reader.request(extra + "/versions")).json(),
  ).toMatchObject([{ number: 3 }, { number: 2 }, { number: 1 }]);
  const link = (enabled: boolean) =>
    creator.request(extra + "/link", "PUT", { enabled });
  expect(await (await creator.request(extra + "/access")).json()).toMatchObject(
    { link: null },
  );
  const linked = (await (await link(true)).json()).token;
  expect(Buffer.from(linked, "base64url")).toHaveLength(32);
  expect(await (await link(true)).json()).toEqual({ token: linked });
  expect(await (await creator.request(extra + "/access")).json()).toMatchObject(
    { link: linked },
  );
  expect(await (await creator.request(extra)).json()).toMatchObject({
    sharedWith: { link: true },
  });
  await stackGrants([{ ...direct, level: "use" }]);
  expect(await (await reader.request(extra + "/access")).json()).toMatchObject({
    link: true,
  });
  const publicPath = "/api/public/skills/" + linked;
  const published = await (
    await app.request(publicPath, {
      headers: { authorization: "Bearer invalid" },
    })
  ).json();
  expect(Object.keys(published).sort()).toEqual([
    "attachments",
    "createdAt",
    "description",
    "files",
    "instructions",
    "name",
    "semver",
    "version",
  ]);
  expect(published).toMatchObject({
    name: "extra",
    description: "Draft",
    version: 3,
    instructions: "Ready",
  });
  for (const response of [
    await reader.request(extra + "/download"),
    await app.request(publicPath + "/download"),
  ]) {
    expect(response.headers.get("Content-Disposition")).toContain(
      '"extra.zip"',
    );
    const zip = unzipSync(new Uint8Array(await response.arrayBuffer()));
    expect(Object.keys(zip).sort()).toEqual([
      "extra/SKILL.md",
      "extra/notes/example",
    ]);
    expect(strFromU8(zip["extra/notes/example"])).toBe("Example");
  }
  expect(await (await link(false)).json()).toEqual({ token: null });
  for (const suffix of ["", "/download"])
    expect((await app.request(publicPath + suffix)).status).toBe(404);
  await stackGrants([]);
  expect((await reader.request(extra)).status).toBe(404);
  await stackGrants([
    { ...group, level: "use" },
    { ...direct, level: "use" },
  ]);
  await creator.request(extra, "DELETE");
  expect(await (await creator.request(stackPath)).json()).toMatchObject({
    skills: [],
  });
  await admin.request("skills/restricted", "DELETE");
  for (const [subject, detail] of [
    [direct, "ravi.sharing@brackenmoor.example"],
    [group, "Team · 1 people"],
    [all, "Workspace · 3 people"],
  ] as const) {
    for (const level of ["use", "edit"]) {
      expect(await (await set([{ ...subject, level }])).json()).toMatchObject({
        grants: [{ kind: subject.kind, detail, level }],
      });
      const current = await (await reader.request(path)).json();
      expect(current).toMatchObject({
        access: level,
        createdByMe: false,
      });
      const loaded = (await use()).content[0].text;
      expect(loaded.split("\n")[0]).toBe(
        "Nimbase skill: guide · v" + current.semver,
      );
      expect(loaded.endsWith("\n\nReady")).toBe(true);
      expect(await initialize()).toContain("- guide:");
      expect((await tool("find_skills", {})).content[0].text).toContain(
        "guide",
      );
      expect((await reader.request(path, "PUT", draft)).status).toBe(
        level === "use" ? 403 : 200,
      );
      const saved = await save();
      if (level === "use") {
        expect(saved.isError).toBe(true);
        expect(saved.content[0].text).toContain(
          "You can use this skill but not edit it.",
        );
      } else expect(saved.isError).toBeFalsy();
      expect(
        (
          await reader.request(accessPath, "PUT", {
            grants: [{ ...subject, level }],
          })
        ).status,
      ).toBe(level === "use" ? 403 : 200);
      expect((await reader.request(path, "DELETE")).status).toBe(403);
    }
  }
  for (const subject of [
    { kind: "user", id: outsider.userId },
    { kind: "team", id: otherTeam },
    { kind: "workspace", id: "other" },
  ])
    expect((await set([{ ...subject, level: "edit" }])).status).toBe(400);
  await set([
    { ...direct, level: "use" },
    { ...group, level: "edit" },
    { ...all, level: "use" },
  ]);
  expect(await (await reader.request("skills?shared=me")).json()).toMatchObject(
    [{ access: "edit", sharedWith: { workspace: true, teams: 1, people: 1 } }],
  );
  expect(await (await reader.request("skills?created=me")).json()).toEqual([]);
  expect(await (await creator.request("skills?shared=me")).json()).toEqual([]);
  expect(
    await (await creator.request("skills?created=me")).json(),
  ).toMatchObject([{ createdByMe: true }]);
  expect((await save()).isError).toBeFalsy();
  await admin.request("teams/" + team, "DELETE");
  expect((await save()).isError).toBe(true);
  expect(await (await reader.request(path)).json()).toMatchObject({
    access: "use",
    sharedWith: { teams: 0 },
  });
  const people = "people/";
  expect((await reader.request(people + creator.userId, "DELETE")).status).toBe(
    403,
  );
  expect(
    (await reader.request(people + reader.userId, "PATCH", { role: "admin" }))
      .status,
  ).toBe(403);
  for (const method of ["PATCH", "DELETE"])
    expect(
      (await admin.request(people + admin.userId, method, { role: "member" }))
        .status,
    ).toBe(409);
  await set([]);
  await admin.request(people + reader.userId, "PATCH", { role: "admin" });
  expect(await (await reader.request(accessPath)).json()).toMatchObject({
    canDelete: true,
    level: "edit",
  });
  expect((await use()).content[0].text).toBe("Skill not found.");
  expect((await save()).isError).toBeFalsy();
  await admin.request(people + reader.userId, "PATCH", { role: "member" });
  expect((await reader.request(path)).status).toBe(404);
  const cleanupTeam = (
    await (await admin.request("teams", "POST", { name: "Cleanup" })).json()
  ).id;
  await admin.request("teams/" + cleanupTeam, "PATCH", {
    memberIds: [reader.userId],
  });
  await set([{ ...direct, level: "edit" }]);
  expect((await admin.request(people + reader.userId, "DELETE")).status).toBe(
    204,
  );
  expect((await rpc("tools/list", {})).status).toBe(401);
  expect(await (await admin.request("teams")).json()).toMatchObject([
    { members: [] },
  ]);
  expect(await (await creator.request(accessPath)).json()).toMatchObject({
    grants: [],
  });
  expect(
    await (await creator.request(stackPath + "/access")).json(),
  ).toMatchObject({ grants: [] });
  await updateStack(["guide"]);
  expect((await admin.request(stackPath, "DELETE")).status).toBe(204);
  expect((await creator.request(path)).status).toBe(200);
  expect(await (await reader.request("agents")).json()).toEqual([]);
  expect((await creator.request(path, "DELETE")).status).toBe(204);
  await creator.request("skills", "POST", draft);
  expect(
    (await creator.request(people + creator.userId, "DELETE")).status,
  ).toBe(204);
  expect((await admin.request(path)).status).toBe(200);
  expect((await admin.request(path, "DELETE")).status).toBe(204);
  expect((await admin.request(path)).status).toBe(404);
}, 30000);

test("delivers personalized invite messages and retains failed deliveries", async () => {
  const admin = await person("Fern & Vale", "fern.invites@brackenmoor.example");
  await admin.request("workspaces", "POST", { name: "Ash <Vale>" });
  const sender = vi
    .fn()
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new Error("offline"));
  const service = createApp(db, auth, sender);
  const result = await (
    await service.request("/api/invites", {
      method: "POST",
      headers: { cookie: admin.cookie, "content-type": "application/json" },
      body: JSON.stringify({
        emails: [
          "  A@brackenmoor.example",
          "a@brackenmoor.example",
          "b@brackenmoor.example",
        ],
      }),
    })
  ).json();
  expect(result.email).toBe(true);
  expect(result.unsent).toEqual(["b@brackenmoor.example"]);
  expect(result.invites).toHaveLength(2);
  const link = env.APP_URL + "/join/" + result.invites[0].token;
  expect(sender).toHaveBeenCalledTimes(2);
  expect(sender.mock.calls[0][0]).toMatchObject({
    to: ["a@brackenmoor.example"],
    subject: "Fern & Vale invited you to Ash <Vale> on Nimbase",
    text:
      "Fern & Vale invited you to join Ash <Vale> on Nimbase.\n" +
      link +
      "\nThis link works once and expires in 7 days.",
  });
  expect(sender.mock.calls[0][0].html).toContain("Fern &amp; Vale");
  expect(sender.mock.calls[0][0].html).toContain("Join Ash &lt;Vale&gt;");
});

test("limits CLI bearer access and checks folder versions", async () => {
  const owner = await person("Fern", "fern@ridge.example");
  expect((await owner.request("sync", "PUT")).status).toBe(409);
  await owner.request("workspaces", "POST", { name: "Ridge" });
  const { token } = await connection(
    async (input, init) => app.fetch(new Request(input, init)),
    owner.cookie,
    "Nimbase CLI",
  );
  const call = (path: string, method = "GET", body?: unknown) =>
    app.request("/api/" + path, {
      method,
      headers: {
        authorization: "Bearer " + token,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });
  expect((await call("session")).status).toBe(200);
  expect((await call("sync", "PUT")).status).toBe(204);
  expect(
    (
      await db.client
        .select()
        .from(membership)
        .where(eq(membership.userId, owner.userId))
    )[0].lastSyncedAt,
  ).toBeInstanceOf(Date);
  expect((await call("skills")).status).toBe(200);
  expect((await call("health")).status).toBe(200);
  expect(
    (
      await app.request("/api/skills", {
        headers: { authorization: "Bearer invalid" },
      })
    ).status,
  ).toBe(401);
  expect((await call("skills/guide", "PUT")).status).toBe(401);
  expect((await call("people")).status).toBe(401);
  expect((await call("skills/guide", "DELETE")).status).toBe(401);
  const put = (text: string, base?: number) =>
    call("skills/guide/files", "PUT", {
      message: "Save",
      base,
      files: [
        {
          path: "SKILL.md",
          content: "---\nname: guide\ndescription: Guide\n---\n" + text,
        },
      ],
    });
  expect(await (await put("one")).json()).toMatchObject({
    version: 1,
    semver: "0.1.0",
    modes: [{ path: "SKILL.md", executable: false }],
  });
  expect(await (await put("two", 1)).json()).toMatchObject({
    version: 2,
    semver: "0.1.1",
  });
  expect(
    await (await call("skills/guide/versions/v0.1.0")).json(),
  ).toMatchObject({ number: 1, semver: "0.1.0" });
  expect(await (await call("skills/guide/versions/v2")).json()).toMatchObject({
    number: 2,
    semver: "0.1.1",
  });
  expect((await put("three", 1)).status).toBe(409);
  expect(await (await call("skills/guide")).json()).toMatchObject({
    version: 2,
  });
  expect(await (await owner.request("agents")).json()).toContainEqual(
    expect.objectContaining({ name: "Nimbase CLI" }),
  );
});

test("bounds connector labels and invite names", () => {
  expect(agentName(null)).toBe("Unknown client");
  expect(agentName(" (label)")).toBe("Unknown client");
  expect(agentName("a".repeat(101))).toHaveLength(100);
  const message = inviteMessage(
    "a@vale.example",
    "A\n\u0001 B",
    "C".repeat(61),
    "token",
  );
  expect(message.subject).toBe(
    "A B invited you to " + "C".repeat(60) + " on Nimbase",
  );
  expect(message.text).toContain(
    "A B invited you to join " + "C".repeat(60) + " on Nimbase",
  );
});

test("applies the registration plugin limit", async () => {
  for (let i = 0; i < 6; i++) {
    const res = await app.request("/api/auth/oauth2/register", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-forwarded-for": "192.0.2.91",
      },
      body: JSON.stringify({
        redirect_uris: ["http://127.0.0.1/callback"],
        token_endpoint_auth_method: "none",
      }),
    });
    expect(res.status).toBe(i === 5 ? 429 : 201);
  }
});

test("bounds request bodies, workspace names and outstanding invitations", async () => {
  for (const [path, size] of [
    ["/mcp", 65536],
    ["/api/auth/oauth2/register", 65536],
    ["/api/workspaces", 4194304],
  ] as const) {
    const res = await app.request(path, {
      method: "POST",
      body: "x".repeat(size + 1),
    });
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ message: "Request body too large." });
  }
  const owner = await person("Reed", "bound@vale.example");
  const create = (name: string) =>
    owner.request("workspaces", "POST", { name });
  expect((await create("a".repeat(61))).status).toBe(400);
  expect(
    (
      await app.request("/api/workspaces", {
        method: "POST",
        headers: { cookie: owner.cookie, origin: "https://sibling.example" },
        body: JSON.stringify({ name: "Reeds" }),
      })
    ).status,
  ).toBe(403);
  const ws = await (await create("Reeds")).json();
  expect(
    (await owner.request("workspace", "PATCH", { name: "a".repeat(61) }))
      .status,
  ).toBe(400);
  const pending = await db.client
    .insert(inviteTable)
    .values(
      Array.from({ length: 100 }, (_, i) => ({
        email: i + "@vale.example",
        workspaceId: ws.id,
        invitedBy: owner.userId,
        token: randomBytes(16).toString("hex"),
        expiresAt: new Date(Date.now() + 60000),
      })),
    )
    .returning();
  expect(
    (await owner.request("invites", "POST", { emails: ["new@vale.example"] }))
      .status,
  ).toBe(400);
  expect(
    (await owner.request("invites/" + pending[0].id + "/send", "POST")).status,
  ).toBe(200);
});

test("verified domain membership, feedback, export and account removal respect workspace access", async () => {
  const admin = await person("Jun Vale", "jun@pinefold.example"),
    member = await person("Lin Vale", "lin@pinefold.example"),
    outsider = await person("Pax Vale", "pax@stonefold.example");
  const ws = api.workspace.parse(
    await (
      await admin.request("workspaces", "POST", { name: "Pinefold" })
    ).json(),
  );
  expect(
    (
      await admin.request("workspace", "PATCH", {
        joinDomain: "stonefold.example",
      })
    ).status,
  ).toBe(400);
  expect(
    (
      await admin.request("workspace", "PATCH", {
        joinDomain: "Pinefold.Example",
      })
    ).status,
  ).toBe(200);
  expect(await (await member.request("session")).json()).toMatchObject({
    workspace: null,
    offer: { id: ws.id },
  });
  expect(
    (await outsider.request("workspaces/join", "POST", { id: ws.id })).status,
  ).toBe(403);
  expect(
    await (
      await member.request("workspaces/join", "POST", { id: ws.id })
    ).json(),
  ).toMatchObject({ role: "member" });
  expect((await admin.request("account", "DELETE")).status).toBe(409);
  expect((await member.request("workspace/export")).status).toBe(403);
  expect(
    (await member.request("workspace", "DELETE", { name: ws.name })).status,
  ).toBe(403);
  expect(
    (await admin.request("workspace", "DELETE", { name: "Wrong" })).status,
  ).toBe(400);
  expect(
    (await member.request("account", "PATCH", { name: "Lin Pine" })).status,
  ).toBe(200);
  for (const name of ["handover", "personal"]) {
    expect(
      (
        await member.request("skills", "POST", {
          name,
          description: "Notes",
          instructions: "Write notes.",
        })
      ).ok,
    ).toBe(true);
  }
  expect(
    (
      await member.request("skills/handover/access", "PUT", {
        grants: [{ kind: "workspace", id: ws.id, level: "use" }],
      })
    ).ok,
  ).toBe(true);
  for (const name of ["ordered", "private-list"]) {
    expect(
      (await member.request("stacks", "POST", { name, description: "Notes" }))
        .status,
    ).toBe(201);
  }
  await member.request("skills", "POST", {
    name: "indirect",
    description: "Notes",
    instructions: "Write.",
  });
  await member.request("stacks/ordered", "PUT", { skills: ["indirect"] });
  await member.request("stacks/ordered/access", "PUT", {
    grants: [{ kind: "workspace", level: "use" }],
  });
  const { token } = await (
    await member.request("skills/handover/link", "PUT", { enabled: true })
  ).json();
  await admin.request("workspace", "PATCH", { publicLinks: false });
  expect((await app.request("/api/public/skills/" + token)).status).toBe(404);
  expect(
    (await member.request("skills/handover/link", "PUT", { enabled: true }))
      .status,
  ).toBe(403);
  await admin.request("workspace", "PATCH", { publicLinks: true });
  expect((await app.request("/api/public/skills/" + token)).ok).toBe(true);
  const zip = unzipSync(
    new Uint8Array(
      await (await admin.request("workspace/export")).arrayBuffer(),
    ),
  );
  expect(Object.keys(zip).sort()).toEqual([
    "handover/SKILL.md",
    "indirect/SKILL.md",
    "personal/SKILL.md",
    "stacks/ordered/.claude-plugin/plugin.json",
    "stacks/ordered/plugin.json",
    "stacks/ordered/skills/indirect/SKILL.md",
    "stacks/private-list/.claude-plugin/plugin.json",
    "stacks/private-list/plugin.json",
  ]);
  for (const message of [" ", "a".repeat(4001)])
    expect((await member.request("feedback", "POST", { message })).status).toBe(
      400,
    );
  for (let i = 0; i < 5; i++)
    expect(
      (
        await member.request("feedback", "POST", {
          message: "Please add search.",
        })
      ).status,
    ).toBe(204);
  expect(
    (await member.request("feedback", "POST", { message: "Again" })).status,
  ).toBe(429);
  expect(
    await db.client
      .select()
      .from(agentFeedback)
      .where(eq(agentFeedback.userId, member.userId)),
  ).toMatchObject(Array.from({ length: 5 }, () => ({ agentName: null })));
  expect((await member.request("account", "DELETE")).status).toBe(204);
  expect((await member.request("skills")).status).toBe(401);
  expect((await admin.request("stacks/private-list")).status).toBe(404);
  expect(await (await admin.request("stacks/ordered")).json()).toMatchObject({
    skills: [{ name: "indirect" }],
  });
  expect(await (await admin.request("skills?shared=me")).json()).toEqual(
    expect.arrayContaining([expect.objectContaining({ name: "handover" })]),
  );
  expect((await admin.request("skills/personal")).status).toBe(404);
  expect(await (await admin.request("skills/handover")).json()).toMatchObject({
    authorName: "Lin Pine",
    createdByMe: false,
  });
  expect((await admin.request("account", "DELETE")).status).toBe(204);
  expect((await app.request("/api/public/skills/" + token)).status).toBe(404);
});

test("domain offers require verification, unique ownership and explicit acceptance", async () => {
  const admin = await person("Jun Ash", "jun@elmfold.example"),
    other = await person("Lin Ash", "lin@elmfold.example"),
    joiner = await person("Pax Ash", "pax@elmfold.example");
  const ws = await (
    await admin.request("workspaces", "POST", { name: "Elmfold" })
  ).json();
  await other.request("workspaces", "POST", { name: "Elsewhere" });
  await db.client
    .update(userTable)
    .set({ emailVerified: false })
    .where(eq(userTable.id, admin.userId));
  expect(
    (
      await admin.request("workspace", "PATCH", {
        joinDomain: "elmfold.example",
      })
    ).status,
  ).toBe(400);
  await db.client
    .update(userTable)
    .set({ emailVerified: true })
    .where(eq(userTable.id, admin.userId));
  expect(
    (
      await admin.request("workspace", "PATCH", {
        joinDomain: "elmfold.example",
      })
    ).ok,
  ).toBe(true);
  expect(
    (
      await other.request("workspace", "PATCH", {
        joinDomain: "elmfold.example",
      })
    ).status,
  ).toBe(409);
  await db.client
    .update(userTable)
    .set({ emailVerified: false })
    .where(eq(userTable.id, joiner.userId));
  expect(await (await joiner.request("session")).json()).toMatchObject({
    workspace: null,
    offer: null,
  });
  expect(
    (await joiner.request("workspaces/join", "POST", { id: ws.id })).status,
  ).toBe(403);
  await db.client
    .update(userTable)
    .set({ emailVerified: true })
    .where(eq(userTable.id, joiner.userId));
  await admin.request("workspace", "PATCH", { joinDomain: "" });
  expect(
    (await joiner.request("workspaces/join", "POST", { id: ws.id })).status,
  ).toBe(403);
  await db.client
    .update(userTable)
    .set({ email: "jun@gmail.com" })
    .where(eq(userTable.id, admin.userId));
  expect(
    (await admin.request("workspace", "PATCH", { joinDomain: "gmail.com" }))
      .status,
  ).toBe(400);
  expect(
    (await admin.request("workspace", "DELETE", { name: ws.name })).status,
  ).toBe(204);
  expect(await (await admin.request("session")).json()).toMatchObject({
    workspace: null,
    user: { id: admin.userId },
  });
  expect(
    (await admin.request("feedback", "POST", { message: "Hello" })).status,
  ).toBe(403);
  expect(await (await other.request("session")).json()).toMatchObject({
    workspace: { name: "Elsewhere" },
  });
});
test("feedback delivery uses plain text and survives mail failures", async () => {
  const sender = vi.fn().mockRejectedValue(new Error("Unavailable"));
  const personWithFeedback = await person("Lin Reed", "lin@reedfold.example");
  await personWithFeedback.request("workspaces", "POST", { name: "Reedfold" });
  const previous = env.FEEDBACK_EMAIL;
  env.FEEDBACK_EMAIL = "feedback@reedfold.example";
  try {
    const mailApp = createApp(db, auth, sender);
    const response = await mailApp.request("/api/feedback", {
      method: "POST",
      headers: {
        cookie: personWithFeedback.cookie,
        "content-type": "application/json",
      },
      body: JSON.stringify({ message: "More examples" }),
    });
    expect(response.status).toBe(204);
    expect(sender.mock.calls[0][0]).toEqual({
      subject: "Nimbase feedback",
      to: [env.FEEDBACK_EMAIL],
      text: "Lin Reed <lin@reedfold.example>\nReedfold\nPerson\n\nMore examples",
    });
  } finally {
    env.FEEDBACK_EMAIL = previous;
  }
});

test("account removal preserves shared work in a former workspace", async () => {
  const creator = await person("Eli Ash", "eli@oldfold.example"),
    admin = await person("Jun Ash", "jun@oldfold.example");
  const original = await (
    await admin.request("workspaces", "POST", { name: "Oldfold" })
  ).json();
  await db.client.insert(membership).values({
    userId: creator.userId,
    workspaceId: original.id,
    role: "member",
  });
  for (const name of ["retained", "discarded"])
    await creator.request("skills", "POST", {
      name,
      description: "Notes",
      instructions: "Write.",
    });
  await creator.request("skills/retained/access", "PUT", {
    grants: [{ kind: "workspace", level: "edit" }],
  });
  expect(
    (await admin.request("people/" + creator.userId, "DELETE")).status,
  ).toBe(204);
  await creator.request("workspaces", "POST", { name: "Newfold" });
  expect((await creator.request("account", "DELETE")).status).toBe(204);
  expect((await admin.request("skills/discarded")).status).toBe(404);
  expect(await (await admin.request("skills/retained")).json()).toMatchObject({
    authorName: "Eli Ash",
    access: "edit",
  });
});

test("migration keeps existing stacks on and changes the default for new stacks", async () => {
  const local = connect("", "memory://");
  if (local.kind !== "pglite") throw Error("Expected PGlite");
  const pg = local.client.$client;
  try {
    const migrations = readMigrationFiles({
      migrationsFolder: "server/db/migrations",
    });
    const current = migrations.findIndex((m) =>
      m.sql.some((s) => s.includes('CREATE TABLE "stack_state"')),
    );
    expect(current).toBeGreaterThan(0);
    for (const migration of migrations.slice(0, current))
      for (const statement of migration.sql) await pg.exec(statement);
    await pg.exec("insert into workspace(id,name) values ('w','Vale')");
    const insert = (name: string) =>
      pg.query(
        "insert into stack(id,workspace_id,name,description) values ($1,'w',$1,'Notes')",
        [name],
      );
    await insert("legacy");
    await pg.exec(
      "insert into skill(id,workspace_id,name,description) values ('legacy','w','legacy','Notes')",
    );
    for (const statement of migrations[current].sql) await pg.exec(statement);
    for (const migration of migrations.slice(current + 1))
      for (const statement of migration.sql) await pg.exec(statement);
    expect(
      (
        await pg.query(
          "select link,allowed_by,allowed_at,held_fingerprint,declined_fingerprint from stack",
        )
      ).rows,
    ).toEqual([
      {
        link: null,
        allowed_by: null,
        allowed_at: null,
        held_fingerprint: null,
        declined_fingerprint: null,
      },
    ]);
    expect(
      (
        await pg.query(
          "select kind,state,reason,replacement_id from skill where id='legacy'",
        )
      ).rows,
    ).toEqual([
      { kind: "skill", state: "active", reason: null, replacement_id: null },
    ]);
    expect((await pg.query("select id from automation_token")).rows).toEqual(
      [],
    );
    await pg.exec(
      "insert into skill(id,workspace_id,name,description) values ('old-client','w','old-client','Notes')",
    );
    expect(
      (await pg.query("select kind from skill where id='old-client'")).rows,
    ).toEqual([{ kind: "skill" }]);
    await insert("fresh");
    expect(
      (await pg.query("select name,default_on from stack order by name")).rows,
    ).toEqual([
      { name: "fresh", default_on: false },
      { name: "legacy", default_on: true },
    ]);
  } finally {
    await pg.close();
  }
});
test("publishes current stack members and copies selected skills into another workspace", async () => {
  const publisher = await person("Fern", "fern@reed.example"),
    visitor = await person("Moss", "moss@dune.example");
  await publisher.request("workspaces", "POST", { name: "Reed" });
  const draft = { description: "Field notes", instructions: "Collect notes" };
  for (const name of ["one", "two", "three", "private"])
    await publisher.request("skills", "POST", { name, ...draft });
  await publisher.request("stacks", "POST", {
    name: "field",
    description: draft.description,
  });
  const set = (skills: string[]) =>
    publisher.request("stacks/field", "PUT", { skills });
  const link = (enabled: boolean) =>
    publisher.request("stacks/field/link", "PUT", { enabled });
  expect(
    await (await publisher.request("stacks/field/access")).json(),
  ).toMatchObject({ link: null });
  await set(["one", "two"]);
  const { token } = await (await link(true)).json();
  const path = "/api/public/stacks/" + token,
    add = "imports/stack/" + token;
  const read = (suffix = "") => app.request(path + suffix);
  await set(["three", "two", "one"]);
  await set(["three", "one"]);
  expect((await read("/skills/two")).status).toBe(404);
  const summary = (name: string) => ({
    name,
    description: draft.description,
    version: 1,
    semver: "0.1.0",
  });
  expect(await (await read()).json()).toEqual({
    name: "field",
    description: draft.description,
    workspace: "Reed",
    pluginFiles: {
      running: { summary: [], description: "", fingerprint: null },
      hooks: 0,
      agents: 0,
      commands: 0,
      rules: 0,
      other: 0,
      paths: [],
      hasHooks: false,
    },
    updatedAt: expect.any(String),
    skills: [summary("three"), summary("one")],
  });
  expect(await (await read("/skills/three")).json()).toEqual({
    ...summary("three"),
    attachments: [],
    createdAt: expect.any(String),
    instructions: draft.instructions,
    files: [
      { path: "SKILL.md", content: expect.any(String), executable: false },
    ],
  });
  await set(["three", "two", "one"]);
  for (const [suffix, files] of [
    [
      "/download",
      [
        "plugin.json",
        ".claude-plugin/plugin.json",
        "skills/three/SKILL.md",
        "skills/two/SKILL.md",
        "skills/one/SKILL.md",
      ],
    ],
    ["/skills/one/download", ["one/SKILL.md"]],
  ] as const) {
    expect(
      Object.keys(
        unzipSync(new Uint8Array(await (await read(suffix)).arrayBuffer())),
      ),
    ).toEqual(files);
  }
  const bundles = async () =>
    Promise.all(
      [
        read("/download"),
        publisher.request("stacks/field/download"),
        publisher.request("workspace/export"),
      ].map(async (res) =>
        unzipSync(new Uint8Array(await (await res).arrayBuffer())),
      ),
    );
  await publisher.request("skills/one/state", "PUT", {
    state: "deprecated",
    reason: "Old",
    replacement: "two",
  });
  expect(await (await read("/skills/one")).json()).toMatchObject({
    reason: "Old",
    replacement: "two",
  });
  const before = await bundles();
  for (const state of ["archived", "active"]) {
    expect(
      (await publisher.request("skills/two/state", "PUT", { state })).status,
    ).toBe(200);
    const archived = state === "archived";
    expect(await (await read("/skills/one")).json()).toMatchObject({
      reason: "Old",
      replacement: archived ? null : "two",
    });
    expect((await read("/skills/two")).status).toBe(archived ? 404 : 200);
    expect(
      (await (await read()).json()).skills.map((s: { name: string }) => s.name),
    ).toEqual(archived ? ["three", "one"] : ["three", "two", "one"]);
    for (const [i, bundle] of (await bundles()).entries()) {
      const paths = Object.keys(before[i]);
      expect(Object.keys(bundle).sort()).toEqual(
        paths.filter((p) => !archived || !p.split("/").includes("two")).sort(),
      );
      for (const path of paths.filter(
        (p) => p.endsWith("SKILL.md") && !p.split("/").includes("two"),
      ))
        expect(bundle[path]).toEqual(before[i][path]);
    }
  }
  const input = { name: "copied", names: ["one", "two", "three"] };
  expect((await visitor.request(add, "POST", input)).status).toBe(403);
  await visitor.request("workspaces", "POST", { name: "Dune" });
  await visitor.request("skills", "POST", { name: "two", ...draft });
  expect(await (await visitor.request(add)).json()).toEqual({
    open: false,
    local: false,
    admin: true,
    taken: ["two"],
  });
  expect(await (await publisher.request(add)).json()).toMatchObject({
    open: true,
    local: true,
  });
  expect((await publisher.request(add, "POST", input)).status).toBe(403);
  if (db.kind !== "pglite") throw Error("Expected PGlite");
  const pg = db.client.$client;
  await pg.exec(
    "alter table stack_skill add constraint fail_second_copy check (position < 1) not valid",
  );
  try {
    expect((await visitor.request(add, "POST", input)).status).toBe(500);
    expect((await visitor.request("skills/three")).status).toBe(404);
    expect((await visitor.request("stacks/copied")).status).toBe(404);
  } finally {
    await pg.exec("alter table stack_skill drop constraint fail_second_copy");
  }
  expect(await (await visitor.request(add, "POST", input)).json()).toEqual({
    stack: "copied",
    skipped: ["two"],
  });
  expect(await (await visitor.request("stacks/copied")).json()).toMatchObject({
    skills: [{ name: "three" }, { name: "one" }],
  });
  expect(
    await (await visitor.request("skills/one/versions")).json(),
  ).toMatchObject([{ number: 1, message: "Copied from Reed / field" }]);
  expect((await publisher.request("stacks/copied")).status).toBe(404);
  expect(
    (await visitor.request(add, "POST", { ...input, name: "empty" })).status,
  ).toBe(409);
  expect((await visitor.request("stacks/empty")).status).toBe(404);
  await visitor.request("skills/two/state", "PUT", { state: "archived" });
  const collision = await visitor.request(add, "POST", input);
  expect(collision.status).toBe(409);
  expect(await collision.json()).toMatchObject({
    message: "two is archived. Restore it first.",
  });
  for (let i = 0; i < 6; i++)
    expect((await visitor.request(add, "POST", input)).status).toBe(409);
  expect((await visitor.request(add, "POST", input)).status).toBe(429);
  await publisher.request("workspace", "PATCH", { publicLinks: false });
  const absent = await app.request("/api/public/stacks/missing");
  const message = await absent.json();
  expect((await read()).status).toBe(404);
  expect(await (await read()).json()).toEqual(message);
  await publisher.request("workspace", "PATCH", { publicLinks: true });
  expect((await read()).ok).toBe(true);
  await link(false);
  expect((await read()).status).toBe(404);
  expect(await (await read()).json()).toEqual(message);
  expect((await (await link(true)).json()).token).not.toBe(token);
});
test("reports visible skill uses in UTC windows and restricts person attribution", async () => {
  const admin = await person("Fern", "fern@fallow.example"),
    member = await person("Vale", "vale@fallow.example");
  const ws = await (
    await admin.request("workspaces", "POST", { name: "Fallow" })
  ).json();
  await db.client
    .insert(membership)
    .values({ workspaceId: ws.id, userId: member.userId, role: "member" });
  for (const name of ["guide", "idle", "hidden"]) {
    await admin.request("skills", "POST", {
      name,
      description: "Field notes",
      instructions: "Write notes",
    });
    if (name !== "hidden")
      await admin.request("skills/" + name + "/access", "PUT", {
        grants: [{ kind: "workspace", level: "use" }],
      });
  }
  const skills = await db.client
    .select()
    .from(skill)
    .where(eq(skill.workspaceId, ws.id));
  const id = (name: string) => skills.find((r) => r.name === name)!.id;
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  for (const [name, age] of [
    ["guide", 6],
    ["guide", 7],
    ["guide", 30],
    ["hidden", 0],
    ["idle", 91],
  ] as const)
    await db.client.insert(skillUse).values({
      skillId: id(name),
      userId: member.userId,
      agent: "Finch",
      createdAt: new Date(+today - age * 86400000),
    });
  const read = async (caller: typeof member, path: string) =>
    await (await caller.request(path)).json();
  const report = await read(member, "usage?window=7");
  expect(report).toMatchObject({
    total: 1,
    visibleSkills: 2,
    skillsUsed: 1,
    byAgent: [{ name: "Finch", uses: 1 }],
    unused: [{ name: "idle", uses: 0, lastUsed: expect.any(String) }],
  });
  expect(report.days).toHaveLength(7);
  expect(report.days[0].uses).toBe(1);
  const detail = await read(member, "skills/guide?window=90");
  expect(detail.usage).toMatchObject({
    total: 3,
    lastUsed: new Date(+today - 6 * 86400000).toISOString(),
    byAgent: [{ name: "Finch", uses: 3 }],
  });
  await admin.request("stacks", "POST", { name: "kit", description: "Notes" });
  await admin.request("stacks/kit", "PUT", { skills: ["guide"] });
  await admin.request("stacks/kit/access", "PUT", {
    grants: [{ kind: "workspace", level: "use" }],
  });
  const list = await read(member, "skills"),
    stack = await read(member, "stacks/kit");
  for (const rows of [list, stack.skills])
    expect(rows).toContainEqual(
      expect.objectContaining({
        name: "guide",
        uses: 2,
        lastUsed: detail.usage.lastUsed,
      }),
    );
  for (const value of [report, detail.usage, ...list, ...stack.skills]) {
    expect(value).not.toHaveProperty("byPerson");
    expect(value).not.toHaveProperty("people");
  }
  expect(await read(admin, "usage")).toMatchObject({
    visibleSkills: 3,
    total: 3,
    people: 1,
    byPerson: [{ name: "Vale", uses: 3 }],
  });
  expect((await read(admin, "skills/guide")).usage.byPerson).toEqual([
    { name: "Vale", uses: 2 },
  ]);
  await db.client
    .delete(membership)
    .where(eq(membership.userId, member.userId));
  expect((await read(admin, "usage")).byPerson).toEqual([
    { name: "Former member", uses: 3 },
  ]);
  for (const name of ["Elm", "Ash", "Moss", "Reed"]) {
    const contributor = await person(
      name,
      name.toLowerCase() + "@fallow.example",
    );
    await db.client.insert(membership).values({
      workspaceId: ws.id,
      userId: contributor.userId,
      role: "member",
    });
    await db.client.insert(skillUse).values({
      skillId: id("guide"),
      userId: contributor.userId,
      agent: "Finch",
    });
  }
  const people = (await read(admin, "skills/guide")).usage.byPerson;
  expect(people).toHaveLength(4);
  expect(people[3]).toEqual({ name: "2 others", uses: 2 });
  await admin.request("skills/guide", "DELETE");
  expect(
    await db.client
      .select()
      .from(skillUse)
      .where(eq(skillUse.skillId, id("guide"))),
  ).toEqual([]);
});

test("validates needs files and includes declared needs in skill detail", async () => {
  const owner = await person("Quill", "quill@fenmere.example");
  await owner.request("workspaces", "POST", { name: "Fenmere" });
  const save = (content: string) =>
    owner.request("skills", "POST", {
      name: "review",
      description: "Review notes",
      instructions: "Read notes.",
      files: [{ path: "nimbase.json", content }],
    });
  for (const content of [
    "{",
    JSON.stringify({ needs: [], other: true }),
    JSON.stringify({ needs: [{ name: "tool", other: true }] }),
    JSON.stringify({ needs: [{ name: "tool" }, { name: "TOOL" }] }),
    JSON.stringify({
      needs: Array.from({ length: 21 }, (_, i) => ({ name: String(i) })),
    }),
  ]) {
    const response = await save(content);
    expect(response.status).toBe(400);
    expect((await response.json()).message).toMatch(/^Fix nimbase.json:/);
  }
  const needs = [{ name: "github", cli: "gh" }];
  await save(JSON.stringify({ needs }));
  expect((await (await owner.request("skills/review")).json()).needs).toEqual(
    needs,
  );
});

test("orders semantic versions by sequence and preserves exported files across restore", async () => {
  const owner = await person("Vale", "versions@vale.example");
  await owner.request("workspaces", "POST", { name: "Vale" });
  const input = {
    name: "outline",
    description: "Outline notes",
    instructions: "Draft",
  };
  const path = "skills/outline";
  const create = await owner.request("skills", "POST", input);
  expect((await create.json()).semver).toBe("0.1.0");
  const exported = async () =>
    unzipSync(
      new Uint8Array(
        await (await owner.request(path + "/download")).arrayBuffer(),
      ),
    );
  const original = await exported();
  expect(Object.keys(original)).toEqual(["outline/SKILL.md"]);
  expect(strFromU8(original["outline/SKILL.md"])).toBe(
    "---\nname: outline\ndescription: Outline notes\n---\n\nDraft",
  );
  for (const bump of ["minor", "major"]) {
    await owner.request(path, "PUT", { ...input, instructions: bump, bump });
  }
  expect(
    await (
      await owner.request(path + "/restore", "POST", { version: "v0.1.0" })
    ).json(),
  ).toMatchObject({ version: 4, semver: "1.0.1", message: "Restore v0.1.0" });
  expect(await exported()).toEqual(original);
  expect(await (await owner.request(path + "/versions")).json()).toMatchObject([
    { number: 4, semver: "1.0.1" },
    { number: 3, semver: "1.0.0" },
    { number: 2, semver: "0.2.0" },
    { number: 1, semver: "0.1.0" },
  ]);
});

test("an editor publishes their own skill and the creator preserves its position when reordering", async () => {
  const admin = await person("Ash", "ash@glade.example");
  const creator = await person("Elm", "elm@glade.example");
  const editor = await person("Yew", "yew@glade.example");
  const ws = await (
    await admin.request("workspaces", "POST", { name: "Glade" })
  ).json();
  await db.client.insert(membership).values(
    [creator, editor].map((p) => ({
      workspaceId: ws.id,
      userId: p.userId,
      role: "member" as const,
    })),
  );
  for (const [name, owner] of [
    ["first", creator],
    ["hidden", editor],
    ["last", creator],
  ] as const) {
    expect(
      (
        await owner.request("skills", "POST", {
          name,
          description: "Field notes",
          instructions: "Collect notes",
        })
      ).ok,
    ).toBe(true);
    if (owner === creator)
      expect(
        (
          await creator.request("skills/" + name + "/access", "PUT", {
            grants: [{ kind: "user", id: editor.userId, level: "edit" }],
          })
        ).ok,
      ).toBe(true);
  }
  expect(
    (
      await creator.request("stacks", "POST", {
        name: "field",
        description: "Field notes",
      })
    ).ok,
  ).toBe(true);
  expect(
    (
      await creator.request("stacks/field/access", "PUT", {
        grants: [{ kind: "user", id: editor.userId, level: "edit" }],
      })
    ).ok,
  ).toBe(true);
  expect(
    (
      await editor.request("stacks/field", "PUT", {
        skills: ["first", "hidden", "last"],
      })
    ).ok,
  ).toBe(true);
  expect((await creator.request("skills/hidden")).status).toBe(404);
  const { token } = await (
    await editor.request("stacks/field/link", "PUT", { enabled: true })
  ).json();
  const path = "/api/public/stacks/" + token;
  const names = async () =>
    (await (await app.request(path)).json()).skills.map(
      (s: { name: string }) => s.name,
    );
  expect(await names()).toEqual(["first", "hidden", "last"]);
  expect(
    Object.keys(
      unzipSync(
        new Uint8Array(
          await (await app.request(path + "/download")).arrayBuffer(),
        ),
      ),
    ),
  ).toContain("skills/hidden/SKILL.md");
  expect(
    (
      await creator.request("stacks/field", "PUT", {
        skills: ["last", "first"],
      })
    ).ok,
  ).toBe(true);
  expect(await names()).toEqual(["last", "hidden", "first"]);
});
