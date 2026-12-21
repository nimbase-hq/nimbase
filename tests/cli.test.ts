import { hash, readFiles, writeFolder } from "../cli/files.js";
import { operations } from "../server/operations.js";
import { createHash, randomBytes } from "node:crypto";
import { exchange, login } from "../cli/auth.js";
import { expect, test, vi } from "vitest";
import { run } from "../cli/run.js";
import { app, person, db, connection } from "./app.js";
import { membership } from "../server/db/schema.js";
import * as fs from "node:fs/promises";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
vi.mock("node:fs/promises", async (importOriginal) => {
  const original = await importOriginal<typeof fs>();
  return {
    ...original,
    symlink: vi.fn(original.symlink),
    rename: vi.fn(original.rename),
  };
});
test("signs in, compares, syncs and publishes skill folders", async () => {
  const owner = await person("Moss", "moss@ridge.example");
  const ws = await (
    await owner.request("workspaces", "POST", { name: "Ridge" })
  ).json();
  const home = await fs.mkdtemp(join(tmpdir(), "nimbase-")),
    root = join(home, ".agents", "skills"),
    links = join(home, ".claude", "skills");
  const output: string[] = [];
  const enter = vi.fn(async () => {});
  let reports = 0,
    legacyServer = false;
  let cookie = owner.cookie,
    unsafe = false;
  const historyRequests: string[] = [];
  const send: typeof fetch = async (input, init) => {
    const req = new Request(input, init);
    if (new URL(req.url).pathname.includes("/versions/"))
      historyRequests.push(req.url);
    if (legacyServer && new URL(req.url).pathname.startsWith("/api/blobs/"))
      return new Response("Not found", { status: 404 });
    if (new URL(req.url).pathname === "/api/sync" && req.method === "PUT") {
      reports++;
      throw new Error("offline");
    }
    if (unsafe && new URL(req.url).pathname === "/api/skills/unsafe")
      return Response.json({
        version: 1,
        files: [{ path: "../escape", content: "bad" }],
      });
    return app.fetch(req);
  };
  const open = async (url: string) => {
    const start = await send(url, { headers: { cookie, accept: "text/html" } });
    const query = new URL(start.headers.get("location")!, url).search.slice(1);
    const decision = await app.request("/api/auth/oauth2/consent", {
      method: "POST",
      headers: {
        cookie,
        origin: "http://localhost:5173",
        "content-type": "application/json",
      },
      body: JSON.stringify({ oauth_query: query, accept: true }),
    });
    await fetch((await decision.json()).url);
  };
  const env = {};
  const command = (args: string[], terminal = true) => {
    output.length = 0;
    return run(args, {
      home,
      env,
      fetch: send,
      terminal,
      enter,
      open,
      write: (s) => output.push(s),
      error: (s) => output.push(s),
    });
  };
  const login = () => command(["login", "--url", "http://localhost:5173"]);
  const names = ["same", "update", "both", "changed", "gone", "keep"];
  const create = (name: string) =>
    owner.request("skills", "POST", {
      name,
      description: "Guide",
      instructions: "First",
    });
  const update = (name: string) =>
    owner.request("skills/" + name, "PUT", {
      description: "Guide",
      instructions: "Second",
    });
  try {
    expect(await command(["--version"])).toBe(0);
    expect(await command(["--help"])).toBe(0);
    expect(await command(["status"])).toBe(1);
    expect(output).toContain("Sign in first with nimbase login.");
    expect(await login()).toBe(0);
    expect(output).toContain("Signed in as moss@ridge.example in Ridge.");
    expect(output[0]).toBe(
      "Opening your browser to sign in. If it does not open, visit:",
    );
    expect(output[1]).toMatch(/^http:/);
    const authPath = join(home, ".nimbase", "auth.json");
    const auth = JSON.parse(await fs.readFile(authPath, "utf8"));
    expect(await login()).toBe(0);
    expect(output).toEqual(["Signed in as moss@ridge.example in Ridge."]);
    expect((await fs.stat(authPath)).mode & 511).toBe(384);
    await fs.writeFile(
      authPath,
      JSON.stringify({ ...auth, accessToken: "expired" }),
    );
    expect(await login()).toBe(0);
    expect(output).toEqual(["Signed in as moss@ridge.example in Ridge."]);
    expect(await command(["sync"])).toBe(0);
    expect(output).toEqual(["Everything is up to date."]);
    expect(reports).toBe(1);
    for (const n of names) await create(n);
    enter.mockRejectedValueOnce(new Error("Cancelled"));
    expect(await command(["sync"])).toBe(1);
    expect(reports).toBe(1);
    enter.mockClear();
    expect(await command(["sync"], false)).toBe(1);
    expect(await fs.stat(root).catch(() => null)).toBeNull();
    expect(await command(["sync"])).toBe(0);
    expect(reports).toBe(2);
    expect(enter).toHaveBeenCalledOnce();
    expect(await fs.stat(links).catch(() => null)).toBeNull();
    const index = join(home, ".nimbase", "skills.json");
    const records = JSON.parse(await fs.readFile(index, "utf8"));
    const same = records.find((r: { name: string }) => r.name === "same");
    delete records.find((r: { name: string }) => r.name === "both").semver;
    delete same.modeAware;
    same.hash = createHash("sha256")
      .update(
        JSON.stringify([
          [
            "SKILL.md",
            await fs.readFile(join(root, "same", "SKILL.md"), "utf8"),
          ],
        ]),
      )
      .digest("hex");
    await fs.writeFile(index, JSON.stringify(records));
    await fs.writeFile(join(root, "same", ".DS_Store"), Buffer.from([255]));
    for (const n of ["update", "both"]) await update(n);
    historyRequests.length = 0;
    expect(await command(["status"])).toBe(0);
    expect(historyRequests).toEqual([]);
    expect(output).toContain("update   both  v0.1.1");
    for (const n of ["changed", "both", "keep"])
      await fs.writeFile(join(root, n, "local"), "edit");
    await owner.request("skills/gone", "DELETE");
    await owner.request("skills/keep/state", "PUT", { state: "archived" });
    expect(await command(["publish", "keep"])).toBe(1);
    expect(output).toContain("keep is archived. Restore it first.");
    await owner.request("skills/same/state", "PUT", {
      state: "deprecated",
      reason: "Old",
      replacement: "update",
    });
    await fs.mkdir(links, { recursive: true });
    await fs.mkdir(join(links, "blocked"));
    await create("blocked");
    await create("fresh");
    expect(await command(["status"])).toBe(0);
    expect(
      JSON.parse(await fs.readFile(index, "utf8")).find(
        (r: { name: string }) => r.name === "same",
      ).hash,
    ).toMatch(/^v2:/);
    expect(reports).toBe(2);
    for (const line of [
      "1 up to date.",
      "update   update  v0.1.0 → v0.1.1",
      "can be merged   both  v0.1.0 → v0.1.1",
      "changed here   changed",
      "same  Deprecated · Use update instead.",
      "removed   keep",
      "blocked   blocked",
      "changed here: nimbase publish <name>",
      "can be merged: nimbase sync",
      "blocked: a folder with this name already exists. Remove it, then run nimbase sync.",
      "new   fresh",
    ])
      expect(output).toContain(line);
    expect(await command(["sync", "--yes"])).toBe(0);
    expect(await fs.readFile(join(root, "both", "local"), "utf8")).toBe("edit");
    expect(await fs.readFile(join(root, "keep", "local"), "utf8")).toBe("edit");
    expect(await fs.stat(join(root, "gone")).catch(() => null)).toBeNull();
    expect(await fs.readlink(join(links, "fresh"))).toBe(join(root, "fresh"));
    expect(output).toContain("5 skills synced.");
    expect(await command(["sync", "--yes"])).toBe(0);
    expect(output).toContain("Nothing to sync.");
    expect(reports).toBe(4);
    await owner.request("skills/keep/state", "PUT", { state: "active" });
    expect(await command(["status"])).toBe(0);
    expect(output).toContain("blocked   keep");
    await update("same");
    expect(await command(["sync", "--yes"])).toBe(0);
    expect(output).toContain("1 skill synced.");
    expect(await fs.readFile(join(root, "same", "SKILL.md"), "utf8")).toContain(
      "Second",
    );
    expect(await command(["status"])).toBe(0);
    expect(output).toContain("changed here   both");
    expect(await fs.readFile(join(root, "both", "SKILL.md"), "utf8")).toContain(
      "Second",
    );
    await fs.writeFile(join(root, "fresh", "edit"), "local");
    const freshDoc = join(root, "fresh", "SKILL.md");
    const editedDoc = (await fs.readFile(freshDoc, "utf8")).replace(
      "First",
      "Laptop",
    );
    await fs.writeFile(freshDoc, editedDoc);
    await update("fresh");
    expect(await command(["sync", "--quiet"])).toBe(0);
    expect(output).toEqual([]);
    expect(await fs.readFile(freshDoc, "utf8")).toBe(editedDoc);
    expect(await command(["publish", "fresh"])).toBe(1);
    expect(output.join(" ")).toContain("SKILL.md");
    expect(await command(["status"])).toBe(0);
    expect(output).toContain(
      "needs a decision   fresh  v0.1.0 → v0.1.1  SKILL.md",
    );
    await fs.rm(join(root, "fresh"), { recursive: true });
    expect(await command(["status"])).toBe(0);
    expect(output.some((s) => s.startsWith("new   fresh"))).toBe(true);
    expect(await command(["sync", "--yes"])).toBe(0);
    expect(
      await fs.readFile(join(links, "fresh", "SKILL.md"), "utf8"),
    ).toContain("Second");
    expect(await command(["publish", "absent"])).toBe(1);
    expect(output).toContain(
      "No skill folder named absent in ~/.agents/skills or ~/.claude/skills.",
    );
    const folder = join(links, "native");
    await fs.mkdir(folder);
    await fs.writeFile(
      join(folder, "SKILL.md"),
      "---\nname: native\ndescription: Guide\n---\nFirst",
    );
    await fs.writeFile(join(folder, ".notes"), "notes");
    await fs.writeFile(join(folder, ".env.test"), "private");
    const legacy = join(root, "legacy");
    await fs.mkdir(legacy);
    await fs.writeFile(
      join(legacy, "SKILL.md"),
      "---\nname: legacy\ndescription: Guide\n---\nFirst",
    );
    await fs.writeFile(join(legacy, "icon"), Buffer.from([0]));
    legacyServer = true;
    expect(await command(["publish", "legacy"])).toBe(0);
    expect(output).toContain(
      "Server does not support binary files yet. Skipped them.",
    );
    legacyServer = false;
    const binary = Buffer.from([0, 255, 128, 13, 10]);
    await fs.writeFile(join(folder, "image"), binary);
    for (let i = 0; i < 5; i++)
      await fs.writeFile(join(folder, "text-" + i), String(i).repeat(1048576));
    const beforePublish = reports;
    expect(await command(["publish", "native"])).toBe(0);
    expect(
      output.filter((s) => s === "Skipped environment files."),
    ).toHaveLength(1);
    expect(reports).toBe(beforePublish + 1);
    expect(
      JSON.parse(
        await fs.readFile(join(home, ".nimbase", "skills.json"), "utf8"),
      ),
    ).toContainEqual(expect.objectContaining({ name: "native", path: folder }));
    expect(await fs.readlink(join(root, "native"))).toBe(folder);
    expect(await command(["status"])).toBe(0);
    expect(output.some((line) => line.includes("native"))).toBe(false);
    await fs.writeFile(join(folder, "image"), Buffer.from([1, 0, 255]));
    expect(await command(["status"])).toBe(0);
    expect(output).toContain("changed here   native");
    await update("native");
    enter.mockImplementationOnce(async () =>
      fs.writeFile(join(folder, "during-sync"), "keep"),
    );
    expect(await command(["sync"])).toBe(0);
    expect(output).toContain("Skipped changed folder native.");
    expect(await fs.readFile(join(folder, "during-sync"), "utf8")).toBe("keep");
    expect(await command(["sync", "--yes"])).toBe(0);
    expect(output).toContain("Skipped changed folder native.");
    expect(await fs.readFile(join(folder, ".env.test"), "utf8")).toBe(
      "private",
    );
    await fs.rm(join(folder, ".env.test"));
    expect(await command(["sync", "--yes"])).toBe(0);
    expect(await fs.readFile(join(folder, "SKILL.md"), "utf8")).toContain(
      "Second",
    );
    expect(await fs.readFile(join(folder, "image"))).toEqual(
      Buffer.from([1, 0, 255]),
    );
    expect(await fs.readFile(join(folder, ".notes"), "utf8")).toBe("notes");
    await fs.writeFile(
      join(links, "blocked", "SKILL.md"),
      "---\nname: blocked\ndescription: Guide\n---\nReplacement",
    );
    await owner.request("skills/blocked/state", "PUT", { state: "archived" });
    expect(await command(["publish", "blocked"])).toBe(1);
    expect(output).toContain("blocked is archived. Restore it first.");
    await owner.request("skills/blocked/state", "PUT", { state: "active" });
    expect(await command(["publish", "blocked"])).toBe(1);
    expect(output).toContain(
      "blocked already exists in the team's registry. Use --force to publish this folder as its next version.",
    );
    expect(
      await command(["publish", "blocked", "--force", "--bump", "major"]),
    ).toBe(0);
    expect(output).toContain("Published blocked v1.0.0.");
    await owner.request("skills/both", "PUT", {
      description: "Guide",
      instructions: "Third",
    });
    expect(await command(["publish", "both"])).toBe(0);
    expect(output).toContain("Published both v0.1.3.");
    expect(await fs.readFile(join(root, "both", "SKILL.md"), "utf8")).toContain(
      "Third",
    );
    expect(
      (await (await owner.request("skills/both")).json()).files,
    ).toContainEqual({ path: "local", content: "edit", executable: false });
    expect(await command(["publish", "both", "--force"])).toBe(0);
    await fs.mkdir(join(root, "local"));
    await fs.writeFile(
      join(root, "local", "SKILL.md"),
      "---\nname: local\ndescription: Guide\n---\nFirst",
    );
    expect(await command(["publish", "local"])).toBe(0);
    expect(output).toContain("Published local v0.1.0.");
    await fs.writeFile(join(root, "local", "extra"), "text");
    expect(await command(["publish", "local", "-m", "Edit"])).toBe(0);
    expect(output).toContain("Published local v0.1.1.");
    expect(await command(["publish", "local"])).toBe(0);
    expect(output).toContain("Nothing changed.");
    if (db.kind !== "pglite") throw Error("Expected PGlite");
    await db.client.$client.exec(`
      update skill_version_file set mode_known = path='extra', executable = path='extra'
      where version_id in (select v.id from skill_version v join skill s on s.id=v.skill_id where s.name='local' and v.number=2)
    `);
    const detail = async () =>
      await (await owner.request("skills/local")).json();
    const original = await detail();
    const unchanged = await owner.request("skills/local/files", "PUT", {
      files: original.files.map(
        (f: { path: string; executable?: boolean }) => ({
          ...f,
          executable: f.executable ?? false,
        }),
      ),
      message: "Publish unchanged files",
    });
    expect(await unchanged.json()).toMatchObject({ version: 2 });
    expect(await command(["publish", "local"])).toBe(0);
    expect(output).toContain("Nothing changed.");
    expect(
      (await fs.stat(join(root, "local", "extra"))).mode & 0o100,
    ).toBeTruthy();
    await fs.chmod(join(root, "local", "SKILL.md"), 0o755);
    const recordsBeforeUpgrade = JSON.parse(await fs.readFile(index, "utf8"));
    const legacyRecord = recordsBeforeUpgrade.find(
      (r: { name: string }) => r.name === "local",
    );
    delete legacyRecord.modeAware;
    legacyRecord.hash = hash(
      await readFiles(join(root, "local")),
      false,
      process.platform,
      true,
    );
    await fs.writeFile(index, JSON.stringify(recordsBeforeUpgrade));
    await command(["status"]);
    expect(
      JSON.parse(await fs.readFile(index, "utf8")).find(
        (r: { name: string }) => r.name === "local",
      ).hash,
    ).toBe(hash(await readFiles(join(root, "local"))));
    await fs.chmod(join(root, "local", "SKILL.md"), 0o644);
    await fs.writeFile(join(root, "local", "extra"), "updated");
    expect(await command(["publish", "local"])).toBe(0);
    const changed = await detail();
    expect(changed.version).toBe(3);
    expect(
      changed.files.find((f: { path: string }) => f.path === "extra")
        .executable,
    ).toBe(true);
    expect(
      changed.files.find((f: { path: string }) => f.path === "SKILL.md")
        .executable,
    ).toBeUndefined();
    await fs.chmod(join(root, "local", "extra"), 0o644);
    expect(await command(["publish", "local"])).toBe(0);
    expect(
      (await detail()).files.find((f: { path: string }) => f.path === "extra")
        .executable,
    ).toBe(false);
    expect((await fs.stat(join(root, "local", "extra"))).mode & 0o111).toBe(0);
    await create("unsafe");
    unsafe = true;
    expect(await command(["sync", "--yes"])).toBe(1);
    expect(output.join(" ")).toContain("Unsafe skill file path");
    expect(await fs.stat(join(root, "escape")).catch(() => null)).toBeNull();
    const reader = await person("Reed", "reed@ridge.example");
    await db.client
      .insert(membership)
      .values({ workspaceId: ws.id, userId: reader.userId, role: "member" });
    await owner.request("skills/local/access", "PUT", {
      grants: [{ kind: "workspace", level: "use" }],
    });
    await fs.writeFile(
      authPath,
      JSON.stringify({ ...auth, address: "https://other.example" }),
    );
    expect(await login()).toBe(0);
    expect(output[0]).toMatch(/Opening your browser/);
    await fs.writeFile(
      authPath,
      JSON.stringify({ ...auth, expiry: 0, refreshToken: "invalid" }),
    );
    cookie = reader.cookie;
    expect(await login()).toBe(0);
    expect(output[0]).toMatch(/Opening your browser/);
    expect(await command(["publish", "local"])).toBe(1);
    expect(await command(["logout"])).toBe(0);
    expect(await command(["status"])).toBe(1);
    expect(await fs.stat(join(root, "local"))).toBeTruthy();
  } finally {
    await fs.rm(home, { recursive: true, force: true });
  }
}, 30000);

