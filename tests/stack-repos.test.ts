import { test, expect } from "vitest";
import { createHash, createHmac, generateKeyPairSync } from "node:crypto";
import { app, db, auth, person, connector } from "./app.js";
import { createApp } from "../server/app.js";
import { env } from "../server/env.js";
import {
  githubInstallation,
  membership,
  stackRepoSkill,
} from "../server/db/schema.js";
import { eq } from "drizzle-orm";
import { treeChanges } from "../server/stack-repos.js";
import { github, type TreeChange } from "../server/github.js";
import {
  stackRepos,
  stackRepoDetail,
  availableRepos,
} from "../shared/skills.js";

test("a stack binary replaces a destination symlink with a regular file", async () => {
  const blob = {
    path: "icon",
    size: 1,
    hash: "binary",
    bytes: Buffer.from([0]),
    executable: true,
  };
  const scan = {
    token: "token",
    branch: "main",
    head: {
      sha: "head",
      commit: {
        tree: { sha: "tree" },
        message: "Update",
        author: { name: "Aspen" },
      },
    },
    tree: {
      sha: "tree",
      truncated: false,
      tree: [{ path: "icon", sha: "old", type: "blob", mode: "120000" }],
    },
  };
  expect(
    await treeChanges(
      db.client,
      github(async () => Response.json({ sha: "new" })),
      "grove/kit",
      scan,
      "",
      [],
      [blob],
    ),
  ).toEqual([{ path: "icon", type: "blob", mode: "100755", sha: "new" }]);
});
test("delivers and reconciles stack copies through pull requests", async () => {
  const settings = { ...env };
  Object.assign(env, {
    GITHUB_APP_ID: "7",
    GITHUB_WEBHOOK_SECRET: "hook",
    GITHUB_APP_PRIVATE_KEY: generateKeyPairSync("rsa", { modulusLength: 2048 })
      .privateKey.export({ type: "pkcs8", format: "pem" })
      .toString(),
  });
  try {
    const owner = await person("Fern Vale", "fern@brackenmoor.example");
    const ws = await (
      await owner.request("workspaces", "POST", { name: "Brackenmoor" })
    ).json();
    const member = await person("Ash Vale", "ash@brackenmoor.example");
    await db.client
      .insert(membership)
      .values({ workspaceId: ws.id, userId: member.userId, role: "member" });
    await db.client.insert(githubInstallation).values({
      id: "7",
      workspaceId: ws.id,
      account: "brackenmoor",
      connectedBy: owner.userId,
    });
    const instructions = "First line\nMiddle line\nLast line";
    for (const name of ["guide", "notes"])
      expect(
        (
          await owner.request("skills", "POST", {
            name,
            description: "Notes",
            instructions,
            files: [{ path: "example.txt", content: "Example" }],
          })
        ).status,
      ).toBe(201);
    const bytes = Buffer.from([0, 127, 255]);
    const hash = createHash("sha256").update(bytes).digest("hex");
    await owner.request("blobs/prepare", "POST", [
      { hash, size: bytes.length },
    ]);
    expect(
      (
        await app.request("/api/blobs/" + hash, {
          method: "PUT",
          headers: { cookie: owner.cookie },
          body: bytes,
        })
      ).status,
    ).toBe(204);
    const firstGuide = await (await owner.request("skills/guide")).json();
    expect(
      (
        await owner.request("skills/guide/files", "PUT", {
          files: firstGuide.files,
          attachments: [
            { path: "icon", hash, size: bytes.length, executable: true },
          ],
          message: "Add icon",
        })
      ).status,
    ).toBe(200);
    await owner.request("stacks", "POST", { name: "kit", description: "Kit" });
    await owner.request("skills/reviewer/item", "POST", {
      kind: "agent",
      name: "reviewer",
      description: "Review",
      instructions: "Inspect.",
    });
    await owner.request("stacks/kit", "PUT", {
      skills: ["guide", "notes", "reviewer"],
    });
    const repos = ["ledger-api", "archive", "broken"].map((name, i) => ({
      id: i + 1,
      full_name: "brackenmoor/" + name,
      default_branch: "main",
      private: true,
    }));
    const path = ".claude/skills/guide/SKILL.md";
    const files: Record<string, string> = {},
      archive: Record<string, string> = {};
    const changes = new Map<string, TreeChange[]>();
    const patches = new Map<number, { title: string; body: string }>();
    let prs = 0;
    const writes: string[] = [];
    const mergedPulls = new Set<number>();
    const branches = new Set<number>();
    let ledgerPull = 0;
    let failBranchDelete = false;
    const tasks: Promise<void>[] = [];
    const fetcher: typeof fetch = async (input, init) => {
      const p = new URL(String(input)).pathname;
      const body = JSON.parse(String(init?.body ?? "{}"));
      if (p.endsWith("access_tokens"))
        return Response.json({ token: "installation" });
      if (p === "/installation/repositories")
        return Response.json({ repositories: repos, total_count: 3 });
      const repo = repos.find((r) => p.startsWith("/repos/" + r.full_name));
      if (!repo || repo.id === 3) return new Response(null, { status: 503 });
      const route = p.slice(7 + repo.full_name.length),
        store = repo.id === 1 ? files : archive;
      if (repo.id === 1 && init?.method !== "GET")
        writes.push(init?.method + " " + route);
      if (!route) return Response.json(repo);
      if (route === "/commits")
        return Response.json([
          {
            sha: "head",
            commit: {
              tree: { sha: "tree" },
              message: "Update",
              author: { name: "Fern" },
            },
          },
        ]);
      if (route === "/git/trees/tree")
        return Response.json({
          sha: "tree",
          truncated: false,
          tree: Object.keys(store).map((path) => ({
            path,
            sha: Buffer.from(path).toString("hex"),
            type: "blob",
            mode:
              path === ".claude/skills/guide"
                ? "120000"
                : path.endsWith("/icon") ||
                    (path.startsWith(".agents/") &&
                      path.endsWith("/example.txt"))
                  ? "100755"
                  : "100644",
          })),
        });
      if (route === "/git/blobs") {
        expect(body).toEqual({
          content: bytes.toString("base64"),
          encoding: "base64",
        });
        return Response.json({ sha: hash });
      }
      if (route.startsWith("/git/blobs/"))
        return Response.json({
          encoding: "base64",
          content: Buffer.from(
            store[Buffer.from(route.slice(11), "hex").toString()],
            "latin1",
          ).toString("base64"),
        });
      if (route === "/git/trees") {
        expect(body.base_tree).toBe("tree");
        changes.set(repo.full_name, body.tree);
        return Response.json({ sha: "next-tree" });
      }
      if (route === "/git/commits") {
        expect(body).toEqual({
          message: "Update kit skills",
          tree: "next-tree",
          parents: ["head"],
        });
        return Response.json({ sha: "next-head" });
      }
      if (route === "/git/refs") {
        expect(body.ref).toBe("refs/heads/nimbase/kit");
        if (branches.has(repo.id)) return new Response(null, { status: 422 });
        branches.add(repo.id);
        return Response.json({});
      }
      if (route === "/git/refs/heads/nimbase/kit") {
        if (init?.method === "DELETE") {
          if (failBranchDelete) return new Response(null, { status: 503 });
          branches.delete(repo.id);
          return new Response(null, { status: 204 });
        }
        expect(init?.method).toBe("PATCH");
        expect(body.force).toBe(true);
        return Response.json({});
      }
      if (route === "/pulls") {
        expect(body).toMatchObject({
          base: "main",
          head: "nimbase/kit",
          title: "Update kit skills",
        });
        patches.set(prs + 1, body);
        if (repo.id === 1) ledgerPull = prs + 1;
        return Response.json({
          number: ++prs,
          html_url: "https://example.org/pulls/" + prs,
        });
      }
      if (route.startsWith("/pulls/")) {
        const number = Number(route.slice(7)),
          merged = mergedPulls.has(number);
        if (init?.method === "PATCH") patches.set(number, body);
        return Response.json({
          number,
          html_url: "https://example.org/pulls/" + prs,
          state: merged ? "closed" : "open",
          merged,
        });
      }
      throw Error(route);
    };
    const server = createApp(db, auth, null, fetcher, (task) => {
      tasks.push(task);
    });
    const call = await connector(owner.cookie, server);
    const req = (
      suffix = "",
      method = "GET",
      body?: unknown,
      cookie = owner.cookie,
    ) =>
      server.request("/api/stacks/kit/repos" + suffix, {
        method,
        headers: { cookie, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    const action = async (suffix = "", method = "GET", body?: unknown) => {
      const res = await req(suffix, method, body);
      expect(res.status).toBe(200);
      return res.json();
    };
    const targets = (...ids: number[]) => ({
      repos: ids.map((id) => ({ installationId: "7", repoId: String(id) })),
    });
    const added = await call("add_stack_to_repos", {
      stack: "kit",
      repos: ["brackenmoor/missing", repos[2].full_name, repos[0].full_name],
    });
    expect(Object.keys(files).some((path) => path.includes("reviewer"))).toBe(
      false,
    );
    expect(added).toContain("1 left out");
    expect(added).toContain("brackenmoor/missing · Repo unavailable");
    expect(added).toContain("https://example.org/pulls/1");
    expect(added).toContain("merge them in GitHub");
    const first = stackRepos.parse(
      await action("", "POST", targets(3, 1)),
    ).repos;
    expect(first.map((r) => r.status)).toEqual(["failed", "open"]);
    const id = first[1].id,
      full = repos[0].full_name;
    expect(changes.get(full)).toContainEqual(
      expect.objectContaining({
        path: ".claude/skills/guide/icon",
        mode: "100755",
      }),
    );
    expect(prs).toBe(1);
    expect(
      await call("list_stack_repos", { stack: "kit", available: true }),
    ).toContain("Available: brackenmoor/archive");
    expect(
      changes
        .get(full)
        ?.map((f) => f.path)
        .sort(),
    ).toEqual(
      ["guide", "notes"].flatMap((n) =>
        (n === "guide"
          ? ["SKILL.md", "example.txt", "icon"]
          : ["SKILL.md", "example.txt"]
        ).map((p) => ".claude/skills/" + n + "/" + p),
      ),
    );
    expect(
      availableRepos
        .parse(await action("/available"))
        .repos.map((r) => r.added),
    ).toEqual([true, false, true]);
    expect((await req("", "GET", undefined, member.cookie)).status).toBe(403);
    async function push() {
      const body = JSON.stringify({
        installation: { id: 7 },
        repository: { id: 1, default_branch: "main" },
        ref: "refs/heads/main",
      });
      expect(
        (
          await server.request("/api/github/webhook", {
            method: "POST",
            headers: {
              "x-hub-signature-256":
                "sha256=" +
                createHmac("sha256", "hook").update(body).digest("hex"),
              "x-github-event": "push",
            },
            body,
          })
        ).status,
      ).toBe(204);
      await Promise.all(tasks.splice(0));
    }
    async function accept() {
      for (const f of changes.get(full)!)
        if ("content" in f) files[f.path] = f.content;
        else if (f.sha === hash) files[f.path] = bytes.toString("latin1");
        else delete files[f.path];
      mergedPulls.add(ledgerPull);
      await push();
    }
    const status = async () =>
      stackRepos.parse(await action()).repos.find((r) => r.id === id)!;
    const edit = async (instructions: string) =>
      expect(
        (
          await owner.request("skills/guide", "PUT", {
            description: "Notes",
            instructions,
          })
        ).status,
      ).toBe(200);
    const proposed = () =>
      changes.get(full)?.find((f) => f.path === path && "content" in f);
    await accept();
    expect((await status()).status).toBe("current");
    expect(branches.has(1)).toBe(false);
    expect(await call("update_stack_repos", { stack: "kit" })).toContain(
      "Check the repo statuses above and retry.",
    );
    expect((await req("/" + first[0].id, "DELETE")).status).toBe(204);
    expect(await call("update_stack_repos", { stack: "kit" })).toMatch(
      /Every repo is up to date\.$/,
    );
    expect(
      await call("resolve_repo_edit", {
        stack: "kit",
        repo: full,
        skill: "guide",
        action: "use_shared",
      }),
    ).toMatch(/The repo is up to date\.$/);
    const setState = (state: string) =>
      server.request("/api/skills/guide/state", {
        method: "PUT",
        headers: { cookie: owner.cookie, "content-type": "application/json" },
        body: JSON.stringify({ state }),
      });
    await owner.request("stacks/kit", "PUT", { skills: ["guide", "notes"] });
    const content = files[path];
    for (const state of ["archived", "active"]) {
      expect((await setState(state)).status).toBe(200);
      await Promise.all(tasks.splice(0));
      expect((await status()).status).toBe("open");
      if (state === "archived")
        expect(patches.get(ledgerPull)?.body).not.toContain("left out");
      await accept();
      expect(files[path]).toBe(state === "archived" ? undefined : content);
    }
    for (const [p, v] of Object.entries(files))
      archive[p.replace(".claude", ".agents")] = v;
    archive[path.replace(".claude", ".agents")] += "\nRepo note";
    const existing = stackRepos
      .parse(await action("", "POST", targets(2)))
      .repos.find((r) => r.fullName === repos[1].full_name)!;
    expect(existing).toMatchObject({
      folder: ".agents/skills",
      edits: 2,
      pr: null,
    });
    expect(changes.has(existing.fullName)).toBe(false);
    archive[".claude/skills/guide"] = "../../.agents/skills/guide";
    const linked = stackRepos
      .parse(await action("/update", "POST"))
      .repos.find((r) => r.id === existing.id)!;
    expect(changes.get(existing.fullName)).toEqual([
      {
        path: ".claude/skills/notes",
        mode: "120000",
        type: "blob",
        content: "../../.agents/skills/notes",
      },
    ]);
    const body = patches.get(linked.pr!.number)?.body;
    expect(body?.split("\n")).toContain("Links added: notes");
    expect(body).not.toMatch(/^Updated:/m);
    await edit(instructions.replace("Last", "Shared"));
    expect((await status()).status).toBe("behind");
    expect(await call("update_stack_repos", { stack: "kit" })).toContain(
      "update open",
    );
    for (const state of ["archived", "active"]) {
      expect((await setState(state)).status).toBe(200);
      await Promise.all(tasks.splice(0));
    }
    expect(proposed()).toMatchObject({
      content: expect.stringContaining("Shared line"),
    });
    await accept();
    files[path] = files[path].replace("First", "Local");
    await edit(instructions.replace("Last", "Latest"));
    await action("/update", "POST");
    expect(proposed()).toMatchObject({
      content: expect.stringContaining("Local line\nMiddle line\nLatest line"),
    });
    await accept();
    await edit(
      instructions.replace("First", "Changed").replace("Last", "Latest"),
    );
    await action("/update", "POST");
    expect((await status()).status).toBe("conflict");
    expect(proposed()).toMatchObject({
      content: expect.stringContaining("<<<<<<< " + full),
    });
    const detail = stackRepoDetail.parse(await action("/" + id));
    expect(detail.skills[0].patch).toContain("+Local line");
    const report = await call("list_stack_repos", { stack: "kit", repo: full });
    expect(report).toContain("+Local line");
    expect(report).toContain("guide · base v0.1.3 · latest v0.1.4");
    const rejected = await req("/" + id + "/skills/guide/promote", "POST");
    expect(rejected.status).toBe(409);
    expect(await rejected.json()).toMatchObject({
      message:
        "This repo is behind and its edit overlaps a newer change. Resolve it in the pull request first.",
    });
    expect((await action("/" + id)).skills[0].latest).toBe(5);
    const conflictPr = (await status()).pr;
    await edit(
      instructions.replace("First", "Newest").replace("Last", "Latest"),
    );
    expect(await status()).toMatchObject({ status: "behind", pr: conflictPr });
    expect((await action("/" + id)).skills[0].status).toBe("behind");
    const reset = await action("/" + id + "/skills/guide/reset", "POST");
    expect(reset.skills[0].patch).toBeUndefined();
    expect((await status()).edits).toBe(0);
    expect(reset.skills[0].status).toBe("open");
    expect(patches.get(ledgerPull)).toEqual({
      title: "Update kit skills",
      body: "Updated: guide\nRepo edits kept: none\nOverlapping edits to review: none",
    });
    expect(
      await call("resolve_repo_edit", {
        stack: "kit",
        repo: full,
        skill: "guide",
        action: "use_shared",
      }),
    ).toContain("update open");
    const shared = proposed();
    expect(shared).toMatchObject({
      content: expect.stringContaining("Newest line"),
    });
    expect(shared).toMatchObject({
      content: expect.not.stringContaining("<<<<<<<"),
    });
    await push();
    expect(proposed()).toEqual(shared);
    await accept();
    expect((await status()).edits).toBe(0);
    expect((await action("/" + id)).skills[0].status).toBe("current");
    files[path] = files[path].endsWith("\n")
      ? files[path].slice(0, -1)
      : files[path] + "\n";
    const newlineOnly = (await action("/" + id)).skills[0];
    expect(newlineOnly.status).toBe("current");
    expect(newlineOnly.patch).toBeUndefined();
    await push();
    expect(await status()).toMatchObject({ edits: 0, pr: null });
    files[path] += "\nRepo note";
    await push();
    await action("/" + id + "/skills/guide/reset", "POST");
    writes.length = 0;
    expect(
      await call("resolve_repo_edit", {
        stack: "kit",
        repo: full,
        skill: "guide",
        action: "use_everywhere",
      }),
    ).toContain("latest v0.1.6");
    expect(writes).toEqual([
      "PATCH /pulls/" + ledgerPull,
      "DELETE /git/refs/heads/nimbase/kit",
    ]);
    expect(patches.get(ledgerPull)).toEqual({ state: "closed" });
    expect((await status()).pr).toBeNull();
    const promoted = stackRepoDetail.parse(await action("/" + id));
    expect(promoted.skills[0]).toMatchObject({
      base: 7,
      latest: 7,
      status: "current",
    });
    expect(
      (await (await owner.request("skills/guide")).json()).instructions,
    ).toContain("Repo note");
    const previous = files[path];
    files[path] = previous.replace("Newest line", "Local first line");
    const guide = await (await owner.request("skills/guide")).json();
    await edit(guide.instructions.replace("Latest line", "Shared last line"));
    const pendingReset = await action(
      "/" + id + "/skills/guide/promote",
      "POST",
    );
    expect(pendingReset.skills[0].status).toBe("behind");
    expect(pendingReset.skills[0].patch).toBeUndefined();
    const expected = files[path].replace("Latest line", "Shared last line");
    expect(
      (await (await owner.request("skills/guide")).json()).instructions,
    ).toContain("Local first line\nMiddle line\nShared last line");
    expect((await status()).status).toBe("behind");
    await push();
    expect(proposed()).toMatchObject({ content: expected });
    await accept();
    expect(await status()).toMatchObject({
      status: "current",
      edits: 0,
      pr: null,
    });
    const beforeDelete = files[path];
    const beforeInstructions = (
      await (await owner.request("skills/guide")).json()
    ).instructions;
    delete files[path];
    await edit("Edited during deletion");
    await action("/update", "POST");
    expect((await action("/" + id)).skills[0].status).toBe("conflict");
    expect(proposed()).toMatchObject({
      content: expect.stringContaining("Edited during deletion"),
    });
    files[path] = beforeDelete;
    await edit(beforeInstructions);
    await action("/update", "POST");
    const iconPath = path.replace("SKILL.md", "icon");
    files[iconPath] = "\0changed";
    const snapshot = await (await owner.request("skills/guide")).json();
    await owner.request("skills/guide/files", "PUT", {
      files: snapshot.files,
      attachments: [],
      message: "Remove icon",
    });
    await action("/update", "POST");
    expect((await action("/" + id)).skills[0].status).toBe("conflict");
    expect(changes.get(full)).not.toContainEqual(
      expect.objectContaining({ path: iconPath, sha: null }),
    );
    expect(files[iconPath]).toBe("\0changed");
    await action("/" + id + "/skills/guide/reset", "POST");
    await accept();
    const sharedGuide = await (await owner.request("skills/guide")).json();
    files[path] =
      files[path].trimEnd().replace("Repo note", "Repo ending") + "\n";
    await edit(sharedGuide.instructions.replace("Local first", "Shared first"));
    await action("/update", "POST");
    expect(proposed()).toMatchObject({
      content: files[path].replace("Local first", "Shared first"),
    });
    expect((await status()).status).toBe("open");
    expect(
      await call("update_stack_repos", {
        stack: "kit",
        remove: [repos[1].full_name],
      }),
    ).toContain("Stopped updating");
    expect(patches.get(linked.pr!.number)).toEqual({ state: "closed" });
    expect(branches.has(2)).toBe(false);
    expect((await req("/" + existing.id)).status).toBe(404);
    expect((await req("/" + id, "DELETE")).status).toBe(204);
    expect(patches.get(ledgerPull)).toEqual({ state: "closed" });
    expect(branches.has(1)).toBe(false);
    const mergedFiles = { ...files };
    expect(files[path]).toContain("Repo ending");
    await edit("Another shared update");
    await action("", "POST", targets(1, 2));
    await edit("A subsequent update");
    const retry = stackRepos.parse(await action("/update", "POST")).repos;
    expect(retry.every((r) => r.pr)).toBe(true);
    failBranchDelete = true;
    expect((await req("/" + retry[1].id, "DELETE")).status).toBe(204);
    expect(
      await call("update_stack_repos", {
        stack: "kit",
        remove: [repos[1].full_name],
      }),
    ).toContain("Stopped updating");
    expect(branches.has(2)).toBe(true);
    expect((await req("/" + retry[0].id)).status).toBe(404);
    expect(files).toEqual(mergedFiles);
    expect(branches.has(1)).toBe(true);
    expect((await req("/" + retry[1].id)).status).toBe(404);
    expect(
      await db.client
        .select()
        .from(stackRepoSkill)
        .where(eq(stackRepoSkill.stackRepoId, id)),
    ).toEqual([]);
  } finally {
    Object.assign(env, settings);
  }
});
