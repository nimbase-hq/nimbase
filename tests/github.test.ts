import { unzipSync, strFromU8 } from "fflate";
import { gzipTar } from "./tar.js";
import {
  generateKeyPairSync,
  verify,
  createHmac,
  createHash,
} from "node:crypto";
import { PgDialect } from "drizzle-orm/pg-core";
import { expect, test, vi } from "vitest";
import { app, auth, connector, db, person } from "./app.js";
import { createApp } from "../server/app.js";
import { env } from "../server/env.js";
import { eq } from "drizzle-orm";
import {
  githubRepo,
  membership,
  stackPluginFile,
  stack,
} from "../server/db/schema.js";

test("repository integration tests inherit the suite timeout", ({ task }) => {
  expect(task.timeout).toBe(30000);
});
test("GitHub endpoints are unavailable without an app", async () => {
  for (const [path, method] of [
    ["install", "GET"],
    ["callback", "GET"],
    ["repos", "GET"],
    ["repos", "POST"],
    ["repos/demo/sync", "POST"],
    ["repos/demo", "DELETE"],
    ["webhook", "POST"],
  ]) {
    expect((await app.request("/api/github/" + path, { method })).status).toBe(
      404,
    );
  }
});
test("verifies installations, imports and reconciles skills through signed pushes", async () => {
  const settings = { ...env };
  const tasks: Promise<void>[] = [];
  const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
  Object.assign(env, {
    GITHUB_APP_ID: "1",
    GITHUB_APP_SLUG: "brackenmoor",
    GITHUB_APP_CLIENT_ID: "client",
    GITHUB_APP_CLIENT_SECRET: "private",
    GITHUB_WEBHOOK_SECRET: "hook",
    GITHUB_APP_PRIVATE_KEY: keys.privateKey
      .export({ type: "pkcs8", format: "pem" })
      .toString()
      .replaceAll("\n", "\\n"),
  });
  try {
    let visible = false,
      truncated = false,
      failed = false,
      revision = 1;
    let pauseCommit: (() => Promise<void>) | undefined;
    let extra: {
      path: string;
      type: string;
      sha: string;
      size: number;
      mode?: string;
    }[] = [];
    const manifests: Record<string, string> = {};
    const fetched: string[] = [];
    const blobNames = new Map<string, string>();
    const blobText = (name: string) =>
      manifests[name] ??
      (name === "invalid"
        ? ""
        : "---\nname: " + name + "\ndescription: Notes\n---\n" + revision);
    let requests = 0;
    const pullWrites: string[] = [];
    let folders = ["", "notes", "notes/draft"];
    const repo = {
      id: 12,
      full_name: "brackenmoor/skills",
      default_branch: "main",
      private: true,
    };
    const names: Record<string, string> = {
      "": "guide",
      notes: "notes",
      "notes/draft": "draft",
      clash: "local",
      invalid: "invalid",
    };
    const fetcher: typeof fetch = async (input, init) => {
      requests++;
      const url = new URL(String(input)),
        path = url.pathname;
      if (path.includes("/pulls") && init?.method === "POST")
        pullWrites.push(path);
      if (path.endsWith("/oauth/access_token"))
        return Response.json({ access_token: "user" });
      if (path === "/user/installations")
        return Response.json({
          total_count: visible ? 1 : 0,
          installations: visible
            ? [{ id: 7, account: { login: "brackenmoor" } }]
            : [],
        });
      if (path.endsWith("/access_tokens")) {
        const jwt = new Headers(init?.headers).get("Authorization")!.slice(7);
        const [header, claims, signature] = jwt.split(".");
        expect(
          verify(
            "RSA-SHA256",
            Buffer.from(header + "." + claims),
            keys.publicKey,
            Buffer.from(signature, "base64url"),
          ),
        ).toBe(true);
        expect(
          JSON.parse(Buffer.from(claims, "base64url").toString()).iss,
        ).toBe("1");
        return Response.json({ token: "installation" });
      }
      if (path === "/installation/repositories")
        return Response.json({ total_count: 1, repositories: [repo] });
      if (path === "/repos/" + repo.full_name) return Response.json(repo);
      if (path.endsWith("/commits")) {
        const response = Response.json([
          {
            sha: "head" + revision,
            commit: {
              tree: { sha: "tree" + revision },
              message: "Update notes\nDetails",
              author: { name: "Callum Fraser" },
            },
          },
        ]);
        if (url.searchParams.get("path") === "new" && pauseCommit) {
          const pause = pauseCommit;
          pauseCommit = undefined;
          await pause();
        }
        return response;
      }
      if (path.includes("/git/trees/"))
        return Response.json({
          sha: "tree" + revision,
          truncated,
          tree: [
            ...extra,
            ...folders.flatMap((f) => [
              ...(f
                ? [
                    {
                      type: "tree",
                      path: f,
                      sha: f === "a/one" ? "one-tree" : names[f] + revision,
                    },
                  ]
                : []),
              {
                type: "blob",
                path: (f ? f + "/" : "") + "SKILL.md",
                sha: names[f],
              },
            ]),
          ].map((entry) => {
            if (entry.type !== "blob") return entry;
            const sha = createHash("sha1")
              .update(blobText(entry.sha))
              .update(entry.sha)
              .digest("hex");
            blobNames.set(sha, entry.sha);
            return { ...entry, sha };
          }),
        });
      if (path.includes("/git/blobs/")) {
        const name = blobNames.get(path.split("/").at(-1)!)!;
        fetched.push("/" + name);
        if (failed) return new Response(null, { status: 503 });
        return Response.json({
          encoding: "base64",
          content: Buffer.from(blobText(name)).toString("base64"),
        });
      }
      throw new Error(path);
    };
    const server = createApp(db, auth, null, fetcher, (task) => {
      tasks.push(task);
    });
    const owner = await person(
      "Callum Fraser",
      "callum@brackenmoor.example",
      server,
    );
    const ws = await (
      await owner.request("workspaces", "POST", { name: "Brackenmoor" })
    ).json();
    const member = await person(
      "Hannah Lindqvist",
      "hannah@brackenmoor.example",
      server,
    );
    await db.client
      .insert(membership)
      .values({ userId: member.userId, workspaceId: ws.id, role: "member" });
    const request = (
      path: string,
      method = "GET",
      body?: unknown,
      cookie = owner.cookie,
    ) =>
      server.request("/api/github/" + path, {
        method,
        headers: { cookie, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    const state = new URL(
      (await request("install")).headers.get("location")!,
    ).searchParams.get("state");
    const callback = (s: string | null, cookie = owner.cookie) =>
      request(
        "callback?code=ok&installation_id=7&state=" + s,
        "GET",
        undefined,
        cookie,
      );
    expect((await callback(state)).headers.get("location")).toContain("failed");
    visible = true;
    expect(
      (
        await request("callback?setup_action=request&state=" + state)
      ).headers.get("location"),
    ).toBe("/integrations?github=pending");
    expect((await callback(state + "x")).headers.get("location")).toContain(
      "failed",
    );
    expect(
      (await callback(state, member.cookie)).headers.get("location"),
    ).toContain("failed");
    expect(await (await request("repos")).json()).toEqual([]);
    expect((await callback(state)).headers.get("location")).toContain(
      "/integrations?github=connected",
    );
    const other = await person("Fern Vale", "fern@vale.example", server);
    await other.request("workspaces", "POST", { name: "Vale" });
    const otherState = new URL(
      (await request("install", "GET", undefined, other.cookie)).headers.get(
        "location",
      )!,
    ).searchParams.get("state");
    expect(
      (await callback(otherState, other.cookie)).headers.get("location"),
    ).toContain("failed");
    const target = { installationId: "7", repoId: "12" };
    const connect = async () => {
      await db.client.insert(githubRepo).values({
        ...target,
        fullName: repo.full_name,
        defaultBranch: "main",
        connectedBy: owner.userId,
        workspaceId: ws.id,
      });
      return (await request("repos", "POST", target)).json();
    };
    const connected = await connect();
    expect(connected.imported).toEqual(["guide", "notes", "draft"]);
    await db.client
      .update(githubRepo)
      .set({ problems: "legacy problem" })
      .where(eq(githubRepo.id, connected.id));
    expect(
      (await (await request("repos")).json())[0].repos[0].problems,
    ).toEqual([]);
    const skill = async (name: string) =>
      (await owner.request("skills/" + name)).json();
    const exported = unzipSync(
      new Uint8Array(
        await (await owner.request("workspace/export")).arrayBuffer(),
      ),
    );
    for (const name of connected.imported) {
      const live = await skill(name);
      for (const f of live.files)
        expect(strFromU8(exported[name + "/" + f.path])).toBe(f.content);
    }
    expect((await skill("guide")).files).toHaveLength(1);
    expect((await member.request("skills/notes")).status).toBe(200);
    expect((await skill("draft")).source.folder).toBe("notes/draft");
    expect(
      await (await owner.request("skills/draft/versions")).json(),
    ).toMatchObject([
      {
        message: "Update notes",
        commitAuthor: "Callum Fraser",
        commitUrl: "https://github.com/brackenmoor/skills/commit/head1",
      },
    ]);
    for (const [path, method, body] of [
      ["draft", "DELETE", undefined],
      ["draft", "PUT", { description: "Notes", instructions: "test" }],
      ["draft/restore", "POST", { version: 1 }],
      [
        "draft/files",
        "PUT",
        { files: (await skill("draft")).files, message: "Update" },
      ],
    ] as const) {
      const result = await owner.request("skills/" + path, method, body);
      expect(result.status).toBe(409);
    }
    const webhook = async (
      event: string,
      valid = true,
      fields: Record<string, unknown> = {},
    ) => {
      const body = JSON.stringify({
        action: "deleted",
        installation: { id: 7 },
        repository: repo,
        ref: "refs/heads/main",
        ...fields,
      });
      const response = await server.request("/api/github/webhook", {
        method: "POST",
        body,
        headers: {
          "x-github-event": event,
          "x-hub-signature-256":
            "sha256=" +
            (valid
              ? createHmac("sha256", "hook").update(body).digest("hex")
              : "bad"),
        },
      });
      await Promise.all(tasks.splice(0));
      return response;
    };
    expect((await webhook("push", false)).status).toBe(401);
    expect((await webhook("push")).status).toBe(204);
    expect((await skill("notes")).version).toBe(1);
    revision++;
    await webhook("push", true, { ref: "refs/heads/draft" });
    expect((await skill("notes")).version).toBe(1);
    await webhook("push");
    expect((await skill("notes")).version).toBe(2);
    folders = folders.filter((f) => f !== "notes/draft");
    revision++;
    truncated = true;
    await webhook("push");
    expect((await skill("draft")).version).toBe(2);
    truncated = false;
    failed = true;
    await webhook("push");
    expect((await skill("draft")).version).toBe(2);
    failed = false;
    folders.push("clash", "invalid", "z-guide");
    names["z-guide"] = "guide";
    names.notes = "invalid";
    await owner.request("skills", "POST", {
      name: "local",
      description: "Local",
      instructions: "Notes",
    });
    await webhook("push");
    expect((await owner.request("skills/draft")).status).toBe(404);
    const [{ repos }] = await (await request("repos")).json();
    expect((await skill("notes")).version).toBe(2);
    expect((await skill("local")).source).toBeUndefined();
    expect(repos[0].warnings).toContain("z-guide: Copy of guide");
    expect(repos[0].problems).toContainEqual(
      expect.objectContaining({ folder: "clash" }),
    );
    expect(repos[0].problems).toContainEqual(
      expect.objectContaining({ folder: "invalid" }),
    );
    await request("repos/" + connected.id, "DELETE");
    expect((await skill("notes")).source).toBeUndefined();
    expect(
      (
        await owner.request("skills/notes", "PUT", {
          description: "Local",
          instructions: "Edit",
        })
      ).status,
    ).toBe(200);
    expect(
      await (await owner.request("skills/notes/versions")).json(),
    ).toContainEqual(
      expect.objectContaining({
        commitUrl: "https://github.com/brackenmoor/skills/commit/head1",
      }),
    );
    folders = ["new"];
    names.new = "new";
    await connect();
    revision++;
    function gate() {
      let resolve!: () => void;
      const promise = new Promise<void>((done) => {
        resolve = done;
      });
      return { resolve, promise };
    }
    const started = gate(),
      release = gate();
    pauseCommit = async () => {
      started.resolve();
      await release.promise;
    };
    const slow = webhook("push");
    await started.promise;
    try {
      expect(
        (
          await owner.request("skills", "POST", {
            name: "during-fetch",
            description: "Notes",
            instructions: "Notes",
          })
        ).status,
      ).toBe(201);
      revision++;
      await webhook("push");
    } finally {
      release.resolve();
    }
    await slow;
    expect((await skill("new")).files[0].content).toMatch(
      new RegExp(String(revision) + "$"),
    );
    expect((await skill("new")).version).toBe(2);
    extra = [
      {
        type: "blob",
        path: "new/large",
        sha: "oversized",
        size: 3 * 1048576 + 1,
      },
    ];
    revision++;
    await webhook("push");
    expect(fetched.some((path) => path.endsWith("/oversized"))).toBe(false);
    expect(
      (await (await request("repos")).json())[0].repos[0].problems,
    ).not.toContainEqual(expect.objectContaining({ folder: "new" }));
    expect(
      (await (await request("repos")).json())[0].repos[0].warnings,
    ).toContain("new/large exceeds 3 MB.");
    extra = Array.from({ length: 1000 }, (_, i) => ({
      type: "blob",
      path: "new/file" + i,
      sha: "candidate",
      size: 1,
    }));
    revision++;
    await webhook("push");
    expect(fetched.some((path) => path.endsWith("/candidate"))).toBe(false);
    expect(
      (await (await request("repos")).json())[0].repos[0].problems,
    ).toContainEqual({
      folder: "new",
      reason: "Use at most 1000 candidate files.",
    });
    extra = [];
    names.new = "renamed";
    revision++;
    await webhook("push");
    expect((await owner.request("skills/new")).status).toBe(404);
    repo.full_name = "brackenmoor/library";
    await webhook("repository", true, { action: "renamed" });
    expect((await skill("renamed")).source.fullName).toBe(repo.full_name);
    await webhook("installation_repositories", true, {
      action: "removed",
      repositories_removed: [repo],
    });
    expect((await skill("renamed")).source).toBeUndefined();
    folders = ["final"];
    names.final = "final";
    await connect();
    async function choose(
      folder: string,
      name: string,
      grants: { kind: string; subjectId: string }[] = [],
      others: { folder: string; name: string; grants: [] }[] = [],
    ) {
      const preview = await (
        await request("repos/preview", "POST", target)
      ).json();
      const input = {
        ...target,
        sha: preview.sha,
        choices: [{ folder, name, grants }, ...others],
      };
      expect(
        (await request("repos", "POST", input, member.cookie)).status,
      ).toBe(403);
      const response = await request("repos", "POST", input);
      expect(response.status).toBe(200);
      return (await response.json()).id as string;
    }
    const stackDetail = async (name: string) =>
      (await owner.request("stacks/" + name)).json();
    const shared = [{ kind: "user", subjectId: member.userId }];
    failed = true;
    expect(
      (
        await request("repos", "POST", {
          ...target,
          sha: "head" + revision,
          choices: [{ folder: "", name: "converted", grants: shared }],
        })
      ).status,
    ).toBe(500);
    failed = false;
    expect((await owner.request("stacks/converted")).status).toBe(404);
    expect(
      (await (await owner.request("skills/final/access")).json()).grants,
    ).toMatchObject([{ kind: "workspace" }]);
    const converted = await choose("", "converted", shared);
    expect((await skill("final")).version).toBe(1);
    expect((await (await member.request("stacks/converted")).json()).on).toBe(
      true,
    );
    expect(
      (await (await owner.request("skills/final/access")).json()).grants,
    ).toEqual([]);
    expect(
      (await owner.request("stacks/converted", "PUT", { skills: [] })).status,
    ).toBe(403);
    expect(
      (
        await request(
          "repos/" + converted + "/sync",
          "POST",
          undefined,
          member.cookie,
        )
      ).status,
    ).toBe(403);
    await request("repos/" + converted, "DELETE");
    expect((await stackDetail("converted")).origin).toBeUndefined();
    expect(
      (await owner.request("stacks/converted", "PUT", { skills: [] })).status,
    ).toBe(200);
    function manifest(path: string, content: unknown) {
      manifests[path.split("/").at(-1)!] = JSON.stringify(content);
      extra.push({
        path,
        sha: path.split("/").at(-1)!,
        type: "blob",
        size: 128,
      });
    }
    folders = ["pack/notes", "elsewhere"];
    names["pack/notes"] = "packed";
    const packedDoc = "---\nname: packed\ndescription: Notes\n---\nNotes.";
    manifests.packed = packedDoc;
    names.elsewhere = "outside";
    manifest(".codex-plugin/plugin.json", {
      name: "bundle",
      description: "Notes",
      skills: "pack",
      version: "2.1.0",
      mcpServers: {
        local: {
          command: "node",
          args: ["${CLAUDE_PLUGIN_ROOT}/server/index.js"],
        },
      },
    });
    manifest("hooks/start.json", {
      command: "node ${CLAUDE_PLUGIN_ROOT}/scripts/hook.js",
    });
    const carriedPaths = [
      "agents/leaf.md",
      "commands/read.md",
      "rules/h.md",
      "output-styles/style.md",
      "Commands/Upper.MD",
      "LICENSE",
    ];
    for (const path of carriedPaths) manifest(path, {});
    const leafDocument = "---\nname: leaf\ndescription: Review\n---\nRead.";
    manifests["leaf.md"] = leafDocument;
    const sourceManifest = JSON.parse(manifests["plugin.json"]);
    sourceManifest.hooks = "./rules/h.md";
    sourceManifest.commands = "./commands";
    manifests["plugin.json"] = JSON.stringify(sourceManifest);
    manifest("hooks/files.json", {
      args: carriedPaths.map((path) => "./" + path),
    });
    manifest("scripts/hook.js", {});
    extra.at(-1)!.mode = "100755";
    manifest("scripts/lib.js", {});
    manifest("server/index.js", {});
    manifest("server/lib/util.js", {});
    manifest("private.pem", {});
    manifest(".mcp.json", { mcpServers: { tracker: { command: "track" } } });
    const group = await (
      await owner.request("teams", "POST", { name: "Reviewers" })
    ).json();
    await owner.request("teams/" + group.id, "PATCH", {
      memberIds: [member.userId],
    });
    const plugin = await choose("", "chosen", [
      { kind: "team", subjectId: group.id },
    ]);
    const [pluginStack] = await db.client
      .select()
      .from(stack)
      .where(eq(stack.repoId, plugin));
    expect(pluginStack.heldFingerprint).toBeTruthy();
    const approve = () =>
      server.request("/api/stacks/chosen/code-update", {
        method: "POST",
        headers: { cookie: owner.cookie, "content-type": "application/json" },
        body: JSON.stringify({
          accept: true,
          fingerprint: pluginStack.heldFingerprint,
        }),
      });
    expect((await approve()).status).toBe(200);
    expect((await owner.request("skills/leaf")).status).toBe(404);
    expect((await stackDetail("chosen")).pluginFiles.paths).toContain(
      "agents/leaf.md",
    );
    expect(
      (await (await owner.request("skills/packed")).json()).files.map(
        (f: { path: string }) => f.path,
      ),
    ).not.toContain("nimbase.json");
    await db.client
      .update(stackPluginFile)
      .set({ modeKnown: false, executable: false })
      .where(eq(stackPluginFile.stackId, pluginStack.id));
    const pluginReads = () =>
      fetched.filter((p) => p.endsWith("/.mcp.json")).length;
    const beforeBackfill = pluginReads();
    await webhook("push");
    expect(pluginReads()).toBeGreaterThan(beforeBackfill);
    expect((await stackDetail("chosen")).held).toBeUndefined();
    const afterBackfill = pluginReads();
    const modes = await db.client
      .select({ known: stackPluginFile.modeKnown })
      .from(stackPluginFile)
      .where(eq(stackPluginFile.stackId, pluginStack.id));
    expect(modes.length).toBeGreaterThan(0);
    expect(modes.every((f) => f.known)).toBe(true);
    const warningsBefore = (
      await (await request("repos")).json()
    )[0].repos.find((r: { id: string }) => r.id === plugin).warnings;
    expect(warningsBefore.length).toBeGreaterThan(0);
    await webhook("push");
    expect(
      (await (await request("repos")).json())[0].repos.find(
        (r: { id: string }) => r.id === plugin,
      ).warnings,
    ).toEqual(warningsBefore);
    expect(pluginReads()).toBe(afterBackfill);
    expect((await stackDetail("chosen")).origin.version).toBe("2.1.0");
    expect((await (await member.request("stacks/chosen")).json()).on).toBe(
      false,
    );
    expect(
      (await (await owner.request("skills/packed/access")).json()).grants,
    ).toEqual([]);
    expect(
      (
        await owner.request("stacks/chosen/access", "PUT", {
          grants: [{ kind: "user", id: member.userId, level: "edit" }],
        })
      ).status,
    ).toBe(400);
    const granted = await (
      await owner.request("stacks/chosen/access", "PUT", {
        grants: [{ kind: "workspace", level: "use" }],
      })
    ).json();
    expect(granted.grants).toMatchObject([{ kind: "workspace", level: "use" }]);
    expect(
      (await (await member.request("stacks/chosen")).json()).sharedBy,
    ).toBe("Callum Fraser");
    expect(
      (await owner.request("stacks/chosen/state", "PUT", { on: false })).status,
    ).toBe(200);
    expect(
      (await (await owner.request("skills")).json()).find(
        (s: { name: string }) => s.name === "packed",
      ).reachesAgents,
    ).toBe(false);
    expect((await owner.request("skills/outside")).status).toBe(404);
    expect(
      (await request("repos/" + plugin, "PATCH", { writeBack: true })).status,
    ).toBe(200);
    for (const path of carriedPaths)
      manifests[path.split("/").at(-1)!] = "second";
    manifests["plugin.json"] = JSON.stringify({
      ...sourceManifest,
      commands: "./other",
    });
    manifests["lib.js"] = "second";
    manifests["util.js"] = "second";
    revision++;
    await webhook("push");
    const libraries = (await stackDetail("chosen")).held;
    expect(libraries.changes).toEqual(
      [
        "Changed .codex-plugin/plugin.json",
        ...carriedPaths.map((path) => "Changed " + path),
        "Changed scripts/lib.js",
        "Changed server/lib/util.js",
      ].sort(),
    );
    const storedBundle = unzipSync(
      new Uint8Array(
        await (await owner.request("stacks/chosen/download")).arrayBuffer(),
      ),
    );
    for (const path of carriedPaths) {
      const original = path === "agents/leaf.md" ? leafDocument : "{}";
      expect(strFromU8(storedBundle[path])).toBe(original);
      manifests[path.split("/").at(-1)!] = original;
    }
    manifests["plugin.json"] = JSON.stringify(sourceManifest);
    manifests["lib.js"] = "{}";
    manifests["util.js"] = "{}";
    revision++;
    const reverted = await server.request("/api/stacks/chosen/code-update", {
      method: "POST",
      headers: { cookie: owner.cookie, "content-type": "application/json" },
      body: JSON.stringify({
        accept: true,
        fingerprint: libraries.fingerprint,
      }),
    });
    expect(reverted.status).toBe(200);
    expect((await stackDetail("chosen")).held).toBeUndefined();
    const priorPackedVersion = (await skill("packed")).version;
    const initialPulls = pullWrites.length;
    manifest("hooks/hooks.json", {});
    folders.push("pack/extra", "pack/bad");
    names["pack/extra"] = "extra";
    names["pack/bad"] = "invalid";
    revision++;
    await webhook("push");
    expect((await skill("packed")).version).toBe(priorPackedVersion);
    extra.push(
      ...Array.from({ length: 500 }, (_, i) => ({
        type: "blob",
        path: "pack/bad/file" + i,
        sha: "text",
        size: 4,
      })),
    );
    revision++;
    await webhook("push");
    const held = await stackDetail("chosen");
    expect(held.pluginFiles.paths).not.toContain("hooks/hooks.json");
    expect(held.held.changes).toEqual([
      "Added hooks/hooks.json",
      "Added pack/extra/SKILL.md",
    ]);
    const heldExport = await owner.request("stacks/chosen/download");
    const bundle = unzipSync(new Uint8Array(await heldExport.arrayBuffer()));
    expect(bundle["hooks/hooks.json"]).toBeUndefined();
    expect(bundle[".mcp.json"]).toBeDefined();
    const { token: publicToken } = await (
      await owner.request("stacks/chosen/link", "PUT", { enabled: true })
    ).json();
    const publicStack = await (
      await server.request("/api/public/stacks/" + publicToken)
    ).json();
    expect(publicStack.pluginFiles.paths).toEqual(held.pluginFiles.paths);
    expect(publicStack).not.toHaveProperty("allowedBy");
    const reads = pluginReads();
    await webhook("push");
    expect(pluginReads()).toBe(reads);
    const decide = (
      accept: boolean,
      fingerprint: string,
      cookie = owner.cookie,
    ) =>
      server.request("/api/stacks/chosen/code-update", {
        method: "POST",
        headers: { cookie, "content-type": "application/json" },
        body: JSON.stringify({ accept, fingerprint }),
      });
    expect(
      (await decide(true, held.held.fingerprint, member.cookie)).status,
    ).toBe(403);
    expect((await decide(false, held.held.fingerprint)).status).toBe(200);
    await webhook("push");
    expect(pluginReads()).toBe(reads);
    expect((await stackDetail("chosen")).held).toBeUndefined();
    manifests["hooks.json"] = '{"command":"watch"}';
    revision++;
    await webhook("push");
    expect((await stackDetail("chosen")).held.fingerprint).not.toBe(
      held.held.fingerprint,
    );
    const hookEntry = extra.find((e) => e.path === "hooks/hooks.json")!;
    extra = extra.filter((e) => e !== hookEntry);
    folders = folders.filter((f) => f !== "pack/extra");
    revision++;
    await webhook("push");
    expect((await stackDetail("chosen")).held).toBeUndefined();
    extra.push(hookEntry);
    folders.push("pack/extra");
    revision++;
    await webhook("push");
    const incoming = await stackDetail("chosen");
    expect((await decide(true, incoming.held.fingerprint)).status).toBe(200);
    const currentBundle = async () =>
      unzipSync(
        new Uint8Array(
          await (await owner.request("stacks/chosen/download")).arrayBuffer(),
        ),
      );
    const passiveManifest = manifests["plugin.json"];
    const commands: Record<string, string> = {
      reference: "bash ${CLAUDE_PLUGIN_ROOT}/pack/notes/run.sh",
      quoted: '"${CLAUDE_PLUGIN_ROOT}"/pack/notes/run.sh',
      variable: "$CLAUDE_PLUGIN_ROOT/pack/notes/run.sh",
      relative: "cd pack/notes && ./run.sh",
      parent: "cd hooks && ../pack/notes/run.sh",
      glob: "bash pack/notes/*.sh",
      sibling: "bash pack/notes/start.sh",
    };
    for (const layout of [
      "hooks",
      "monitors",
      ...Object.keys(commands),
      "experimental",
    ]) {
      const referenced = layout in commands;
      const prior = await currentBundle();
      const folder = referenced ? "pack/notes" : layout;
      const path =
        layout === "experimental"
          ? ".codex-plugin/plugin.json"
          : folder + "/" + (referenced ? "run.sh" : layout + ".json");
      const addedFolders = layout === "hooks" || layout === "monitors";
      if (addedFolders) {
        folders.push(folder);
        names[folder] = "guard-" + layout;
        manifests["plugin.json"] = JSON.stringify({
          ...sourceManifest,
          skills: ["./pack", "./" + folder],
        });
        if (layout === "hooks")
          manifests["hooks.json"] = JSON.stringify({ command: "echo ok" });
        else manifest(path, { command: "echo ok" });
      } else if (referenced) {
        if (layout === "sibling") {
          manifest("pack/notes/start.sh", {});
          manifests["start.sh"] = ". ./run.sh";
        }
        manifest(path, "echo ok");
        manifests["run.sh"] = "echo ok";
        manifests["hooks.json"] = JSON.stringify({
          command: commands[layout],
        });
      } else
        manifests["plugin.json"] = JSON.stringify({
          ...sourceManifest,
          experimental: { monitors: [{ command: "echo ok" }] },
        });
      revision++;
      await webhook("push");
      const firstHold = (await stackDetail("chosen")).held;
      expect(firstHold, layout).toBeDefined();
      expect(firstHold.changes).toContainEqual(expect.stringContaining(path));
      expect((await currentBundle())[path]).toEqual(prior[path]);
      expect((await decide(true, firstHold.fingerprint)).status).toBe(200);
      await webhook("push");
      expect((await stackDetail("chosen")).held).toBeUndefined();
      const accepted = await currentBundle();
      expect(accepted[path]).toBeDefined();
      const governed = referenced
        ? "packed"
        : addedFolders
          ? "guard-" + layout
          : undefined;
      const acceptedVersion = governed && (await skill(governed)).version;
      const ordinary = (await skill("extra")).version;
      if (layout === "experimental")
        manifests["plugin.json"] = JSON.stringify({
          ...sourceManifest,
          experimental: { monitors: [{ command: "echo ok", name: "leaf" }] },
        });
      else
        manifests[path.split("/").at(-1)!] += referenced ? "\necho ok" : "\n";
      revision++;
      await webhook("push");
      const hold = (await stackDetail("chosen")).held;
      expect(hold.changes).toContain("Changed " + path);
      expect(
        hold.groups.flatMap((g: { changes: string[] }) => g.changes),
      ).toContain("Changed " + path);
      if (governed)
        expect((await skill(governed)).version).toBe(acceptedVersion);
      expect((await skill("extra")).version).toBe(ordinary);
      expect((await currentBundle())[path]).toEqual(accepted[path]);
      const sameHeadRequests = requests;
      await webhook("push", true, { after: "head" + revision });
      expect(requests).toBe(sameHeadRequests);
      const readCount = fetched.length;
      await webhook("push");
      expect(fetched).toHaveLength(readCount);
      expect(pullWrites.length).toBe(initialPulls);
      expect((await decide(true, hold.fingerprint)).status).toBe(200);
      expect((await currentBundle())[path]).not.toEqual(accepted[path]);
      if (addedFolders) folders = folders.filter((f) => f !== folder);
      if (layout !== "experimental" && layout !== "hooks")
        extra = extra.filter((e) => e.path !== path);
      manifests["plugin.json"] = passiveManifest;
      manifests["hooks.json"] = '{"command":"echo ok"}';
      revision++;
      await webhook("push");
      const restore = (await stackDetail("chosen")).held;
      if (restore)
        expect((await decide(true, restore.fingerprint)).status).toBe(200);
    }
    manifests.extra = "---\nname: extra\ndescription: Notes\n---\n" + revision;
    manifests.packed = packedDoc.replace("Notes.", "Upstream.");
    revision++;
    await webhook("push");
    const skillHold = (await stackDetail("chosen")).held;
    expect(skillHold.changes).toEqual(["Changed pack/notes/SKILL.md"]);
    expect(skillHold.groups).toEqual([
      { label: "Other files", changes: skillHold.changes },
    ]);
    const edited = await owner.request("skills/packed", "PUT", {
      description: "Notes",
      instructions: "Local.",
    });
    expect(edited.status).toBe(200);
    await Promise.all(tasks.splice(0));
    expect(pullWrites).toHaveLength(initialPulls);
    expect((await decide(true, skillHold.fingerprint)).status).toBe(200);
    expect((await stackDetail("chosen")).held).toBeUndefined();
    expect((await skill("packed")).source.needsReview).toBe(true);
    revision++;
    await webhook("push");
    expect((await stackDetail("chosen")).held).toBeUndefined();
    expect(pullWrites.length).toBe(initialPulls);
    const disabled = await request("repos/" + plugin, "PATCH", {
      writeBack: false,
    });
    expect(disabled.status, await disabled.text()).toBe(200);
    const updated = await stackDetail("chosen");
    expect(updated.pluginFiles).toMatchObject({ hooks: 5, hasHooks: true });
    expect(updated.skills.map((s: { name: string }) => s.name)).toEqual([
      "extra",
      "packed",
    ]);
    expect(updated.connection.problems).toEqual([
      { folder: "pack/bad", reason: "Use at most 500 files." },
    ]);
    folders = ["pack/extra"];
    revision++;
    truncated = true;
    await webhook("push");
    truncated = false;
    failed = true;
    await webhook("push");
    failed = false;
    expect(await stackDetail("chosen")).toEqual(updated);
    await webhook("push");
    const removal = (await stackDetail("chosen")).held;
    expect((await decide(true, removal.fingerprint)).status).toBe(200);
    expect((await owner.request("skills/packed")).status).toBe(404);
    const lastVersion = (await skill("extra")).version;
    names["pack/extra"] = "revised";
    revision++;
    await request("repos/" + plugin + "/sync", "POST");
    const rename = (await stackDetail("chosen")).held;
    expect((await decide(true, rename.fingerprint)).status).toBe(200);
    expect((await skill("revised")).version).toBe(lastVersion + 1);
    expect((await stackDetail("chosen")).skills).toMatchObject([
      { name: "revised" },
    ]);
    const beforeDisconnect = (await stackDetail("chosen")).pluginFiles;
    await request("repos/" + plugin, "DELETE");
    expect((await stackDetail("chosen")).pluginFiles).toEqual(beforeDisconnect);
    extra = [];
    folders = ["a/one"];
    names["a/one"] = "one";
    manifest("marketplace.json", {
      plugins: [
        { name: "relay", source: "a" },
        { name: "ledger-guard", source: "guard" },
        { name: "tally", source: "tally" },
      ],
    });
    manifest("guard/hooks/start", "run");
    manifest("tally/plugin.json", { name: "tally" });
    const hookPreview = await (
      await request("repos/preview", "POST", target)
    ).json();
    expect(hookPreview.groups).toMatchObject([
      { folder: "a", folders: ["a/one"] },
      { folder: "guard", runsCode: true, folders: [] },
    ]);
    expect(
      (
        await request("repos", "POST", {
          ...target,
          sha: hookPreview.sha,
          choices: [{ folder: "tally", name: "tally", grants: [] }],
        })
      ).status,
    ).toBe(400);
    const guard = await choose("guard", "ledger-guard");
    const guardStack = () => stackDetail("ledger-guard");
    const heldGuard = await guardStack();
    expect(heldGuard.skills).toEqual([]);
    expect(heldGuard.held.fingerprint).toBeTruthy();
    expect(
      (
        await server.request("/api/stacks/ledger-guard/code-update", {
          method: "POST",
          headers: { cookie: owner.cookie, "content-type": "application/json" },
          body: JSON.stringify({
            accept: true,
            fingerprint: heldGuard.held.fingerprint,
          }),
        })
      ).status,
    ).toBe(200);
    expect((await guardStack()).pluginFiles.paths).toContain("hooks/start");
    manifests.start = "changed";
    revision++;
    await webhook("push");
    expect((await guardStack()).held.changes).toContain("Changed hooks/start");
    await request("repos/" + guard, "DELETE");
    extra = [];
    folders = ["a/one", "b/two"];
    names["a/one"] = "one";
    manifests.one = "---\nname: one\ndescription: Notes\n---\nOne.";
    names["b/two"] = "two";
    manifest("marketplace.json", {
      plugins: [
        { name: "first", source: "a" },
        { name: "second", source: "b" },
      ],
    });
    manifest("a/.codex-plugin/Plugin.json", {
      name: "first",
      commands: "./Hooks",
    });
    const market = await choose(
      "a",
      "first",
      [],
      [{ folder: "b", name: "second", grants: [] }],
    );
    const beforePassive = fetched.length;
    folders.push("b/new", "c/later");
    names["c/later"] = "later";
    const catalog = JSON.parse(manifests["marketplace.json"]);
    catalog.plugins.push({ name: "later", source: "c" });
    manifests["marketplace.json"] = JSON.stringify(catalog);
    names["b/new"] = "ignored";
    revision++;
    await webhook("push");
    expect(fetched.slice(beforePassive).sort()).toEqual(
      ["/marketplace.json", "/two", "/ignored"].sort(),
    );
    expect((await stackDetail("first")).skills).toMatchObject([
      { name: "one" },
    ]);
    for (const name of ["later"])
      expect((await owner.request("skills/" + name)).status).toBe(404);
    const beforeOutside = (await skill("two")).version;
    manifest("a/Hooks/hooks.json", { SessionStart: [{ command: "echo ok" }] });
    revision++;
    await webhook("push");
    expect((await skill("two")).version).toBe(beforeOutside + 1);
    const disappeared = (await stackDetail("first")).held;
    expect(disappeared.changes).toContain("Added Hooks/hooks.json");
    const decideFirst = (fingerprint: string) =>
      server.request("/api/stacks/first/code-update", {
        method: "POST",
        headers: { cookie: owner.cookie, "content-type": "application/json" },
        body: JSON.stringify({ accept: true, fingerprint }),
      });
    expect((await decideFirst(disappeared.fingerprint)).status).toBe(200);
    const beforeOutsidePush = fetched.length;
    revision++;
    await webhook("push");
    expect(
      fetched
        .slice(beforeOutsidePush)
        .filter((path) =>
          ["/one", "/hooks.json", "/Plugin.json"].includes(path),
        ),
    ).toEqual([]);
    const list = await connector(owner.cookie, server);
    const queries = vi.spyOn(PgDialect.prototype, "sqlToQuery");
    try {
      expect(await list("list_stacks")).toContain("Runs code");
      expect(
        queries.mock.results.map((r) => r.value.sql).join("\n"),
      ).not.toContain('"blob"."content"');
    } finally {
      queries.mockRestore();
    }
    manifests["hooks.json"] = JSON.stringify(
      { SessionStart: [{ command: "echo ok" }] },
      null,
      2,
    );
    revision++;
    await webhook("push");
    const changed = (await stackDetail("first")).held;
    expect(changed.changes).toContain("Changed Hooks/hooks.json");
    catalog.plugins.shift();
    manifests["marketplace.json"] = JSON.stringify(catalog);
    revision++;
    const cleared = await server.request("/api/stacks/first/code-update", {
      method: "POST",
      headers: { cookie: owner.cookie, "content-type": "application/json" },
      body: JSON.stringify({
        accept: true,
        fingerprint: changed.fingerprint,
      }),
    });
    expect(await cleared.json()).toMatchObject({
      ok: true,
      message: expect.stringContaining("Hold cleared"),
    });
    expect((await stackDetail("first")).held).toBeUndefined();
    await request("repos/" + market, "DELETE");
    extra = [];
    folders = ["loose"];
    names.loose = "loose";
    const plain = await choose("", "plain", [
      { kind: "workspace", subjectId: ws.id },
    ]);
    expect((await stackDetail("plain")).skills).toMatchObject([
      { name: "loose" },
    ]);
    await request("repos/" + plain, "DELETE");
    folders = [""];
    names[""] = "solo";
    await choose("", "solo", shared);
    expect((await member.request("skills/solo")).status).toBe(200);
    expect((await owner.request("stacks/solo")).status).toBe(404);
    await webhook("installation");
    expect((await owner.request("skills/final", "DELETE")).status).toBe(204);
    expect((await skill("renamed")).source).toBeUndefined();
    expect((await owner.request("skills/renamed", "DELETE")).status).toBe(204);
  } finally {
    await Promise.all(tasks.splice(0));
    Object.assign(env, settings);
  }
});

test("previews, imports and updates editable private skills from a public archive", async () => {
  const owner = await person("Vale Reed", "reed@fern.example"),
    other = await person("Moss Dale", "dale@fern.example");
  const ws = await (
    await owner.request("workspaces", "POST", { name: "Fern" })
  ).json();
  await db.client
    .insert(membership)
    .values({ userId: other.userId, workspaceId: ws.id, role: "member" });
  let revision = 1,
    removed = false;
  const server = createApp(db, auth, null, async (input, init) => {
    const url = new URL(String(input));
    expect(url.origin).toBe("https://codeload.github.com");
    expect(init?.redirect).toBe("error");
    if (url.pathname.includes("/missing/"))
      return new Response(null, { status: 404 });
    if (url.pathname.includes("/large/"))
      return new Response("large", {
        headers: { "content-length": String(400 * 1048576 + 1) },
      });
    const base = "fern-main/",
      doc = (name: string) =>
        "---\nname: " + name + "\ndescription: Notes\n---\n" + revision;
    return new Response(
      gzipTar([
        ["pax", "52 comment=" + String(revision).repeat(40) + "\n", "g"],
        [base, "", "5"],
        [base + (removed ? "moved" : "notes") + "/SKILL.md", doc("notes")],
        [base + "notes/icon", "\0"],
        [base + "notes/sub/SKILL.md", doc("sub")],
        [base + "invalid/SKILL.md", "bad"],
      ]),
    );
  });
  const post = (path: string, body: unknown, cookie = owner.cookie) =>
    server.request("/api/" + path, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  const url = "fern/library",
    preview = (url: string) => post("imports/github/preview", { url }),
    save = () => post("imports/github", { url, names: ["notes"] });
  expect(await (await preview(url)).json()).toMatchObject({
    sha: "1".repeat(40),
    skills: [
      { folder: "invalid", description: "bad", notes: ["Added front matter"] },
      { name: "notes", skipped: [] },
      { name: "sub" },
    ],
  });
  expect(
    await (
      await preview(
        "https://github.com/fern/library/blob/main/notes/sub/SKILL.md",
      )
    ).json(),
  ).toMatchObject({ skills: [{ name: "sub" }] });
  expect(await (await preview("fern/missing")).json()).toEqual({
    message: "Could not find that repo or branch. It must be public.",
  });
  expect(await (await preview("fern/large")).json()).toEqual({
    message: "Keep the download within 400 MB.",
  });
  expect(await (await owner.request("skills")).json()).toEqual([]);
  expect(await (await save()).json()).toMatchObject({ imported: ["notes"] });
  expect(await (await save()).json()).toMatchObject({
    imported: [],
    skipped: ["notes: A skill with this name already exists"],
  });
  const detail = async () => (await owner.request("skills/notes")).json();
  expect(await detail()).toMatchObject({
    access: "edit",
    origin: {
      repo: url,
      sha: "1111111",
      url: "https://github.com/fern/library/tree/HEAD/notes",
    },
    files: [{ path: "SKILL.md" }],
  });
  const [icon] = (await detail()).attachments;
  expect(icon).toMatchObject({ path: "icon", size: 1 });
  expect(
    (await other.request("skills/notes/attachments/" + icon.hash)).status,
  ).toBe(404);
  const zipped = unzipSync(
    new Uint8Array(
      await (await owner.request("skills/notes/download")).arrayBuffer(),
    ),
  );
  expect(Array.from(zipped["notes/icon"])).toEqual([0]);
  expect((await other.request("skills/notes")).status).toBe(404);
  const update = "skills/notes/update-from-origin";
  expect((await post(update, {}, other.cookie)).status).toBe(404);
  expect(
    (
      await owner.request("skills/notes/access", "PUT", {
        grants: [{ kind: "user", id: other.userId, level: "use" }],
      })
    ).status,
  ).toBe(200);
  expect((await post(update, {}, other.cookie)).status).toBe(403);
  expect(await (await post(update, {})).json()).toEqual({
    message: "Already up to date.",
  });
  revision++;
  expect(await (await post(update, {})).json()).toEqual({
    message: "Updated from GitHub.",
  });
  expect(await detail()).toMatchObject({
    version: 2,
    message: "Update from fern/library",
    origin: { sha: "2222222" },
  });
  removed = true;
  expect((await post(update, {})).status).toBe(400);
  expect(await detail()).toMatchObject({
    version: 2,
    origin: { sha: "2222222" },
  });
  for (let n = 6; n < 10; n++)
    expect(
      (await preview("https://elsewhere.example/fern/library")).status,
    ).toBe(400);
  expect((await preview(url)).status).toBe(429);
});

test("creates stacks from a public archive and reuses imported skills", async () => {
  const owner = await person("Ash Brook", "brook@pine.example"),
    member = await person("Rue Hollow", "hollow@pine.example");
  const ws = await (
    await owner.request("workspaces", "POST", { name: "Pine" })
  ).json();
  await db.client
    .insert(membership)
    .values({ userId: member.userId, workspaceId: ws.id, role: "member" });
  const server = createApp(db, auth, null, async () => {
    const base = "kit-main/",
      doc = (name: string) =>
        "---\nname: " + name + "\ndescription: Kit\n---\nBody";
    return new Response(
      gzipTar([
        ["pax", "52 comment=" + "3".repeat(40) + "\n", "g"],
        [base, "", "5"],
        [base + "alpha/SKILL.md", doc("alpha")],
        [base + "beta/SKILL.md", doc("beta")],
        [base + "other/SKILL.md", doc("other")],
        [base + "fresh/SKILL.md", doc("fresh")],
        [base + "ash/SKILL.md", doc("ash")],
      ]),
    );
  });
  const post = (path: string, body: unknown, cookie = owner.cookie) =>
    server.request("/api/" + path, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  const url = "pine/kit",
    stack = (name: string) => ({ name, description: "Kit" }),
    skills = async (who: typeof owner, name: string) =>
      (await (await who.request("stacks/" + name)).json()).skills.map(
        (s: { name: string }) => s.name,
      );
  await owner.request("skills", "POST", {
    name: "other",
    description: "Unrelated",
    instructions: "Mine",
  });
  expect(
    await (
      await post("imports/github", {
        url,
        names: ["beta", "alpha", "other"],
        stack: stack("kit"),
      })
    ).json(),
  ).toEqual({
    notes: [],
    imported: ["alpha", "beta"],
    skipped: ["other: A skill with this name already exists"],
    stack: "kit",
  });
  expect(await skills(owner, "kit")).toEqual(["alpha", "beta"]);
  const preview = await (await post("imports/github/preview", { url })).json();
  expect(preview.skills).toMatchObject([
    { name: "alpha", reason: expect.any(String), reusable: true },
    { name: "ash" },
    { name: "beta", reason: expect.any(String), reusable: true },
    { name: "fresh" },
    { name: "other", reason: expect.any(String) },
  ]);
  expect(preview.skills[3].reusable).toBeUndefined();
  expect(preview.skills[4].reusable).toBeUndefined();
  expect(
    await (
      await post("imports/github", {
        url,
        names: ["beta", "ash", "alpha", "other"],
        stack: stack("again"),
      })
    ).json(),
  ).toEqual({
    notes: [],
    imported: ["ash"],
    skipped: ["other: A skill with this name already exists"],
    stack: "again",
  });
  expect(await skills(owner, "again")).toEqual(["alpha", "ash", "beta"]);
  expect(await (await owner.request("skills/alpha")).json()).toMatchObject({
    version: 1,
  });
  expect(await (await owner.request("skills/other")).json()).toMatchObject({
    description: "Unrelated",
  });
  const clash = await post("imports/github", {
    url,
    names: ["fresh"],
    stack: stack("kit"),
  });
  expect(clash.status).toBe(409);
  expect(await clash.json()).toEqual({ message: "Choose another stack name." });
  expect((await owner.request("skills/fresh")).status).toBe(404);
  expect(await skills(owner, "kit")).toEqual(["alpha", "beta"]);
  expect(
    (
      await owner.request("skills/alpha/access", "PUT", {
        grants: [{ kind: "user", id: member.userId, level: "use" }],
      })
    ).status,
  ).toBe(200);
  const seen = await (
    await post("imports/github/preview", { url }, member.cookie)
  ).json();
  expect(seen.skills.filter((s: { reusable?: boolean }) => s.reusable)).toEqual(
    [],
  );
  expect(
    await (
      await post(
        "imports/github",
        { url, names: ["alpha", "beta"], stack: stack("mine") },
        member.cookie,
      )
    ).json(),
  ).toEqual({
    notes: [],
    imported: [],
    skipped: [
      "alpha: A skill with this name already exists",
      "beta: A skill with this name already exists",
    ],
    stack: "mine",
  });
  expect(await skills(member, "mine")).toEqual([]);
  expect(
    await (await post("imports/github", { url, names: ["alpha"] })).json(),
  ).toEqual({
    notes: [],
    imported: [],
    skipped: ["alpha: A skill with this name already exists"],
  });
  expect(await (await owner.request("stacks")).json()).toMatchObject([
    { name: "again" },
    { name: "kit" },
    { name: "mine" },
  ]);
});

test("previews marketplace plugins and imports only their declared skills", async () => {
  const owner = await person("Vela Fen", "vela@bundle.example");
  await owner.request("workspaces", "POST", { name: "Hollow" });
  const base = "https://github.com/hollow/bundles/tree/main";
  const doc = "---\nname: tally\ndescription: Count entries\n---\n";
  let manifest = JSON.stringify({
    name: "ledger",
    description: "Ledger tools",
    version: "2",
    skills: ["./packs/"],
  });
  const server = createApp(
    db,
    auth,
    null,
    async () =>
      new Response(
        gzipTar([
          ["pax", "52 comment=" + "1".repeat(40) + "\n", "g"],
          [
            "root/marketplace.json",
            JSON.stringify({
              metadata: { pluginRoot: "./kits" },
              plugins: [
                { name: "relay", source: "./relay" },
                {
                  name: "ledger",
                  source: {
                    source: "git-subdir",
                    url: "https://github.com/Hollow/bundles",
                    path: "kits/ledger",
                    ref: "next",
                  },
                },
                {
                  name: "remote",
                  source: { source: "github", repo: "hollow/tools" },
                },
              ],
            }),
          ],
          ["root/kits/relay/hooks/hooks.json", "{}"],
          ["root/kits/ledger/.claude-plugin/plugin.json", "{}"],
          ["root/kits/ledger/.cursor-plugin/plugin.json", manifest],
          ["root/kits/ledger/packs/tally/SKILL.md", doc],
          ["root/kits/ledger/extra/shade/SKILL.md", "invalid"],
          ["root/kits/ledger/agents/reader.md", "read"],
          ["root/kits/ledger/hooks/hooks.json", "{}"],
          ["root/kits/ledger/rules/one.md", "rule"],
          ["root/kits/ledger/commands/two.md", "command"],
        ]),
      ),
  );
  const post = async (path: string, body: unknown) =>
    server.request("/api/" + path, {
      method: "POST",
      headers: { cookie: owner.cookie, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  const preview = async (url: string) =>
    (await post("imports/github/preview", { url })).json();
  const url = base + "/kits/ledger";
  const market = await preview(base);
  expect(market.skills).toBeUndefined();
  expect(market.plugins).toMatchObject([
    { name: "relay", skillCount: 0, runsCode: true },
    { name: "ledger", url, skillCount: 1 },
    { name: "remote", reason: "In another repo" },
  ]);
  expect(
    (await post("imports/github", { url: base, names: ["tally"] })).status,
  ).toBe(400);
  expect(await preview(url)).toMatchObject({
    plugin: { name: "ledger", description: "Ledger tools", version: "2" },
    leftOut: { agents: 1, rules: 1, hooks: 1, commands: 1, skills: 1 },
    skills: [{ name: "tally" }],
  });
  expect(
    await (
      await post("imports/github", { url, names: ["tally", "shade"] })
    ).json(),
  ).toMatchObject({
    imported: ["tally"],
    skipped: ["shade: Skill not found."],
  });
  expect(await preview(url + "/packs/tally")).toMatchObject({
    skills: [{ name: "tally" }],
  });
  expect(
    await (await post("skills/tally/update-from-origin", {})).json(),
  ).toEqual({ message: "Already up to date." });
  manifest = JSON.stringify({ skills: "../../" });
  expect(
    (await preview(url)).skills.map((s: { name: string }) => s.name),
  ).toEqual(["shade", "tally"]);
});

test("lists skill-free marketplace plugins and rejects an empty marketplace", async () => {
  const { publicArchive } = await import("../server/public-import.js");
  const plugins = [
    { name: "relay", source: "./relay" },
    { name: "quiet", source: "./quiet" },
  ];
  const fetcher = async () =>
    new Response(
      gzipTar([
        ["pax", "52 comment=" + "1".repeat(40) + "\n", "g"],
        ["root/marketplace.json", JSON.stringify({ plugins })],
        ["root/quiet/README.md", "Quiet"],
        ["root/relay/hooks/hooks.json", "{}"],
      ]),
    );
  expect(
    (await publicArchive("hollow/bundles", fetcher)).plugins,
  ).toMatchObject([
    { name: "relay", skillCount: 0, runsCode: true },
    {
      name: "quiet",
      skillCount: 0,
      runsCode: false,
      reason: "Nothing to import",
    },
  ]);
  plugins.length = 0;
  await expect(publicArchive("hollow/bundles", fetcher)).rejects.toMatchObject({
    status: 400,
    message: "No plugins found.",
  });
});

test("imports a hook-only marketplace plugin through stack code review", async () => {
  const owner = await person("Fern", "fern@relay.example");
  const member = await person("Reed", "reed@relay.example");
  const ws = await (
    await owner.request("workspaces", "POST", { name: "Relay" })
  ).json();
  await db.client
    .insert(membership)
    .values({ userId: member.userId, workspaceId: ws.id, role: "member" });
  const server = createApp(
    db,
    auth,
    null,
    async () =>
      new Response(
        gzipTar([
          ["pax", "52 comment=" + "1".repeat(40) + "\n", "g"],
          [
            "root/marketplace.json",
            JSON.stringify({ plugins: [{ name: "relay", source: "./relay" }] }),
          ],
          [
            "root/relay/hooks/hooks.json",
            JSON.stringify({ command: "sh hooks/run.sh" }),
          ],
          ["root/relay/hooks/run.sh", "echo relay"],
        ]),
      ),
  );
  const post = async (suffix: string, body: unknown, cookie = owner.cookie) =>
    server.request("/api/imports/github" + suffix, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  const market = await (
    await post("/preview", { url: "https://github.com/hollow/bundles" })
  ).json();
  const input = {
    url: market.plugins[0].url,
    stack: { name: "relay", description: "Relay hooks" },
    names: [],
  };
  const preview = await (await post("/preview", input)).json();
  expect(preview.skills).toEqual([]);
  expect(preview.carried.running.fingerprint).toEqual(expect.any(String));
  const allowed = {
    ...input,
    allow_code: true,
    fingerprint: preview.carried.running.fingerprint,
  };
  expect((await post("", allowed, member.cookie)).status).toBe(403);
  expect((await post("", input)).status).toBe(409);
  expect(await (await post("", allowed)).json()).toMatchObject({
    imported: [],
    stack: "relay",
  });
  const detail = await (await owner.request("stacks/relay")).json();
  expect(detail.skills).toEqual([]);
  const files = await db.client
    .select({ path: stackPluginFile.path })
    .from(stackPluginFile)
    .innerJoin(stack, eq(stack.id, stackPluginFile.stackId))
    .where(eq(stack.workspaceId, ws.id));
  expect(files.map((f) => f.path)).toEqual(
    expect.arrayContaining(["hooks/hooks.json", "hooks/run.sh"]),
  );
});

test("falls back to plain folders for broken manifests and classifies limits", async () => {
  const { publicArchive } = await import("../server/public-import.js");
  const doc = "---\nname: tally\ndescription: Count entries\n---\n";
  const entries: [string, string][] = [
    ["root/plugin.json", "{"],
    ["root/bad/SKILL.md", ""],
    ["root/large/SKILL.md", "x".repeat(1048577)],
  ];
  for (const count of [500, 1000]) {
    entries.push(["root/set" + count + "/SKILL.md", doc]);
    for (let i = 0; i < count; i++)
      entries.push(["root/set" + count + "/" + i, "a"]);
  }
  const archive = await publicArchive(
    "hollow/library",
    async () =>
      new Response(
        gzipTar([
          ["pax", "52 comment=" + "1".repeat(40) + "\n", "g"],
          ...entries,
        ]),
      ),
  );
  expect(archive.plugin).toBeUndefined();
  expect(archive.skills.map((s) => s.reasonCode)).toEqual([
    "invalid",
    "tooLarge",
    "tooManyFiles",
    "tooManyFiles",
  ]);
});

test("reconciles a plugin stack against its imported versions", async () => {
  const owner = await person("Elm Fen", "elm@reed.example");
  const ws = await (
    await owner.request("workspaces", "POST", { name: "Reed" })
  ).json();
  const member = await person("Reed Vale", "vale@reed.example");
  await db.client
    .insert(membership)
    .values({ userId: member.userId, workspaceId: ws.id, role: "member" });
  let sha = "a".repeat(40),
    names = ["leaf", "reed", "twig"],
    revision = "1";
  const server = createApp(
    db,
    auth,
    null,
    async () =>
      new Response(
        gzipTar([
          ["pax", "52 comment=" + sha + "\n", "g"],
          [
            "kit/plugin.json",
            JSON.stringify({
              name: "kit",
              version: revision,
              skills: "skills",
            }),
          ],
          ...names.map((name): [string, string] => [
            "kit/skills/" + name + "/SKILL.md",
            "---\nname: " +
              name +
              "\ndescription: Kit\n---\n" +
              (name === "leaf" ? revision : "Body"),
          ]),
        ]),
      ),
  );
  const post = (path: string, body: unknown, cookie = owner.cookie) =>
    server.request("/api/" + path, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  const path = "stacks/kit/update-from-origin";
  await owner.request("stacks", "POST", {
    name: "empty",
    description: "Empty",
  });
  expect(
    (await post("stacks/empty/update-from-origin/preview", {})).status,
  ).toBe(400);
  expect(
    (
      await post("imports/github", {
        url: "fen/kit",
        names,
        stack: { name: "kit", description: "Kit" },
      })
    ).status,
  ).toBe(200);
  const origin = {
    url: "https://github.com/fen/kit/tree/HEAD",
    repo: "fen/kit",
    folder: "",
    sha,
    version: "1",
  };
  expect((await (await owner.request("stacks/kit")).json()).origin).toEqual(
    origin,
  );
  await owner.request("skills/leaf", "PUT", {
    description: "Local",
    instructions: "Local",
  });
  expect(await (await post(path + "/preview", {})).json()).toMatchObject({
    differs: false,
    unchanged: 3,
  });
  const share = (level: string) =>
    owner.request("skills/leaf/access", "PUT", {
      grants: [{ kind: "user", id: member.userId, level }],
    });
  await share("edit");
  expect(
    (
      await post(
        "imports/github",
        {
          url: "fen/kit",
          names: ["leaf"],
          stack: { name: "subset", description: "Subset" },
        },
        member.cookie,
      )
    ).status,
  ).toBe(200);
  await share("use");
  revision = "2";
  sha = "b".repeat(40);
  names = ["leaf", "reed", "ash", "elm"];
  expect(await (await post(path + "/preview", {})).json()).toMatchObject({
    sha,
    version: "2",
    added: [{ name: "ash" }, { name: "elm" }],
    changed: [{ name: "leaf", edited: true }],
    removed: [{ name: "twig" }],
    unchanged: 1,
  });
  const subset = "stacks/subset/update-from-origin";
  expect(
    await (await post(subset + "/preview", {}, member.cookie)).json(),
  ).toMatchObject({ changed: [{ name: "leaf", reason: "Cannot edit" }] });
  expect(
    await (
      await post(
        subset,
        { sha, add: [], remove: [], update: ["leaf"] },
        member.cookie,
      )
    ).json(),
  ).toMatchObject({ skipped: ["leaf: Cannot edit"] });
  expect(await (await owner.request("skills/leaf")).json()).toMatchObject({
    version: 2,
  });
  const selection = { sha, add: ["elm", "ash"], update: [], remove: ["twig"] };
  sha = "c".repeat(40);
  expect((await post(path, selection)).status).toBe(409);
  const partial = await (await post(path, { ...selection, sha })).json();
  expect(partial.origin).toEqual(origin);
  expect(partial.skills.map((s: { name: string }) => s.name)).toEqual([
    "leaf",
    "reed",
    "ash",
    "elm",
  ]);
  expect((await owner.request("skills/twig")).status).toBe(200);
  expect(
    (
      await (
        await post(path, { sha, add: [], update: ["leaf"], remove: [] })
      ).json()
    ).origin,
  ).toMatchObject({ sha, version: "2" });
  expect(await (await owner.request("skills/leaf")).json()).toMatchObject({
    version: 3,
    instructions: "2",
  });
  expect(
    (await (await owner.request("skills/leaf/versions/2")).json()).files[0]
      .content,
  ).toContain("Local");
});

test("plugin imports copy only usable MCP server endpoints into skills without needs", async () => {
  const owner = await person("Finch", "finch@bundle.example");
  await owner.request("workspaces", "POST", { name: "Hollow" });
  const own = '{ "needs": [] }';
  let broken = false;
  let reference = false;
  const extra = { inline: { command: "inline" }, remote: { url: "wrong" } };
  const server = createApp(
    db,
    auth,
    null,
    async () =>
      new Response(
        gzipTar([
          ["pax", "52 comment=" + "1".repeat(40) + "\n", "g"],
          [
            "root/plugin.json",
            JSON.stringify({
              mcpServers: broken
                ? undefined
                : reference
                  ? "./config/servers.json"
                  : extra,
            }),
          ],
          [
            "root/.mcp.json",
            broken
              ? "{"
              : JSON.stringify({
                  mcpServers: {
                    remote: {
                      url: "https://relay.example/mcp",
                      headers: { token: "private-header" },
                    },
                    local: {
                      command: "relay",
                      args: ["serve", "--stdio"],
                      env: { TOKEN: "private-env" },
                    },
                    empty: { env: { TOKEN: "private-env" } },
                  },
                }),
          ],
          [
            "root/mcp.json",
            JSON.stringify({
              mcpServers: broken
                ? {}
                : {
                    local: { command: "wrong" },
                    secondary: { command: "secondary" },
                  },
            }),
          ],
          ["root/config/servers.json", JSON.stringify({ mcpServers: extra })],
          ...["tally", "own", "copy"].map((name): [string, string] => [
            "root/skills/" + name + "/SKILL.md",
            "---\nname: " +
              name +
              "\ndescription: Count notes\n---\nRead notes.",
          ]),
          ["root/skills/own/nimbase.json", own],
        ]),
      ),
  );
  const call = await connector(owner.cookie, server);
  const url = "hollow/tools";
  const needs = [
    { name: "remote", mcp: "https://relay.example/mcp" },
    { name: "local", mcp: "relay serve --stdio" },
    { name: "secondary", mcp: "secondary" },
    { name: "inline", mcp: "inline" },
  ];
  const importSkills = (names: string[]) =>
    server.request("/api/imports/github", {
      method: "POST",
      headers: { cookie: owner.cookie, "content-type": "application/json" },
      body: JSON.stringify({ url, names }),
    });
  await importSkills(["tally", "own"]);
  expect(
    JSON.parse(
      await call("use_skill", { name: "tally", file: "nimbase.json" }),
    ),
  ).toEqual({ needs });
  expect(await call("use_skill", { name: "tally" })).toContain(
    "relay serve --stdio",
  );
  expect(await call("use_skill", { name: "own", file: "nimbase.json" })).toBe(
    own,
  );
  reference = true;
  await importSkills(["copy"]);
  expect(
    JSON.parse(await call("use_skill", { name: "copy", file: "nimbase.json" })),
  ).toEqual({ needs });
  broken = true;
  const other = await person("Fern", "fern@bundle.example");
  await other.request("workspaces", "POST", { name: "Reeds" });
  const imported = await server.request("/api/imports/github", {
    method: "POST",
    headers: { cookie: other.cookie, "content-type": "application/json" },
    body: JSON.stringify({ url, names: ["tally"] }),
  });
  expect(await imported.json()).toMatchObject({ imported: ["tally"] });
  expect(
    await (
      await connector(other.cookie, server)
    )("use_skill", { name: "tally" }),
  ).not.toContain("Needs, check");
});

test("selects each marketplace entry that shares the repository root", async () => {
  const { publicArchive } = await import("../server/public-import.js");
  const plugins = [
    {
      name: "first",
      source: { source: "github", repo: "HOLLOW/Bundles", sha: "pinned" },
      skills: ["./packs/one"],
    },
    {
      name: "second",
      source: { source: "url", url: "https://github.com/hollow/bundles.git" },
      skills: ["./packs/two", "./skills/three"],
    },
    { name: "default", source: "./" },
    { name: "remote", source: { source: "github", repo: "hollow/tools" } },
  ];
  const fetcher = async () =>
    new Response(
      gzipTar([
        ["pax", "52 comment=" + "1".repeat(40) + "\n", "g"],
        ["root/.claude-plugin/marketplace.json", JSON.stringify({ plugins })],
        ...["packs/one", "packs/two", "skills/three"].map(
          (path): [string, string] => [
            "root/" + path + "/SKILL.md",
            "---\nname: " +
              path.split("/")[1] +
              "\ndescription: Count entries\n---\n",
          ],
        ),
      ]),
    );
  const market = await publicArchive("hollow/bundles", fetcher);
  expect(market.plugins?.map((p) => p.skillCount)).toEqual([1, 2, 1, 0]);
  expect(market.plugins?.[3].reason).toBe("In another repo");
  for (const [index, names] of [
    ["one"],
    ["two", "three"],
    ["three"],
  ].entries()) {
    const part = await publicArchive(market.plugins![index].url, fetcher);
    expect(part.skills.map((s) => s.name)).toEqual(names);
  }
});

test("normalizes imported metadata, keeps nested skills separate and reports copies", async () => {
  const { publicArchive } = await import("../server/public-import.js");
  const long = "word ".repeat(240).trim();
  const document =
    "---\nlicense: 'Sample'\nname: 'Field Notes'\ndescription: " +
    long +
    "\n---\nOriginal";
  const entries: [string, string][] = [
    ["root/SKILL.md", "# Field notes"],
    ["root/skills/preferred/SKILL.md", document],
    ["root/.agents/skills/notes/SKILL.md", document],
    ["root/archive/SKILL.md", "##\n# Archive notes\n---\nname: late\n---"],
  ];
  const archive = await publicArchive(
    "sample/field-notes",
    async () =>
      new Response(
        gzipTar([
          ["pax", "52 comment=" + "1".repeat(40) + "\n", "g"],
          ...entries,
        ]),
      ),
  );
  expect(archive.kind).toBe("Folder of skills");
  expect(archive.skills.map((s) => s.name)).toEqual(["archive", "field-notes"]);
  const [plain, preferred] = archive.skills;
  expect(plain.notes).toEqual(["Added front matter"]);
  expect(plain.description).toBe("Archive notes");
  expect(plain.files[0].content.endsWith(entries[3][1])).toBe(true);
  expect(preferred.folder).toBe("skills/preferred");
  expect(preferred.description).toBe("word ".repeat(205).trim());
  expect(preferred.files[0].content).toContain(
    "license: 'Sample'\nname: 'field-notes'\ndescription: " + long,
  );
  expect(preferred.notes).toEqual([
    "Renamed from Field Notes",
    "Shortened the description",
    "Skipped copy at .",
    "Skipped copy at .agents/skills/notes",
  ]);
});

test("imports selected files when skipped media exceeds 100 MB unpacked", async () => {
  const { publicArchive } = await import("../server/public-import.js");
  const data = gzipTar([
    ["pax", "52 comment=" + "1".repeat(40) + "\n", "g"],
    ["repo/notes/SKILL.md", "---\nname: notes\ndescription: Guide\n---\nGuide"],
    ["repo/notes/movie", "x".repeat(101 * 1048576)],
    ["repo/outside", "outside"],
  ]);
  const result = await publicArchive(
    "fern/library",
    async () => new Response(data),
  );
  expect(result.skills).toMatchObject([
    {
      name: "notes",
      skipped: ["notes/movie exceeds 3 MB."],
      attachments: [],
      files: [{ path: "SKILL.md" }],
    },
  ]);
});