test.each([
  "authorization_endpoint",
  "registration_endpoint",
  "token_endpoint",
])("rejects foreign %s before registration", async (key) => {
  const address = "http://localhost:5173";
  const send = vi.fn(async () =>
    Response.json({
      authorization_endpoint: address + "/authorize",
      registration_endpoint: address + "/register",
      token_endpoint: address + "/token",
      [key]: "https://foreign.example/endpoint",
    }),
  );
  const open = vi.fn();
  await expect(login(address, send, open, vi.fn())).rejects.toThrow(
    "Invalid sign-in endpoint.",
  );
  expect(send).toHaveBeenCalledTimes(1);
  expect(open).not.toHaveBeenCalled();
});

test("runs connector commands from the live tool schemas", async () => {
  const address = "http://localhost:5173";
  const owner = await person("Fern", "fern@ridge.example");
  await owner.request("workspaces", "POST", { name: "Grove" });
  const home = await fs.mkdtemp(join(tmpdir(), "nimbase-"));
  const methods: string[] = [];
  const send: typeof fetch = async (url, init) => {
    const req = new Request(url, init);
    if (new URL(req.url).pathname === "/mcp")
      methods.push((await req.clone().json()).method);
    return app.fetch(req);
  };
  const write = vi.fn(),
    error = vi.fn();
  const command = (...args: string[]) => {
    write.mockClear();
    error.mockClear();
    methods.length = 0;
    return run(args, { home, env: {}, fetch: send, write, error });
  };
  try {
    expect(await command("find-skills")).toBe(1);
    expect(error).toHaveBeenCalledWith("Sign in first with nimbase login.");
    const callback = "http://127.0.0.1:9876/callback";
    const post = async (path: string, body: unknown) =>
      (
        await app.request(path, {
          method: "POST",
          headers: {
            cookie: owner.cookie,
            origin: address,
            "content-type": "application/json",
          },
          body: JSON.stringify(body),
        })
      ).json();
    const metadata = await (
      await app.request("/.well-known/oauth-authorization-server/api/auth")
    ).json();
    const client = await post(metadata.registration_endpoint, {
      client_name: "Nimbase CLI",
      redirect_uris: [callback],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    });
    const verifier = randomBytes(32).toString("base64url");
    const url = new URL(metadata.authorization_endpoint);
    url.search = new URLSearchParams({
      client_id: client.client_id,
      redirect_uri: callback,
      response_type: "code",
      resource: address + "/mcp",
      scope: "offline_access",
      state: "test",
      code_challenge_method: "S256",
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    }).toString();
    const start = await send(url, {
      headers: { cookie: owner.cookie, accept: "text/html" },
    });
    const decision = await post("/api/auth/oauth2/consent", {
      oauth_query: new URL(
        start.headers.get("location")!,
        address,
      ).search.slice(1),
      accept: true,
    });
    const auth = await exchange(
      send,
      {
        address,
        clientId: client.client_id,
        accessToken: "",
        refreshToken: "",
        expiry: 0,
        tokenEndpoint: metadata.token_endpoint,
      },
      {
        grant_type: "authorization_code",
        code_verifier: verifier,
        redirect_uri: callback,
        code: new URL(decision.url).searchParams.get("code")!,
      },
    );
    await fs.mkdir(join(home, ".nimbase"));
    await fs.writeFile(
      join(home, ".nimbase", "auth.json"),
      JSON.stringify(auth),
    );
    const direct = async (method: string, params: unknown) =>
      (
        await (
          await send(address + "/mcp", {
            method: "POST",
            headers: {
              authorization: "Bearer " + auth.accessToken,
              accept: "application/json, text/event-stream",
              "content-type": "application/json",
            },
            body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
          })
        ).json()
      ).result;
    const { tools } = await direct("tools/list", {});
    const names = operations.map((o) => o.name);
    expect(names).toEqual(
      expect.arrayContaining([
        "list_stack_repos",
        "add_stack_to_repos",
        "update_stack_repos",
        "resolve_repo_edit",
      ]),
    );
    expect(new Set(names).size).toBe(names.length);
    expect(tools.map((t: { name: string }) => t.name)).toEqual(names);
    expect(await command("commands")).toBe(0);
    const lines = write.mock.calls.map(([line]) => line);
    for (const tool of tools) {
      const name = tool.name.replaceAll("_", "-");
      expect(lines).toContain(name + "  " + tool.description);
      expect(await command(name, "--help")).toBe(0);
      for (const key of Object.keys(tool.inputSchema.properties ?? {}))
        expect(write.mock.calls[0][0]).toContain(
          "--" + key.replaceAll("_", "-"),
        );
    }
    const file = join(home, "notes");
    await fs.writeFile(file, "Follow the trail.");
    const flags = [
      "--name",
      "trail",
      "--description",
      "Trail guide",
      "--instructions",
      "@" + file,
      "--message",
      "First",
    ];
    expect(await command("save-skill", ...flags)).toBe(0);
    expect(methods).toEqual(["tools/list", "tools/call"]);
    expect(await command("skill-history", "--name", "trail")).toBe(0);
    expect(write.mock.calls[0][0]).toContain("v0.1.0 · First");
    const expected = await direct("tools/call", {
      name: "find_skills",
      arguments: { query: "trail" },
    });
    for (const alias of ["find-skills", "find_skills"]) {
      expect(await command(alias, "--query", "trail")).toBe(0);
      expect(write).toHaveBeenCalledWith(expected.content[0].text);
    }
    const json = join(home, "input.json");
    await fs.writeFile(
      json,
      JSON.stringify({
        name: "trail",
        description: "Old",
        instructions: "Second",
        message: "Second",
        files: ["a", "b"].map((path) => ({ path, content: path })),
      }),
    );
    expect(
      await command(
        "save-skill",
        "--description",
        "Updated",
        "--bump",
        "minor",
        "--json",
        "@" + json,
      ),
    ).toBe(0);
    expect(await command("find-skills", "--query", "Updated")).toBe(0);
    expect(write.mock.calls[0][0]).toContain("trail · Updated");
    expect(
      await command(
        "save-skill",
        ...flags,
        "--delete-files",
        "a",
        "--delete-files",
        "b",
      ),
    ).toBe(0);
    expect(await command("use-skill", "--name", "trail")).toBe(0);
    expect(write).toHaveBeenCalledWith(
      "Nimbase skill: trail · v0.2.1\n\nFollow the trail.",
    );
    expect(
      await command("restore-skill", "--name", "trail", "--version", "v0.1.0"),
    ).toBe(0);
    for (const [args, flag] of [
      [["use-skill"], "--name"],
      [["find-skills", "--bad"], "--bad"],
    ] as const) {
      expect(await command(...args)).toBe(1);
      expect(error.mock.calls[0][0]).toContain(flag);
      expect(methods).toEqual(["tools/list"]);
    }
    expect(await command("absent")).toBe(1);
    expect(error).toHaveBeenCalledWith(
      "Unknown command: absent. Run nimbase commands.",
    );
    expect(await command("use-skill", "--name", "absent")).toBe(1);
    expect(error.mock.calls[0][0]).toMatch(/not found/i);
    expect(write).not.toHaveBeenCalled();
  } finally {
    await fs.rm(home, { recursive: true, force: true });
  }
});

