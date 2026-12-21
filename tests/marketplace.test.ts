import { expect, test } from "vitest";
import { generateKeyPairSync, createHmac } from "node:crypto";
import { eq } from "drizzle-orm";
import { auth, db, person, connector } from "./app.js";
import { createApp } from "../server/app.js";
import {
  githubInstallation,
  blob,
  skillVersionFile,
  skillVersion,
  skill,
  stack,
  stackSkill,
  membership,
  skillGrant,
  marketplace,
  githubRepo,
  stackRepo,
} from "../server/db/schema.js";
import { replacePluginFiles } from "../server/plugin-files.js";
import { env } from "../server/env.js";
import { github, type TreeChange } from "../server/github.js";
import { refreshMarketplace } from "../server/marketplace.js";
import { gzipTar } from "./tar.js";
import { catalogs } from "../server/marketplace-catalog.js";

test("publishes workspace stacks together and reconciles marketplace edits", async () => {
  const settings = { ...env };
  const owner = await person("Fern Vale", "fern@vale.example");
  const ws = await (
    await owner.request("workspaces", "POST", { name: "Vale Workshop" })
  ).json();
  await db.client.insert(githubInstallation).values({
    id: "91",
    workspaceId: ws.id,
    account: "vale",
    connectedBy: owner.userId,
  });
  const repos = ["vale/library", "vale/archive"].map((full_name, id) => ({
    id: id + 1,
    node_id: "node-" + id,
    full_name,
    default_branch: "main",
    private: true,
    permissions: { admin: false, push: false, pull: false },
  }));
  const foreign = { name: "outside", source: "./other" };
  const main: Record<string, string> = {
    [catalogs[0]]: JSON.stringify({
      name: "original",
      owner: { name: "Original" },
      plugins: [foreign],
    }),
    "other/readme": "keep",
  };
  let writes: TreeChange[] = [];
  let proposal = { ...main },
    merged = false,
    truncated = false,
    branchTip = "proposal",
    closed = 0,
    deleted = 0,
    treeWrites = 0,
    updates = 0,
    opened = 0,
    lastBody = "";
  let beforeTree: (() => Promise<void>) | undefined;
  let offline = false,
    offlineCalls = 0;
  const fetcher: typeof fetch = async (input, init) => {
    if (offline) {
      offlineCalls++;
      throw Error("Offline");
    }
    const path = new URL(String(input)).pathname,
      body = JSON.parse(String(init?.body ?? "{}"));
    if (String(input).startsWith("https://codeload.github.com/"))
      return new Response(
        gzipTar([
          ["pax", "52 comment=" + "1".repeat(40) + "\n", "g"],
          ...Object.entries(main).map(([p, content]): [string, string] => [
            "root/" + p,
            content,
          ]),
        ]),
      );
    if (path === "/graphql") {
      const [ref] = body.variables.input.refUpdates;
      expect(ref.name).toBe("refs/heads/nimbase/marketplace");
      expect(ref.afterOid).toBe("0".repeat(40));
      if (ref.beforeOid !== branchTip)
        return Response.json({ errors: [{ message: "Reference changed" }] });
      deleted++;
      return Response.json({
        data: { updateRefs: { clientMutationId: null } },
      });
    }
    if (path.endsWith("access_tokens")) return Response.json({ token: "ok" });
    if (path === "/installation/repositories")
      return Response.json({ repositories: repos, total_count: 2 });
    const route = path.replace(/^\/repos\/vale\/(archive|library)/i, "");
    if (!route) return Response.json(repos[0]);
    if (route === "/commits")
      return Response.json([
        {
          sha:
            new URL(String(input)).searchParams.get("sha") ===
            "nimbase/marketplace"
              ? branchTip
              : "head",
          commit: {
            tree: { sha: "tree" },
            message: "Update",
            author: { name: "Fern" },
          },
        },
      ]);
    if (route === "/git/trees/tree") {
      await beforeTree?.();
      return Response.json({
        sha: "tree",
        truncated,
        tree: [
          ...Object.keys(main)
            .filter((p) => p.endsWith("/SKILL.md"))
            .map((p) => ({ path: p.slice(0, -9), sha: p, type: "tree" })),
          ...Object.keys(main).map((path) => ({
            path,
            sha: Buffer.from(path).toString("hex"),
            mode: path.endsWith("/link") ? "120000" : "100644",
            type: "blob",
          })),
        ],
      });
    }
    if (route.startsWith("/git/blobs/"))
      return Response.json({
        encoding: "base64",
        content: Buffer.from(
          main[Buffer.from(route.slice(11), "hex").toString()],
        ).toString("base64"),
      });
    if (route === "/git/trees") {
      treeWrites++;
      proposal = { ...main };
      writes = body.tree;
      for (const change of writes) {
        if ("content" in change) proposal[change.path] = change.content;
        else delete proposal[change.path];
      }
      return Response.json({ sha: "next" });
    }
    if (route === "/git/commits") return Response.json({ sha: "proposal" });
    if (route === "/git/refs") {
      expect(body.ref).toBe("refs/heads/nimbase/marketplace");
      return Response.json({});
    }
    if (route === "/git/refs/heads/nimbase/marketplace") {
      if (init?.method === "DELETE") deleted++;
      return Response.json({});
    }
    if (route === "/compare/nimbase/marketplace...main")
      return Response.json({
        behind_by: merged && branchTip === "proposal" ? 0 : 1,
        base_commit: { sha: branchTip },
      });
    if (route === "/pulls" && init?.method !== "POST")
      return Response.json(merged ? [] : [{ number: opened }]);
    if (route === "/pulls") {
      expect(body.base).toBe("main");
      expect(body.head).toBe("nimbase/marketplace");
      merged = false;
      lastBody = body.body;
      return Response.json({
        number: ++opened,
        html_url: "https://example.test/pull/" + opened,
      });
    }
    if (route.startsWith("/pulls/")) {
      if (init?.method === "PATCH") {
        if (body.state === "closed") closed++;
        updates++;
        lastBody = body.body;
        return Response.json({});
      }
      return Response.json({
        number: opened,
        html_url: "https://example.test",
        merged,
        state: merged ? "closed" : "open",
      });
    }
    throw Error(route);
  };
  const tasks: Promise<void>[] = [];
  const wait = (task: Promise<void>) => {
    tasks.push(task);
  };
  const server = createApp(db, auth, null, fetcher, wait),
    second = createApp(db, auth, null, fetcher, wait);
  const request = async (
    path: string,
    method = "GET",
    body?: unknown,
    instance = server,
  ) => {
    const res = await instance.request("/api/" + path, {
      method,
      headers: { cookie: owner.cookie, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    await Promise.all(tasks);
    const value = await res.text();
    expect(res.ok, value).toBe(true);
    const result = value ? JSON.parse(value) : null;
    if (path === "marketplace")
      expect([
        "not set up",
        "needs review",
        "pull request open",
        "up to date",
      ]).toContain(result.status);
    return result;
  };
  const share = (name: string, on = true) =>
    request("stacks/" + name + "/access", "PUT", {
      grants: on ? [{ kind: "workspace", level: "use" }] : [],
    });
  const merge = () => {
    for (const key of Object.keys(main)) delete main[key];
    Object.assign(main, proposal);
    merged = true;
  };
  try {
    Object.assign(env, {
      GITHUB_APP_ID: "91",
      GITHUB_WEBHOOK_SECRET: "test-hook",
      GITHUB_APP_PRIVATE_KEY: generateKeyPairSync("rsa", {
        modulusLength: 2048,
      })
        .privateKey.export({ type: "pkcs8", format: "pem" })
        .toString(),
    });
    expect(
      (await request("marketplace/available")).repos.map(
        (r: { fullName: string }) => r.fullName,
      ),
    ).toEqual(["vale/library", "vale/archive"]);
    for (const name of ["guide", "notes", "loose", "entry"])
      await request("skills", "POST", {
        name,
        description: "Notes",
        instructions: "First\nMiddle\nLast",
      });
    for (const [name, skill] of [
      ["kit", "guide"],
      ["imported", "notes"],
      ["private", "loose"],
    ]) {
      await request("stacks", "POST", { name, description: "Tools" });
      await request("stacks/" + name, "PUT", { skills: [skill] });
      if (name !== "private") await share(name);
    }
    await request("skills/reviewer/item", "POST", {
      kind: "agent",
      name: "reviewer",
      description: "Review",
      instructions: "Read carefully.",
    });
    await request("skills/tracker/item", "POST", {
      kind: "mcp",
      name: "tracker",
      server: {
        description: "Track",
        secrets: [],
        url: "https://tracker.example/mcp",
      },
    });
    await request("stacks/kit", "PUT", {
      skills: ["guide", "reviewer", "tracker"],
    });
    const [imported] = await db.client
      .select()
      .from(stack)
      .where(eq(stack.name, "imported"));
    await db.client
      .update(stackSkill)
      .set({ folder: "extras/notes" })
      .where(eq(stackSkill.stackId, imported.id));
    const entry = await request("skills/entry");
    await request("skills/entry/files", "PUT", {
      files: [
        ...entry.files,
        ...[
          "plugin.json",
          "marketplace.json",
          ".claude-plugin/marketplace.json",
          ".agents/plugins/example.json",
        ].map((path) => ({ path, content: "{}" })),
      ],
      message: "Add metadata",
    });
    const [root] = await db.client
      .select()
      .from(skill)
      .where(eq(skill.name, "entry"));
    await db.client.insert(stackSkill).values({
      stackId: imported.id,
      skillId: root.id,
      folder: "",
      position: 10,
    });
    const [version] = await db.client
      .select({ id: skillVersion.id })
      .from(skillVersion)
      .innerJoin(skill, eq(skill.id, skillVersion.skillId))
      .where(eq(skill.name, "notes"));
    const hash = "0".repeat(64);
    await db.client
      .insert(blob)
      .values({ hash, content: "", binary: true, size: 101 * 1024 * 1024 });
    await db.client
      .insert(skillVersionFile)
      .values({ versionId: version.id, path: "oversized.bin", blobHash: hash });
    await replacePluginFiles(db.client, imported.id, [
      { path: "hooks/start", bytes: Buffer.from("run"), executable: true },
      { path: "private.pem", bytes: Buffer.from("fixture") },
      {
        path: ".mcp.json",
        bytes: Buffer.from(
          JSON.stringify({
            mcpServers: { example: { headers: { Authorization: "fixture" } } },
          }),
        ),
      },
      {
        path: "plugin.json",
        bytes: Buffer.from('{"name":"upstream","version":"1"}'),
      },
    ]);
    const [kit] = await db.client
      .select()
      .from(stack)
      .where(eq(stack.name, "kit"));
    const legacyCatalog = JSON.stringify({
      plugins: [{ name: "old-kit", source: "./" }],
    });
    await replacePluginFiles(db.client, kit.id, [
      { path: "agents/notes.md", bytes: Buffer.from("Carried notes.") },
      {
        path: ".claude-plugin/marketplace.json",
        bytes: Buffer.from(legacyCatalog),
      },
      {
        path: ".cursor-plugin/plugin.json",
        bytes: Buffer.from('{"name":"old-kit","description":"Kept"}'),
      },
      { path: "hooks/start", bytes: Buffer.from("run") },
    ]);
    const call = await connector(owner.cookie, server);
    const setup = await call("add_stack_to_repos", {
      marketplace: true,
      repos: [repos[0].full_name],
    });
    expect(writes).toContainEqual(
      expect.objectContaining({
        path: "plugins/imported/hooks/start",
        mode: "100755",
        content: "run",
      }),
    );
    expect(
      writes
        .map((change) => change.path)
        .filter((path) => path.startsWith("plugins/kit/agents/"))
        .sort(),
    ).toEqual([
      "plugins/kit/agents/notes.md",
      "plugins/kit/agents/reviewer.md",
    ]);
    expect(proposal["plugins/kit/agents/notes.md"]).toBe("Carried notes.");
    expect(proposal["plugins/kit/agents/reviewer.md"]).toContain(
      "Read carefully.",
    );
    for (const [path, type] of [
      ["mcp.json", "streamable-http"],
      [".mcp.json", "http"],
    ])
      expect(
        JSON.parse(proposal["plugins/kit/" + path]).mcpServers.tracker,
      ).toEqual({ type, url: "https://tracker.example/mcp" });
    expect(proposal["plugins/imported/hooks/start"]).toBe("run");
    expect(
      proposal["plugins/kit/.claude-plugin/marketplace.json"],
    ).toBeUndefined();
    expect(
      JSON.parse(proposal["plugins/kit/.cursor-plugin/plugin.json"]),
    ).toEqual({ name: "kit", description: "Kept" });
    const state = await request("marketplace");
    expect(JSON.parse(proposal["plugins/imported/plugin.json"])).toEqual({
      name: "imported",
    });
    expect(state.connections).toHaveLength(6);
    for (const connection of state.connections)
      expect(setup).toContain(connection.instruction);
    expect(lastBody).toContain(
      "File too large: plugins/imported/extras/notes/oversized.bin",
    );
    expect(Object.keys(proposal).join(" ")).not.toMatch(
      /oversized|private\.pem/,
    );
    expect(
      JSON.parse(proposal["plugins/imported/.mcp.json"]).mcpServers.example
        .headers.Authorization,
    ).toBe("");
    expect(state.status).toBe("pull request open");
    expect(opened).toBe(1);
    const path = "plugins/kit/skills/guide/SKILL.md";
    expect(proposal[path]).toContain("First");
    expect(proposal["plugins/imported/extras/notes/SKILL.md"]).toContain(
      "Middle",
    );
    expect(
      JSON.parse(proposal["plugins/imported/plugin.json"]),
    ).not.toHaveProperty("version");
    expect(Object.keys(proposal).join(" ")).not.toContain("loose");
    for (const catalog of catalogs) {
      const parsed = JSON.parse(proposal[catalog]);
      expect(parsed.name).toBe(
        catalog === catalogs[0] ? "original" : "vale-workshop",
      );
      if (catalog === catalogs[0])
        expect(parsed.owner).toEqual({ name: "Original" });
      const entries = parsed.plugins;
      if (catalog === catalogs[0]) expect(entries.shift()).toEqual(foreign);
      expect(entries.map((e: { name: string }) => e.name)).toEqual([
        "imported",
        "kit",
      ]);
      expect(entries[1].source).toEqual(
        catalog === catalogs[1]
          ? { source: "local", path: "./plugins/kit" }
          : "./plugins/kit",
      );
    }
    const activity = opened + updates;
    await db.client
      .update(stack)
      .set({
        heldSha: "held",
        heldFingerprint: "incoming",
        heldFolders: ["extras/notes"],
        heldChanges: JSON.stringify([
          "Changed hooks/start",
          "Changed extras/notes/SKILL.md",
        ]),
      })
      .where(eq(stack.id, imported.id));
    await refreshMarketplace(db.client, github(fetcher), imported.workspaceId);
    expect(opened + updates).toBe(activity);
    expect(proposal["plugins/imported/hooks/start"]).toBe("run");
    expect(proposal["plugins/imported/extras/notes/SKILL.md"]).toContain(
      "Middle",
    );
    const saved = await request("skills/guide");
    const save = (text: string, instance = server) =>
      request(
        "skills/guide/files",
        "PUT",
        {
          files: saved.files.map((f: { path: string; content: string }) => ({
            ...f,
            content: f.content.replace("Last", text),
          })),
          message: text,
        },
        instance,
      );
    let enter!: () => void, resume!: () => void;
    const entered = new Promise<void>((done) => {
      enter = done;
    });
    const release = new Promise<void>((done) => {
      resume = done;
    });
    beforeTree = () => {
      enter();
      return release;
    };
    try {
      const first = await server.request("/api/skills/guide/files", {
        method: "PUT",
        headers: { cookie: owner.cookie, "content-type": "application/json" },
        body: JSON.stringify({
          files: saved.files.map((f: { path: string; content: string }) => ({
            ...f,
            content: f.content.replace("Last", "Fourth"),
          })),
          message: "Fourth",
        }),
      });
      expect(first.ok).toBe(true);
      await entered;
      const current = await db.client.select().from(marketplace);
      expect(current[0].leaseUntil!.getTime()).toBeGreaterThan(Date.now());
      await db.client
        .update(marketplace)
        .set({ dirty: true })
        .where(eq(marketplace.workspaceId, ws.id));
    } finally {
      beforeTree = undefined;
      resume();
    }
    await Promise.all(tasks);
    expect(updates).toBe(1);
    await Promise.all([save("Fifth"), save("Sixth", second)]);
    expect(updates).toBe(2);
    expect(proposal[path]).toBe(
      (await request("skills/guide")).files[0].content,
    );
    merge();
    await db.client
      .update(marketplace)
      .set({ pluginModes: { base: {}, pending: {} } });
    const nested = "plugins/kit/.claude-plugin/marketplace.json";
    main[nested] = legacyCatalog;
    main["plugins/kit/plugin.json"] = JSON.stringify({ name: "old-kit" });
    const reader = await person("Lark", "lark@field.example");
    await reader.request("workspaces", "POST", { name: "Field" });
    const read = async (route: string, body: unknown) => {
      const result = await server.request("/api/" + route, {
        method: "POST",
        headers: { cookie: reader.cookie, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const value = await result.text();
      expect(result.ok, value).toBe(true);
      return JSON.parse(value);
    };
    const url = "https://github.com/vale/library/tree/main/plugins/kit";
    expect(
      (await read("imports/github/preview", { url })).skills,
    ).toMatchObject([{ name: "guide" }, { name: "reviewer", kind: "agent" }]);
    expect(
      (await read("imports/github", { url, names: ["guide"] })).imported,
    ).toEqual(["guide"]);
    const beforeCleanup = opened;
    await call("update_stack_repos", { marketplace: true });
    expect(opened).toBe(beforeCleanup + 1);
    expect(proposal[nested]).toBeUndefined();
    expect(JSON.parse(proposal["plugins/kit/plugin.json"]).name).toBe("kit");
    merge();
    for (let refresh = 0; refresh < 2; refresh++) {
      await call("update_stack_repos", { marketplace: true });
      expect(opened).toBe(beforeCleanup + 1);
      expect((await request("marketplace")).status).toBe("up to date");
    }
    expect(
      (await read("imports/github/preview", { url })).skills,
    ).toMatchObject([{ name: "guide" }, { name: "reviewer", kind: "agent" }]);
    await save("Pending");
    const original = proposal[path];
    await request("skills/guide/state", "PUT", { state: "archived" });
    expect(proposal[path]).toBeUndefined();
    await request("skills/guide/state", "PUT", { state: "active" });
    expect(proposal[path]).toBe(original);
    merge();
    const afterRestore = opened;
    for (let i = 0; i < 2; i++) {
      await call("update_stack_repos", { marketplace: true });
      expect((await request("marketplace")).status).toBe("up to date");
      expect(opened).toBe(afterRestore);
    }
    await request("skills/guide/state", "PUT", { state: "archived" });
    expect(proposal[path]).toBeUndefined();
    merge();
    await request("skills/guide/state", "PUT", { state: "active" });
    expect(proposal[path]).toBe(original);
    merge();
    main[path] = main[path].replace("First", "Repo edit");
    main["plugins/imported/extras/notes/link"] = "elsewhere";
    const payload = JSON.stringify({
      installation: { id: 91 },
      ref: "refs/heads/main",
      repository: repos[0],
    });
    expect(
      (
        await server.request("/api/github/webhook", {
          method: "POST",
          headers: {
            "x-github-event": "push",
            "x-hub-signature-256":
              "sha256=" +
              createHmac("sha256", "test-hook").update(payload).digest("hex"),
          },
          body: payload,
        })
      ).status,
    ).toBe(204);
    expect(await request("marketplace")).toMatchObject({
      status: "up to date",
      refreshPending: true,
      reviews: [],
      prUrl: null,
    });
    expect(
      writes.some((change) => change.path === "plugins/imported/hooks/start"),
    ).toBe(false);
    expect(lastBody).toContain("Skipped: plugins/imported/extras/notes/link");
    expect(proposal["plugins/imported/extras/notes/link"]).toBeUndefined();
    await save("Seventh");
    expect(proposal[path]).toContain("Repo edit");
    expect(proposal[path]).toContain("Seventh");
    expect((await request("marketplace")).status).toBe("needs review");
    const [target] = await db.client
      .select()
      .from(stackRepo)
      .where(eq(stackRepo.folder, "plugins/kit"));
    await db.client
      .update(stackRepo)
      .set({ fullName: repos[0].full_name.toUpperCase() })
      .where(eq(stackRepo.id, target.id));
    expect(await call("list_stack_repos", { marketplace: true })).toContain(
      "repo=" + repos[0].full_name,
    );
    expect(
      await call("resolve_repo_edit", {
        stack: "kit",
        marketplace: true,
        repo: repos[0].full_name,
        skill: "guide",
        action: "use_everywhere",
      }),
    ).toContain("Call update_stack_repos");
    expect((await request("skills/guide")).files[0].content).toContain(
      "Repo edit",
    );
    merge();
    main[path] = main[path].replace("Repo edit", "Repo overlap");
    await save("Eighth");
    expect(lastBody).toContain("Review: kit/guide");
    expect((await request("marketplace")).reviews).toContainEqual({
      repoId: target.id,
      stack: "kit",
      skill: "guide",
      conflict: true,
    });
    await request(
      "stacks/kit/repos/" + target.id + "/skills/guide/reset",
      "POST",
    );
    expect(proposal[path]).not.toContain("Repo overlap");
    merge();
    await share("kit", false);
    expect(proposal[path]).toBeUndefined();
    expect(
      JSON.parse(proposal[catalogs[0]]).plugins.map(
        (p: { name: string }) => p.name,
      ),
    ).toEqual(["outside", "imported"]);
    merge();
    const maker = await person("Ash", "ash@vale.example");
    await db.client
      .insert(membership)
      .values({ userId: maker.userId, workspaceId: ws.id, role: "admin" });
    await db.client
      .update(stack)
      .set({ createdBy: maker.userId })
      .where(eq(stack.id, imported.id));
    await db.client.insert(skillGrant).values({
      kind: "user",
      subjectId: maker.userId,
      level: "edit",
      skillId: root.id,
    });
    await db.client
      .update(membership)
      .set({ role: "member" })
      .where(eq(membership.userId, maker.userId));
    await request("marketplace", "PUT", { fullName: repos[0].full_name });
    expect(proposal["plugins/imported/SKILL.md"]).toBeDefined();
    expect(proposal["plugins/imported/extras/notes/SKILL.md"]).toBeUndefined();
    expect(lastBody).toContain("Removed: imported/notes");
    expect(lastBody).not.toContain("Review: imported/entry");
    merge();
    await db.client
      .delete(skillGrant)
      .where(eq(skillGrant.subjectId, maker.userId));
    expect((await db.client.select().from(marketplace))[0].dirty).toBe(true);
    const counts = {
      found: 300,
      total: 300,
      imported: 0,
      skipped: 0,
      folders: [],
      done: false,
    };
    await request("import", "PUT", counts);
    const before = treeWrites;
    for (let offset = 0; offset < 300; offset += 25) {
      await Promise.all(
        Array.from({ length: 25 }, async (_, n) => {
          const response = await server.request("/api/skills", {
            method: "POST",
            headers: {
              cookie: owner.cookie,
              "content-type": "application/json",
            },
            body: JSON.stringify({
              name: "import-" + (offset + n),
              description: "Imported",
              instructions: "Instructions",
            }),
          });
          expect(response.status).toBe(201);
        }),
      );
      await Promise.all(tasks);
      expect(treeWrites).toBe(before);
    }
    await request("import", "PUT", { ...counts, imported: 300, done: true });
    expect(treeWrites - before).toBe(1);
    expect(proposal["plugins/imported/SKILL.md"]).toBeUndefined();
    expect(lastBody).toContain("Removed: imported/entry");
    const previousIndex = main[catalogs[0]];
    main[catalogs[0]] = JSON.stringify({
      plugins: [{ name: "imported", source: "./foreign" }],
    });
    expect(
      (await request("marketplace", "PUT", { fullName: repos[0].full_name }))
        .error,
    ).toContain("Marketplace entry already exists: imported");
    main[catalogs[0]] = previousIndex;
    main[catalogs[0]] = "{";
    const broken = await request("marketplace", "PUT", {
      fullName: repos[0].full_name,
    });
    expect(broken.error).toContain(catalogs[0]);
    const failed = (await db.client.select().from(marketplace))[0];
    expect(failed.retryAfter!.getTime()).toBeGreaterThan(Date.now());
    await request("import", "PUT", { ...counts, done: true });
    expect((await db.client.select().from(marketplace))[0].failures).toBe(2);
    merge();
    const fixed = await request("marketplace", "PUT", {
      fullName: repos[0].full_name,
    });
    expect(fixed.error).toBeNull();
    truncated = true;
    expect(
      (await request("marketplace", "PUT", { fullName: repos[0].full_name }))
        .error,
    ).toContain("truncated");
    truncated = false;
    branchTip = "someone-elses-commit";
    const retained = deleted;
    await request("marketplace", "PUT", { fullName: null });
    expect(deleted).toBe(retained);
    branchTip = "proposal";
    const resumed = await request("marketplace", "PUT", {
      fullName: repos[0].full_name,
    });
    expect(resumed.error).toBeNull();
    const catalogCopies = catalogs.map((path) => main[path]);
    for (const path of catalogs) main[path] = JSON.stringify({ plugins: [] });
    await db.client
      .update(marketplace)
      .set({ owned: [], pending: [], prNumber: null });
    expect(
      (await request("marketplace", "PUT", { fullName: repos[0].full_name }))
        .error,
    ).toContain("Marketplace folder already exists: plugins/imported");
    catalogs.forEach((path, i) => {
      main[path] = catalogCopies[i];
    });
    expect(
      (await request("marketplace", "PUT", { fullName: repos[0].full_name }))
        .error,
    ).toBeNull();
    const source = await server.request("/api/github/repos", {
      method: "POST",
      headers: { cookie: owner.cookie, "content-type": "application/json" },
      body: JSON.stringify({ installationId: "91", repoId: "1" }),
    });
    expect(await source.text()).toContain("workspace marketplace");
    await db.client.insert(githubRepo).values({
      workspaceId: ws.id,
      installationId: "91",
      repoId: "2",
      fullName: repos[1].full_name,
      defaultBranch: "main",
      connectedBy: owner.userId,
    });
    const blocked = await server.request("/api/marketplace", {
      method: "PUT",
      headers: { cookie: owner.cookie, "content-type": "application/json" },
      body: JSON.stringify({ fullName: repos[1].full_name }),
    });
    expect(await blocked.text()).toContain("connected source");
    await db.client.delete(githubRepo).where(eq(githubRepo.repoId, "2"));
    const rename = async (full_name: string) => {
      const body = JSON.stringify({
        action: "renamed",
        installation: { id: 91 },
        repository: { ...repos[0], full_name },
      });
      const response = await server.request("/api/github/webhook", {
        method: "POST",
        headers: {
          "x-github-event": "repository",
          "x-hub-signature-256":
            "sha256=" +
            createHmac("sha256", "test-hook").update(body).digest("hex"),
        },
        body,
      });
      expect(response.status).toBe(204);
    };
    await rename("vale/renamed");
    expect((await request("marketplace")).fullName).toBe("vale/renamed");
    expect(
      (
        await db.client
          .select()
          .from(stackRepo)
          .where(eq(stackRepo.marketplaceId, ws.id))
      ).every((r) => r.fullName === "vale/renamed"),
    ).toBe(true);
    await rename(repos[0].full_name);
    await db.client
      .update(marketplace)
      .set({ dirty: false, leaseUntil: new Date(0) })
      .where(eq(marketplace.workspaceId, ws.id));
    await request("import", "PUT", { ...counts, done: true });
    expect(
      (await db.client.select().from(marketplace))[0].leaseUntil,
    ).toBeNull();
    await request("stacks/imported", "DELETE");
    expect(
      Object.keys(proposal).some((p) => p.startsWith("plugins/imported/")),
    ).toBe(false);
    expect(main["other/readme"]).toBe("keep");
    const previousDeletes = deleted,
      previousClosed = closed;
    await request("marketplace", "PUT", { fullName: repos[1].full_name });
    expect(deleted).toBe(previousDeletes + 1);
    expect(closed).toBe(previousClosed + 1);
    expect((await request("marketplace")).fullName).toBe(repos[1].full_name);
    await request("marketplace", "PUT", { fullName: null });
    const count = updates + opened;
    await share("kit");
    expect(updates + opened).toBe(count);
    expect((await request("marketplace")).status).toBe("not set up");
    await request("marketplace", "PUT", { fullName: repos[0].full_name });
    const beforeOff = { closed, deleted };
    await request("marketplace", "PUT", { fullName: null });
    expect(closed).toBe(beforeOff.closed + 1);
    expect(deleted).toBe(beforeOff.deleted + 1);
    await request("marketplace", "PUT", { fullName: repos[0].full_name });
    merge();
    const beforeMerged = deleted;
    await db.client.update(marketplace).set({ prNumber: null, prUrl: null });
    await request("marketplace", "PUT", { fullName: null });
    expect(deleted).toBe(beforeMerged + 1);
    for (const branchHead of [null, "proposal"]) {
      await db.client
        .update(marketplace)
        .set({ enabled: true, prNumber: null, branchHead });
      offline = true;
      expect(
        (await request("marketplace", "PUT", { fullName: null })).status,
      ).toBe("not set up");
      offline = false;
      expect(offlineCalls).toBe(branchHead ? 1 : 0);
    }
    await request("skills/guide", "DELETE");
    const choice = { installationId: "91", repoId: "1" };
    const preview = await request("github/repos/preview", "POST", choice);
    expect(
      (
        await request("github/repos", "POST", {
          ...choice,
          sha: preview.sha,
          choices: [
            { folder: "plugins/kit", name: "from-library", grants: [] },
          ],
        })
      ).imported,
    ).toEqual([]);
    const held = (await request("stacks/from-library")).held;
    await request("stacks/from-library/code-update", "POST", {
      accept: true,
      fingerprint: held.fingerprint,
    });
    expect((await request("stacks/from-library")).skills).toMatchObject([
      { name: "guide" },
    ]);
  } finally {
    Object.assign(env, settings);
  }
}, 30000);
