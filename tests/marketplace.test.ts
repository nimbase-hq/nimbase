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
import type { TreeChange } from "../server/github.js";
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
  const fetcher: typeof fetch = async (input, init) => {
    const path = new URL(String(input)).pathname,
      body = JSON.parse(String(init?.body ?? "{}"));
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
    const route = path.replace(/^\/repos\/vale\/(archive|library)/, "");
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
        tree: Object.keys(main).map((path) => ({
          path,
          sha: Buffer.from(path).toString("hex"),
          mode: path.endsWith("/link") ? "120000" : "100644",
          type: "blob",
        })),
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
    return value ? JSON.parse(value) : null;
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
    const [imported] = await db.client
      .select()
      .from(stack)
      .where(eq(stack.name, "imported"));
    await db.client
      .update(stackSkill)
      .set({ folder: "extras/notes" })
      .where(eq(stackSkill.stackId, imported.id));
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
        bytes: Buffer.from('{"name":"imported","version":"1"}'),
      },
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
    expect(proposal["plugins/imported/hooks/start"]).toBe("run");
    const state = await request("marketplace");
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
    expect((await request("marketplace")).status).toBe("needs review");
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
    await request(
      "stacks/kit/repos/" + target.id + "/skills/guide/promote",
      "POST",
    );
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
  } finally {
    Object.assign(env, settings);
  }
}, 30000);