test("plans and imports user skills and manages their original folders", async () => {
  const home = await fs.mkdtemp(join(tmpdir(), "nimbase-import-"));
  const config = join(home, ".nimbase"),
    index = join(config, "skills.json");
  const file = (content: string) => [{ path: "SKILL.md", content }];
  const markdown = (n: string, body = "same") =>
    `---\nname: ${n}\ndescription: A guide.\n---\n${body}`;
  const registry = new Map([
    ["adopt", { version: 2, files: file(markdown("adopt")) }],
  ]);
  const syncReports: (string | undefined)[] = [];
  const puts: string[] = [],
    progress: {
      found: number;
      imported: number;
      done: boolean;
      folders: string[];
    }[] = [];
  const output: string[] = [];
  const command = (...args: string[]) =>
    run(args, {
      home,
      env: {},
      terminal: false,
      write: (s) => output.push(s),
      error: (s) => output.push(s),
      fetch: async (input, init) => {
        const path = new URL(String(input)).pathname;
        if (path === "/token")
          return Response.json({
            access_token: "fresh",
            refresh_token: "rotated",
            expires_in: 3600,
          });
        if (path === "/api/sync") {
          syncReports.push(init?.method);
          return new Response(null, { status: 204 });
        }
        if (path === "/api/import") {
          progress.push(JSON.parse(String(init?.body)));
          return new Response(null, { status: 503 });
        }
        if (path === "/api/skills")
          return Response.json(
            [...registry].map(([name, { version }]) => ({ name, version })),
          );
        const n = path.split("/")[3];
        if (init?.method === "PUT") {
          const body = JSON.parse(String(init.body));
          puts.push(n);
          if (n === "changing")
            await fs.writeFile(
              join(home, ".claude", "skills", n, "SKILL.md"),
              markdown(n, "local edit"),
            );
          if (n === "clash")
            return Response.json({ message: "taken" }, { status: 409 });
          if (body.createOnly)
            expect(body.message).toBe("Import from this laptop");
          registry.set(n, {
            version: (registry.get(n)?.version ?? 0) + 1,
            files: body.files,
          });
        }
        return Response.json(registry.get(n));
      },
    });
  async function folder(agent: string, n: string, content = "same") {
    const path = join(home, "." + agent, "skills", n);
    await fs.mkdir(path, { recursive: true });
    await fs.writeFile(join(path, "SKILL.md"), markdown(n, content));
    return path;
  }
  try {
    await fs.mkdir(config);
    await fs.writeFile(
      join(config, "auth.json"),
      JSON.stringify({
        address: "http://registry.example",
        tokenEndpoint: "http://registry.example/token",
        refreshToken: "old",
        expiry: 0,
      }),
    );
    expect(await command("import", "--yes")).toBe(0);
    expect(syncReports.splice(0)).toEqual(["PUT"]);
    const guide = await folder("agents", "guide");
    await folder("claude", "guide");
    const external = join(home, "external");
    await fs.mkdir(external);
    await fs.writeFile(join(external, "SKILL.md"), markdown("alias"));
    await fs.symlink(external, join(home, ".claude", "skills", "alias"));
    const adopt = await folder("codex", "adopt");
    await fs.chmod(join(adopt, "SKILL.md"), 0o755);
    const paired = (n: string) =>
      ["agents", "claude"].map((agent) => join(home, "." + agent, "skills", n));
    for (const copy of paired("adopt")) await fs.symlink(adopt, copy);
    await folder("cursor", "clash");
    await folder("agents", "different");
    await folder("claude", "different", "other");
    await folder("cursor", "later");
    await folder("agents", "omit");
    expect(await command("import", "--dry-run")).toBe(0);
    expect(
      JSON.parse(await fs.readFile(join(config, "auth.json"), "utf8")),
    ).toMatchObject({ refreshToken: "rotated", accessToken: "fresh" });
    expect((await fs.lstat(paired("guide")[1])).isDirectory()).toBe(true);
    expect(progress.at(-1)).toMatchObject({
      found: 7,
      imported: 0,
      done: false,
      folders: [
        "~/.agents/skills",
        "~/.claude/skills",
        "~/.codex/skills",
        "~/.cursor/skills",
      ],
    });
    expect(output.join("\n")).toContain("copies differ");
    expect(puts).toEqual([]);
    expect(syncReports).toEqual([]);
    expect(await fs.readdir(config)).toEqual(["auth.json"]);
    expect(await command("import", "--only", "unknown")).toBe(1);
    expect(await command("import")).toBe(1);
    expect(output.at(-1)).toBe("Rerun with --yes to import.");
    expect(
      await command(
        "import",
        "--yes",
        "--only",
        "guide,alias,adopt,clash,later",
      ),
    ).toBe(0);
    expect(syncReports).toEqual(["PUT"]);
    expect(puts).toEqual(["alias", "clash", "guide", "later"]);
    expect(output).toContain("name taken   clash");
    expect(progress.at(-1)).toMatchObject({ imported: 4, done: true });
    expect(JSON.parse(await fs.readFile(index, "utf8"))).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "guide", path: guide }),
        expect.objectContaining({ name: "adopt", version: 2, path: adopt }),
      ]),
    );
    expect(await fs.readlink(join(home, ".agents", "skills", "alias"))).toBe(
      join(home, ".claude", "skills", "alias"),
    );
    for (const copy of paired("adopt"))
      expect(await fs.readlink(copy)).toBe(adopt);
    expect(
      JSON.parse(await fs.readFile(index, "utf8")).find(
        (r: { name: string }) => r.name === "adopt",
      ),
    ).not.toHaveProperty("alias");
    expect(await fs.readlink(paired("guide")[1])).toBe(guide);
    expect(
      await fs.readFile(join(paired("different")[1], "SKILL.md"), "utf8"),
    ).toBe(markdown("different", "other"));
    expect(await command("status")).toBe(0);
    expect(output).toContain("4 up to date.");
    registry.set("guide", { version: 2, files: file("changed guide") });
    registry.set("adopt", { version: 3, files: file("updated") });
    expect(await command("sync", "--yes")).toBe(0);
    expect(
      await fs.readFile(join(paired("guide")[1], "SKILL.md"), "utf8"),
    ).toBe("changed guide");
    registry.delete("guide");
    const skill = join(adopt, "SKILL.md");
    expect(await fs.readFile(skill, "utf8")).toBe("updated");
    await fs.writeFile(skill, "edit");
    registry.set("adopt", { version: 4, files: file("team") });
    expect(await command("sync", "--yes")).toBe(0);
    expect(await fs.readFile(skill, "utf8")).toBe("edit");
    expect(await command("publish", "adopt", "--force")).toBe(0);
    expect(registry.get("adopt")?.files).toEqual(
      file("---\nname: adopt\ndescription: edit\n---\nedit"),
    );
    expect(output).toContain("adopt · Added front matter");
    await fs.writeFile(skill, "keep");
    registry.delete("adopt");
    expect(await command("sync", "--yes")).toBe(0);
    expect(await fs.readFile(skill, "utf8")).toBe("keep");
    for (const copy of paired("guide"))
      await expect(fs.lstat(copy)).rejects.toMatchObject({ code: "ENOENT" });
    await folder("agents", "changing");
    const editing = await folder("claude", "changing");
    expect(
      await command("import", "--yes", "--only", "different,changing"),
    ).toBe(0);
    expect((await fs.lstat(editing)).isDirectory()).toBe(true);
    expect(await fs.readFile(join(editing, "SKILL.md"), "utf8")).toBe(
      markdown("changing", "local edit"),
    );
    expect(puts).not.toContain("different");
    expect(
      await fs.readFile(join(paired("different")[0], "SKILL.md"), "utf8"),
    ).toBe(markdown("different"));
    expect(
      await fs.readFile(join(paired("different")[1], "SKILL.md"), "utf8"),
    ).toBe(markdown("different", "other"));
    const canonical = await folder("codex", "copies");
    await fs.symlink(canonical, join(home, ".cursor", "skills", "copies"));
    for (const agent of ["agents", "claude"]) await folder(agent, "copies");
    expect(await command("import", "--only", "copies", "--yes")).toBe(0);
    for (const copy of paired("copies"))
      expect(await fs.readlink(copy)).toBe(canonical);
    registry.delete("copies");
    expect(await command("sync", "--yes")).toBe(0);
    for (const copy of paired("copies"))
      await expect(fs.lstat(copy)).rejects.toMatchObject({ code: "ENOENT" });
    for (const [n, content, reason] of [
      ["missing", "", "Start SKILL.md with YAML front matter."],
      [
        "large",
        "---\nname: large\ndescription: " + "é".repeat(4100) + "\n---\n",
        "Keep front matter within 8 KB.",
      ],
    ]) {
      const path = await folder("cursor", n);
      await fs.writeFile(join(path, "SKILL.md"), content);
      expect(await command("import", "--dry-run", "--only", n)).toBe(0);
      expect(output).toContain("skipped   " + n + "   " + reason);
    }
    await folder("agents", "link-failure");
    const copy = await folder("claude", "link-failure");
    vi.mocked(fs.symlink).mockRejectedValueOnce(new Error("EPERM"));
    expect(await command("import", "--yes", "--only", "link-failure")).toBe(0);
    expect(output).toContain(
      "imported   link-failure   copy in ~/.claude/skills/link-failure could not be linked: EPERM",
    );
    expect(progress.at(-1)).toMatchObject({ imported: 1, done: true });
    expect(await fs.readFile(join(copy, "SKILL.md"), "utf8")).toBe(
      markdown("link-failure"),
    );
    await folder("agents", "untracked");
    vi.mocked(fs.rename).mockRejectedValueOnce(new Error("record save failed"));
    await folder("agents", "will-import");
    expect(
      await command(
        "import",
        "--yes",
        "--only",
        "untracked,will-import",
        "--json",
      ),
    ).toBe(1);
    expect(JSON.parse(output.at(-1)!).error.data).toEqual([
      { name: "untracked", state: "failed" },
      { name: "will-import", state: "imported" },
    ]);
    expect(registry.has("untracked")).toBe(true);
    expect(output).toContain(
      "failed   untracked   Uploaded but not tracked on this laptop: record save failed",
    );
    expect(progress.at(-1)).toMatchObject({ imported: 1, done: true });
    expect(await fs.readFile(index, "utf8")).not.toContain("untracked");
  } finally {
    await fs.rm(home, { recursive: true, force: true });
  }
});

test("session hooks merge safely in installed agents' settings", async () => {
  const home = await fs.mkdtemp(join(tmpdir(), "nimbase-hooks-"));
  const output: string[] = [];
  const runLocal = (...args: string[]) => {
    output.length = 0;
    return run(args, {
      home,
      env: {},
      write: (s) => output.push(s),
      error: (s) => output.push(s),
    });
  };
  try {
    expect(await runLocal("auto-sync")).toBe(0);
    expect(output).toEqual(["No coding agents installed."]);
    expect(await fs.readdir(home)).toEqual([]);
    for (const [dir, file, event] of [
      [".claude", "settings.json", "SessionStart"],
      [".codex", "hooks.json", "SessionStart"],
      [".cursor", "hooks.json", "sessionStart"],
    ]) {
      const folder = join(home, dir),
        path = join(folder, file);
      await fs.mkdir(folder);
      const other =
        dir === ".cursor"
          ? { command: "echo hello" }
          : {
              matcher: "startup",
              hooks: [{ type: "command", command: "echo hello" }],
            };
      const config = {
        ...(dir === ".cursor" ? { version: 1 } : {}),
        theme: "dark",
        hooks: {
          [event]: [other],
          [dir === ".cursor" ? "stop" : "Stop"]: [other],
        },
      };
      await fs.writeFile(path, JSON.stringify(config), { mode: 0o640 });
      expect(await runLocal("auto-sync")).toBe(0);
      expect(output.join(" ")).toContain("nimbase login");
      if (dir === ".codex") expect(output.join(" ")).toContain("/hooks");
      const installed = await fs.readFile(path, "utf8");
      const h = { command: "npx -y nimbase@latest sync --quiet" };
      expect(JSON.parse(installed).hooks[event]).toEqual([
        other,
        dir === ".cursor"
          ? h
          : {
              matcher: "startup|resume",
              hooks: [{ type: "command", ...h, async: true }],
            },
      ]);
      expect((await fs.stat(path)).mode & 511).toBe(0o640);
      await runLocal("auto-sync");
      expect(await fs.readFile(path, "utf8")).toBe(installed);
      await runLocal("status");
      expect(output[0]).toContain("Automatic sync: on for");
      await runLocal("auto-sync", "--off");
      expect(JSON.parse(await fs.readFile(path, "utf8"))).toEqual(config);
      for (const bad of [
        "{",
        "null",
        '{"hooks":[]}',
        JSON.stringify({ hooks: { [event]: {} } }),
      ]) {
        await fs.writeFile(path, bad);
        await runLocal("auto-sync");
        expect(output.join(" ")).toContain("skipped");
        expect(await fs.readFile(path, "utf8")).toBe(bad);
      }
      await fs.rm(path);
      await runLocal("auto-sync", "--off");
      expect(await fs.readdir(folder)).toEqual([]);
      await runLocal("auto-sync");
      expect(await fs.readFile(path, "utf8")).toContain(h.command);
      await runLocal("auto-sync", "--off");
      expect(JSON.parse(await fs.readFile(path, "utf8"))).toEqual(
        dir === ".claude"
          ? {}
          : dir === ".cursor"
            ? { version: 1, hooks: {} }
            : { hooks: {} },
      );
      if (dir === ".claude") {
        const original = JSON.stringify({ theme: "dark" }, null, 2) + "\n";
        await fs.writeFile(path, original);
        await runLocal("auto-sync");
        await runLocal("auto-sync", "--off");
        expect(await fs.readFile(path, "utf8")).toBe(original);
      }
      await fs.rm(folder, { recursive: true });
    }
  } finally {
    await fs.rm(home, { recursive: true, force: true });
  }
});

test("quiet sync reports success silently and surfaces local failures", async () => {
  const home = await fs.mkdtemp(join(tmpdir(), "nimbase-quiet-"));
  const write = vi.fn(),
    error = vi.fn(),
    enter = vi.fn();
  const send = vi.fn<typeof fetch>();
  const sync = () =>
    run(["sync", "--quiet"], {
      home,
      env: {},
      terminal: false,
      write,
      error,
      enter,
      fetch: send,
    });
  try {
    expect(await sync()).toBe(0);
    await fs.mkdir(join(home, ".nimbase"));
    await fs.writeFile(
      join(home, ".nimbase/auth.json"),
      JSON.stringify({
        address: "https://registry.example",
        expiry: Date.now() + 60000,
      }),
    );
    send.mockRejectedValueOnce(new TypeError("offline"));
    expect(await sync()).toBe(0);
    send
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(
        Response.json({ error: "expired" }, { status: 400 }),
      );
    expect(await sync()).toBe(0);
    const list = [{ name: "sample", version: 1 }],
      files = [{ path: "SKILL.md", content: "original" }];
    send
      .mockResolvedValueOnce(Response.json(list))
      .mockResolvedValueOnce(Response.json({ version: 1, files }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    expect(await sync()).toBe(0);
    expect(send.mock.lastCall).toEqual([
      "https://registry.example/api/sync",
      expect.objectContaining({ method: "PUT" }),
    ]);
    const file = join(home, ".agents/skills/sample/SKILL.md");
    expect(await fs.readFile(file, "utf8")).toBe("original");
    await fs.writeFile(file, "edit");
    send
      .mockResolvedValueOnce(Response.json([{ name: "sample", version: 2 }]))
      .mockResolvedValueOnce(
        Response.json({
          version: 2,
          files: [...files, { path: "notes", content: "team" }],
        }),
      )
      .mockResolvedValueOnce(Response.json({ files }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    expect(await sync()).toBe(0);
    expect(await fs.readFile(file, "utf8")).toBe("edit");
    expect(await fs.readFile(join(file, "../notes"), "utf8")).toBe("team");
    expect(write).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    expect(enter).not.toHaveBeenCalled();
    await fs.writeFile(join(home, ".nimbase/skills.json"), "{");
    expect(await sync()).toBe(1);
    expect(error).toHaveBeenCalledWith(expect.any(String));
  } finally {
    await fs.rm(home, { recursive: true, force: true });
  }
});

test("CLI installs and imports executable files", async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "skill-mode-"));
  try {
    const mask = process.umask(0o077);
    try {
      await writeFolder(root, [
        { path: "scripts/start", content: "run", executable: true },
      ]);
    } finally {
      process.umask(mask);
    }
    const windows = await readFiles(root, false, undefined, undefined, "win32");
    expect(windows[0].executable).toBeUndefined();
    expect(hash(windows, false, "win32")).toBe(
      hash([{ ...windows[0], executable: true }], false, "win32"),
    );
    expect((await fs.stat(join(root, "scripts/start"))).mode & 0o777).toBe(
      0o700,
    );
    expect(await readFiles(root)).toEqual([
      { path: "scripts/start", content: "run", executable: true },
    ]);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test.each(["workspace", "stack", "oauth"])(
  "resolves, locks and verifies project skill copies with %s credentials",
  async (scope) => {
    const owner = await person("Fern", scope + "@pins.example");
    await owner.request("workspaces", "POST", { name: "Grove" });
    const send: typeof fetch = async (input, init) =>
      app.fetch(new Request(input, init));

    const output: string[] = [];
    const home = await fs.mkdtemp(join(tmpdir(), "nimbase-project-"));
    const update = (n: string) =>
      owner.request("skills/" + n, "PUT", {
        description: "Guide",
        instructions: "Second",
      });
    try {
      const bytes = new Uint8Array([0, 255, 3]);
      const digest = createHash("sha256").update(bytes).digest("hex");
      await owner.request("blobs/prepare", "POST", [
        { hash: digest, size: bytes.length },
      ]);
      await app.request("/api/blobs/" + digest, {
        method: "PUT",
        body: bytes,
        headers: { cookie: owner.cookie },
      });
      expect(
        (
          await owner.request("skills/keep/files", "PUT", {
            files: [
              {
                path: "SKILL.md",
                content: "---\nname: keep\ndescription: Guide\n---\nFirst",
              },
            ],
            attachments: [
              { path: "icon.bin", hash: digest, size: bytes.length },
            ],
            message: "Add icon",
          })
        ).status,
      ).toBe(200);
      for (const name of ["same", "both", "update"])
        await owner.request("skills", "POST", {
          name,
          description: "Guide",
          instructions: "First",
        });
      const names = ["keep", "same", "both", "update"];
      await owner.request("stacks", "POST", {
        name: "kit",
        description: "Guides",
      });
      await owner.request("stacks/kit", "PUT", { skills: names });
      if (scope === "workspace") {
        for (const path of [...names.map((n) => "skills/" + n), "stacks/kit"])
          await owner.request(path + "/access", "PUT", {
            grants: [{ kind: "workspace", level: "use" }],
          });
      }
      const issued =
        scope === "oauth"
          ? null
          : await (
              await owner.request("access-tokens", "POST", {
                name: "Fixture",
                stack: scope === "stack" ? "kit" : null,
              })
            ).json();
      const access =
        scope === "oauth"
          ? (await connection(send, owner.cookie, "Nimbase CLI")).token
          : issued.value;
      const checkout = join(home, "checkout");
      await fs.mkdir(checkout);
      const requests: string[] = [];
      const projectCommand = (...args: string[]) => {
        output.length = 0;
        return run([...args, "--json"], {
          cwd: () => checkout,
          home,
          env: {
            NIMBASE_TOKEN: access,
            NIMBASE_URL: "http://localhost:5173",
            NIMBASE_HOME: join(home, "unused"),
          },
          fetch: async (input, init) => {
            requests.push(String(input));
            return send(input, init);
          },
          write: (s) => output.push(s),
          error: (s) => output.push(s),
        });
      };
      expect(
        await projectCommand("add", "same", "keep@0.1.0", "--target", "copies"),
        output.join(" "),
      ).toBe(0);
      expect(JSON.parse(output[0]).ok).toBe(true);
      const lockPath = join(checkout, "nimbase.lock"),
        manifestPath = join(checkout, "nimbase.json");
      const locked = await fs.readFile(lockPath, "utf8"),
        manifestText = await fs.readFile(manifestPath, "utf8");
      expect(manifestText).toBe(
        JSON.stringify(
          {
            targets: [".claude/skills", "copies"],
            skills: { keep: "0.1.0", same: "latest" },
          },
          null,
          2,
        ) + "\n",
      );
      const lockedData = JSON.parse(locked);
      expect(locked).toBe(JSON.stringify(lockedData, null, 2) + "\n");
      expect(Object.keys(lockedData.skills)).toEqual(["keep", "same"]);
      await fs.writeFile(
        manifestPath,
        JSON.stringify({ ...JSON.parse(manifestText), unexpected: 1 }),
      );
      expect(await projectCommand("install")).toBe(1);
      expect(JSON.parse(output[0]).error.message).toContain("unexpected");
      await fs.writeFile(manifestPath, manifestText);
      expect(lockedData.skills.keep.hash).toMatch(/^sha256-[a-f0-9]{64}$/);
      requests.length = 0;
      expect(await projectCommand("install", "--frozen")).toBe(0);
      expect(requests).toEqual(["http://localhost:5173/api/skills?locked=1"]);
      await fs.rm(join(checkout, "copies"), { recursive: true });
      expect(await projectCommand("install", "--frozen")).toBe(0);
      const edited = join(checkout, "copies", "same", "extra");
      await fs.writeFile(edited, "edited");
      expect(await projectCommand("install", "--frozen")).toBe(3);
      expect(await projectCommand("remove", "same")).toBe(1);
      expect(await fs.readFile(edited, "utf8")).toBe("edited");
      expect(await projectCommand("install", "--force")).toBe(0);
      await fs.unlink(lockPath);
      expect(await projectCommand("install", "--frozen")).toBe(3);
      await fs.writeFile(
        lockPath,
        JSON.stringify({
          ...lockedData,
          skills: { keep: lockedData.skills.keep },
        }),
      );
      expect(await projectCommand("install", "--frozen")).toBe(3);
      await fs.writeFile(
        lockPath,
        locked.replace(lockedData.skills.keep.hash, "sha256-" + "0".repeat(64)),
      );
      await fs.rm(join(checkout, "copies", "keep"), { recursive: true });
      expect(await projectCommand("install", "--force")).toBe(1);
      expect(JSON.parse(output[0]).error.message).toContain("hash mismatch");
      await fs.writeFile(lockPath, locked);
      expect(await projectCommand("add", "../escape")).toBe(1);
      expect(await projectCommand("add", "same", "--target", "../escape")).toBe(
        1,
      );
      await fs.symlink(
        join(checkout, "copies"),
        join(checkout, "linked"),
        "dir",
      );
      expect(await projectCommand("add", "same", "--target", "linked")).toBe(1);
      expect(await fs.stat(join(home, "unused")).catch(() => null)).toBeNull();
      await owner.request("skills/keep/state", "PUT", { state: "archived" });
      await owner.request("skills/same/state", "PUT", {
        state: "deprecated",
        reason: "Replaced",
        replacement: "update",
      });
      await update("both");
      await update("update");
      await fs.writeFile(
        manifestPath,
        manifestText.replace('"keep": "0.1.0"', '"keep": "latest"'),
      );
      expect(await projectCommand("update", "keep")).toBe(1);
      expect(output[0]).toContain("archived");
      await fs.writeFile(manifestPath, manifestText);
      await fs.writeFile(
        lockPath,
        JSON.stringify({
          ...lockedData,
          skills: {
            ...lockedData.skills,
            same: { ...lockedData.skills.same, version: "9.9.9" },
          },
        }),
      );
      expect(await projectCommand("install", "--frozen")).toBe(0);
      await fs.writeFile(lockPath, locked);
      expect(await projectCommand("add", "keep")).toBe(1);
      expect(await projectCommand("install", "--frozen")).toBe(0);
      expect(output[0]).toContain("archived");
      await fs.rm(join(checkout, "copies", "keep"), {
        recursive: true,
        force: true,
      });
      expect(await projectCommand("install", "--frozen")).toBe(0);
      expect(
        await fs.readFile(join(checkout, "copies", "keep", "icon.bin")),
      ).toEqual(Buffer.from(bytes));
      expect(output[0]).toContain("Use update instead");
      expect(await projectCommand("add", "missing")).toBe(1);
      expect(await projectCommand("add", "same@9.9.9")).toBe(1);
      expect(JSON.parse(output[0]).error.message).toContain("same@9.9.9");
      expect(await projectCommand("add", "update@0.1.0", "both@0.1.0")).toBe(0);
      expect(await projectCommand("outdated")).toBe(0);
      expect(output[0]).toContain("both");
      expect(await projectCommand("add", "update@latest")).toBe(0);
      await owner.request("skills/update", "PUT", {
        description: "Guide",
        instructions: "Third",
      });
      expect(await projectCommand("outdated")).toBe(3);
      const editedUpdate = join(checkout, "copies", "update", "SKILL.md");
      await fs.writeFile(editedUpdate, "local edit");
      expect(await projectCommand("update")).toBe(1);
      expect(await fs.readFile(editedUpdate, "utf8")).toBe("local edit");
      expect(await projectCommand("update", "--force")).toBe(0);
      const updated = JSON.parse(await fs.readFile(lockPath, "utf8"));
      expect(updated.skills.both.version).toBe("0.1.0");
      expect(updated.skills.update.version).toBe("0.1.2");
      expect(await projectCommand("remove", "both")).toBe(0);
      await owner.request("stacks/kit", "PUT", { skills: ["same", "both"] });
      expect(await projectCommand("add", "--stack", "kit")).toBe(0);
      expect(
        JSON.parse(await fs.readFile(manifestPath, "utf8")).skills.both,
      ).toBe("latest");
      const homeCopy = join(home, "other", "SKILL.md");
      await fs.mkdir(dirname(homeCopy));
      await fs.writeFile(homeCopy, "Home copy");
      const content = await fs.readFile(homeCopy, "utf8");
      await fs.rm(join(checkout, "copies", "same"), { recursive: true });
      await fs.symlink(
        dirname(homeCopy),
        join(checkout, "copies", "same"),
        "dir",
      );
      expect(await projectCommand("remove", "same", "--force")).toBe(1);
      expect(await fs.readFile(homeCopy, "utf8")).toBe(content);
      if (issued) {
        await owner.request("access-tokens/" + issued.id, "DELETE");
        expect(await projectCommand("outdated")).toBe(1);
        expect(JSON.parse(output[0]).error).toMatchObject({
          code: "auth",
          message: "NIMBASE_TOKEN was rejected.",
        });
      }
    } finally {
      await fs.rm(home, { force: true, recursive: true });
    }
  },
);

test("rolls back a project when its lock rename fails", async () => {
  const home = await fs.mkdtemp(join(tmpdir(), "project-repair-"));
  const root = join(home, "checkout");
  await fs.mkdir(root);
  try {
    const invoke = (...args: string[]) =>
      run(args, {
        cwd: () => root,
        home,
        env: { NIMBASE_TOKEN: "example" },
        write: () => {},
        error: () => {},
        fetch: async (input) =>
          new URL(String(input)).pathname === "/api/skills"
            ? Response.json([{ name: "fern", semver: "1.0.0" }])
            : Response.json({
                files: [{ path: "SKILL.md", content: "Guide" }],
                attachments: [],
              }),
      });
    const original = await vi.importActual<typeof fs>("node:fs/promises");
    vi.mocked(fs.rename).mockImplementation(async (from, to) => {
      if (to === join(root, "nimbase.lock")) throw Error("Interrupted");
      return original.rename(from, to);
    });
    expect(await invoke("add", "fern")).toBe(1);
    vi.mocked(fs.rename).mockImplementation(original.rename);
    for (const file of ["nimbase.json", "nimbase.lock", ".claude/skills/fern"])
      await expect(fs.stat(join(root, file))).rejects.toMatchObject({
        code: "ENOENT",
      });
    expect(await invoke("add", "fern")).toBe(0);
    expect(
      await fs.readFile(join(root, ".claude/skills/fern/SKILL.md"), "utf8"),
    ).toBe("Guide");
  } finally {
    vi.mocked(fs.rename).mockReset();
    await fs.rm(home, { recursive: true, force: true });
  }
});
