import { nextVersion } from "../shared/skills.js";
import { createHash, createHmac, generateKeyPairSync } from "node:crypto";
import { eq } from "drizzle-orm";
import { expect, test, vi } from "vitest";
import { createApp } from "../server/app.js";
import { githubInstallation, githubRepo, skill } from "../server/db/schema.js";
import { env } from "../server/env.js";
import { github, type TreeChange } from "../server/github.js";
import { storeAttachments, rawAttachment } from "../server/blob-store.js";
import { syncRepo } from "../server/github-sync.js";
import { refreshRepoEdits } from "../server/repo-edits.js";
import { saveSkill } from "../server/skills.js";
import { auth, connector, db, person } from "./app.js";

import { readMigrationFiles } from "drizzle-orm/migrator";
import { connect, migrate } from "../server/db/client.js";
import {
  user,
  workspace,
  membership,
  stack,
  stackRepo,
} from "../server/db/schema.js";

test("migrations 0024 through 0026 preserve a legacy connection and its files", async () => {
  const local = connect("", "memory://");
  if (local.kind !== "pglite") throw Error("Expected PGlite");
  const pg = local.client.$client;
  try {
    const migrations = readMigrationFiles({
      migrationsFolder: "server/db/migrations",
    });
    const index = migrations.findIndex((m) =>
      m.sql.some((s) => s.includes('ADD COLUMN "write_back"')),
    );
    expect(index).toBeGreaterThan(0);
    for (const migration of migrations.slice(0, index))
      for (const statement of migration.sql) await pg.exec(statement);
    await local.client
      .insert(user)
      .values({ id: "u", name: "Reed", email: "reed@vale.example" });
    await local.client.insert(workspace).values({ id: "w", name: "Vale" });
    await local.client
      .insert(githubInstallation)
      .values({ id: "i", workspaceId: "w", connectedBy: "u", account: "vale" });
    await pg.exec(
      "insert into github_repo(id,workspace_id,installation_id,repo_id,full_name,default_branch,connected_by) values ('r','w','i','81','vale/notes','main','u')",
    );
    await pg.exec(
      "insert into skill(id,workspace_id,name,description) values ('s','w','outline','Outline')",
    );
    for (const statement of migrations[index].sql) await pg.exec(statement);
    expect(
      await local.client
        .select({
          repoBase: skill.repoBase,
          repoPending: skill.repoPending,
          repoConflict: skill.repoConflict,
        })
        .from(skill),
    ).toMatchObject([
      { repoBase: null, repoPending: null, repoConflict: false },
    ]);
    expect(await local.client.select().from(githubRepo)).toMatchObject([
      { writeBack: false, dirty: false, failures: 0, prNumber: null },
    ]);
    await pg.exec(`
      update github_repo set last_sha='head' where id='r';
      update skill set repo_id='r', tree_sha='tree' where id='s';
      insert into skill_version(id,skill_id,number,message) values ('v','s',1,'Import');
      insert into blob(hash,content,size) values ('b','x',1);
      insert into skill_version_file(version_id,path,blob_hash) values ('v','script','b');
      insert into stack(id,workspace_id,name,description,created_by) values ('p','w','kit','Tools','u');
      insert into stack_plugin_file(stack_id,path,blob_hash) values ('p','script','b');
    `);
    for (const statement of migrations[index + 1].sql) await pg.exec(statement);
    await pg.exec(`
      insert into skill(id,workspace_id,name,description) values ('t','w','sketch','Sketch');
      insert into skill_version(id,skill_id,number,message) values ('v2','s',2,'Edit'),('v3','t',1,'Create'),('v4','t',2,'Edit');
    `);
    for (const statement of migrations[index + 2].sql) await pg.exec(statement);
    expect(
      (
        await pg.query(
          "select skill_id,number,version from skill_version order by skill_id,number",
        )
      ).rows,
    ).toEqual(
      ["s", "t"].flatMap((skill_id) =>
        [1, 2].map((number) => ({
          skill_id,
          number,
          version: `0.${number}.0`,
        })),
      ),
    );
    expect(
      (
        await pg.query(
          "insert into skill_version(id,skill_id,number,message) values ('old','s',3,'Legacy') returning version",
        )
      ).rows,
    ).toEqual([{ version: "0.3.0" }]);
    expect(
      (
        await pg.query(
          "insert into skill_version(id,skill_id,number,message,version) values ('new','s',4,'Update','1.0.0') returning version",
        )
      ).rows,
    ).toEqual([{ version: "1.0.0" }]);
    expect(
      (
        await pg.query(
          "select executable,mode_known from skill_version_file union all select executable,mode_known from stack_plugin_file",
        )
      ).rows,
    ).toEqual(Array(2).fill({ executable: false, mode_known: false }));
    expect(
      (
        await pg.query(
          "select last_sha,tree_sha from github_repo join skill on skill.repo_id=github_repo.id",
        )
      ).rows,
    ).toEqual([{ last_sha: "head", tree_sha: "tree" }]);
  } finally {
    await pg.close();
  }
});
test("a scheduled refresh finishes when its database closed after the response", async () => {
  const local = connect("", "memory://");
  if (local.kind !== "pglite") throw new Error("Expected PGlite");
  const settings = { ...env };
  try {
    Object.assign(env, { GITHUB_APP_ID: "1", GITHUB_WEBHOOK_SECRET: "hook" });
    await migrate(local);
    await local.client
      .insert(user)
      .values({ id: "u", name: "Reed", email: "reed@vale.example" });
    await local.client.insert(workspace).values({ id: "w", name: "Vale" });
    await local.client
      .insert(githubInstallation)
      .values({ id: "i", workspaceId: "w", connectedBy: "u", account: "vale" });
    const tasks: Promise<void>[] = [];
    const app = createApp(local, auth, null, fetch, (t) => tasks.push(t));
    const body = JSON.stringify({ installation: { id: "i" } });
    expect(
      (
        await app.request("/api/github/webhook", {
          method: "POST",
          body,
          headers: {
            "x-github-event": "ping",
            "x-hub-signature-256":
              "sha256=" +
              createHmac("sha256", "hook").update(body).digest("hex"),
          },
        })
      ).status,
    ).toBe(204);
    expect(tasks).toHaveLength(1);
    await local.client.$client.close();
    await Promise.all(tasks);
  } finally {
    Object.assign(env, settings);
    if (!local.client.$client.closed) await local.client.$client.close();
  }
});
const scenarios = [
  "a connected repo reconciles edits through a single review branch",
  "refresh with plain clash",
  "refresh with renamed conflict and clash",
  "refresh with renamed conflict and oversize",
  "refresh with persistent writes",
  "legacy file modes backfill once",
  "mode-only edits sync in both directions",
  "legacy rename preserves pending history",
  "restoring base accepts a rename",
  "one-way folder move preserves identity",
  "branch cleanup failure is not a decline",
  "sync failure reaches the refresh status",
  "reviewer resolution becomes the new version",
  "declined edits survive a disjoint repository change",
  "a kept skill can be deleted",
  "cleanup failure still disables write-back",
  "a selected skill moves with its edit",
  "closing an empty PR tolerates its own webhook",
  "legacy conflict reaches the pull",
  "new path conflict reaches the pull",
];
test.each(scenarios)(
  "%s",
  async (scenario) => {
    const installationId = String(45 + scenarios.indexOf(scenario));
    const settings = { ...env };
    Object.assign(env, {
      GITHUB_APP_ID: "1",
      GITHUB_APP_SLUG: "reed",
      GITHUB_APP_CLIENT_ID: "client",
      GITHUB_APP_CLIENT_SECRET: "private",
      GITHUB_WEBHOOK_SECRET: "hook",
      GITHUB_APP_PRIVATE_KEY: generateKeyPairSync("rsa", {
        modulusLength: 2048,
      })
        .privateKey.export({ type: "pkcs8", format: "pem" })
        .toString(),
    });
    try {
      const owner = await person(
        "Wren Vale",
        `wren${installationId}@vale.example`,
      );
      const ws = await (
        await owner.request("workspaces", "POST", { name: "Vale" })
      ).json();
      const full = "vale/handbook",
        url = "https://github.com/" + full + "/pull/";
      await db.client.insert(githubInstallation).values({
        id: installationId,
        workspaceId: ws.id,
        account: "vale",
        connectedBy: owner.userId,
      });
      const [repo] = await db.client
        .insert(githubRepo)
        .values({
          installationId,
          workspaceId: ws.id,
          repoId: "81",
          fullName: full,
          defaultBranch: "main",
          connectedBy: owner.userId,
        })
        .returning();
      expect(repo.writeBack).toBe(false);
      const doc = (body: string) =>
        "---\nname: outline\ndescription: Outline\n---\n" + body;
      const files = new Map([["outline/SKILL.md", doc("Initial")]]);
      let defaultBranch = "nimbase/main",
        folder = "outline",
        reads = 0,
        moving = false,
        mergeDuringPush = false,
        extras = 0,
        branchTree = "",
        branchBase = "";
      let mode = "100644";
      let rev = 1,
        opens = 0,
        commits = 0,
        closed = 0,
        branch: string | null = null,
        fail = false;
      let delta: TreeChange[] = [],
        pullBody = "";
      const pulls = new Map<number, "open" | "closed" | "merged">();
      let onClose: (() => Promise<void>) | undefined;
      let failClose = false;
      const blobs = new Map<string, Buffer>();
      let pause: (() => Promise<void>) | undefined;
      const requests: string[] = [];
      let limit = Infinity;
      let keepDirty = false;
      const fetcher: typeof fetch = async (input, init) => {
        const path = new URL(String(input)).pathname.replace(
            "/repos/" + full,
            "",
          ),
          payload = JSON.parse(String(init?.body ?? "{}"));
        requests.push(
          path === "/commits" && new URL(String(input)).searchParams.has("path")
            ? "/commits?path"
            : path,
        );
        if (requests.length > limit)
          throw Error("GitHub request limit exceeded");
        if (path.endsWith("/access_tokens"))
          return Response.json({ token: "installation" });
        const metadata = {
          id: 81,
          node_id: "repo",
          full_name: full,
          default_branch: defaultBranch,
          private: true,
        };
        if (path === "/installation/repositories")
          return Response.json({ repositories: [metadata], total_count: 1 });
        if (path === "") return Response.json(metadata);
        if (
          path === "/commits" &&
          failFolder &&
          new URL(String(input)).searchParams.get("path")
        )
          return new Response(null, { status: 503 });
        if (path === "/commits" && moving) rev++;
        if (path === "/commits")
          return Response.json([
            {
              parents: [{ sha: branchBase }],
              sha:
                new URL(String(input)).searchParams.get("sha") ===
                "nimbase/skill-edits"
                  ? branch
                  : "head" + rev,
              commit: {
                tree: {
                  sha:
                    new URL(String(input)).searchParams.get("sha") ===
                    "nimbase/skill-edits"
                      ? branchTree
                      : "tree" + rev,
                },
                message: "Repo update",
                author: { name: "Reed Vale" },
              },
            },
          ]);
        if (path.startsWith("/git/trees/")) {
          if (keepDirty)
            await db.client
              .update(githubRepo)
              .set({ dirty: true })
              .where(eq(githubRepo.id, repo.id));
          if (pause) {
            const wait = pause;
            pause = undefined;
            await wait();
          }
          return Response.json({
            sha: "tree" + rev,
            truncated: false,
            tree: [
              {
                path: folder,
                type: "tree",
                sha:
                  scenario === "legacy file modes backfill once"
                    ? "same"
                    : "folder" + rev,
              },
              ...(files.has("z-later/SKILL.md")
                ? [
                    {
                      path: "z-later",
                      type: "tree",
                      sha:
                        "later" +
                        (scenario.startsWith("refresh with") ? rev : ""),
                    },
                  ]
                : []),
              ...Array.from({ length: extras }, (_, i) => ({
                path: "unused" + i + "/SKILL.md",
                type: "blob",
                sha: "unused",
              })),
              ...Array.from(files, ([path, content]) => {
                const sha = createHash("sha256").update(content).digest("hex");
                blobs.set(sha, Buffer.from(content));
                return {
                  type: "blob",
                  path,
                  mode,
                  sha,
                  size: path.endsWith("oversize.bin")
                    ? 1024 ** 3
                    : Buffer.byteLength(content),
                };
              }),
            ],
          });
        }
        if (path.startsWith("/git/blobs/")) reads++;
        if (path.startsWith("/git/blobs/"))
          return Response.json({
            encoding: "base64",
            content: blobs.get(path.split("/").at(-1)!)!.toString("base64"),
          });
        if (path === "/git/blobs") {
          blobs.set("binary", Buffer.from(payload.content, "base64"));
          return Response.json({ sha: "binary" });
        }
        if (path === "/git/trees") {
          if (fail) return new Response(null, { status: 503 });
          delta = payload.tree;
          return Response.json({ sha: JSON.stringify(delta) });
        }
        if (path === "/git/commits") {
          branchTree = payload.tree;
          branchBase = payload.parents[0];
        }
        if (path === "/git/commits")
          return Response.json({ sha: "commit" + ++commits });
        if (path.startsWith("/git/refs")) {
          if (mergeDuringPush) {
            pulls.set(opens, "merged");
            files.set("outline/SKILL.md", doc("Local ahead"));
            mergeDuringPush = false;
          }
          branch = payload.sha;
          return Response.json({});
        }
        if (path === "/pulls") {
          opens++;
          pulls.set(opens, "open");
          pullBody = payload.body;
          return Response.json({ number: opens, html_url: url + opens });
        }
        if (path.startsWith("/pulls/")) {
          const number = Number(path.split("/").at(-1));
          if (!pulls.has(number)) return new Response(null, { status: 404 });
          if (payload.state === "closed") {
            if (failClose) return new Response(null, { status: 503 });
            closed++;
            pulls.set(number, "closed");
            await onClose?.();
          }
          if (payload.body) pullBody = payload.body;
          return Response.json({
            number,
            html_url: url + number,
            state: pulls.get(number) === "open" ? "open" : "closed",
            merged: pulls.get(number) === "merged",
          });
        }
        if (path === "/graphql") {
          if (failDelete) return new Response(null, { status: 503 });
          const ref = payload.variables.input.refUpdates[0];
          if (ref.beforeOid === branch) branch = null;
          return Response.json({
            data: { updateRefs: { clientMutationId: null } },
          });
        }
        throw new Error(path);
      };
      let failDelete = false,
        failFolder = false;
      const tasks: Promise<void>[] = [];
      const instance = () =>
        createApp(db, auth, null, fetcher, (t) => tasks.push(t));
      const app = instance(),
        other = instance();
      const request = (
        path: string,
        method = "GET",
        body?: unknown,
        server = app,
      ) =>
        server.request("/api/" + path, {
          method,
          headers: { cookie: owner.cookie, "content-type": "application/json" },
          body: JSON.stringify(body),
        });
      const drain = async () => {
        while (tasks.length) await Promise.all(tasks.splice(0));
      };
      const toggle = (writeBack: boolean) =>
        request("github/repos/" + repo.id, "PATCH", { writeBack });
      const push = async () => {
        rev++;
        const body = JSON.stringify({
          installation: { id: Number(installationId) },
          repository: { id: 81, default_branch: defaultBranch },
          ref: "refs/heads/" + defaultBranch,
        });
        await app.request("/api/github/webhook", {
          method: "POST",
          body,
          headers: {
            "x-github-event": "push",
            "x-hub-signature-256":
              "sha256=" +
              createHmac("sha256", "hook").update(body).digest("hex"),
          },
        });
        await drain();
      };
      const live = async () => (await request("skills/outline")).json();
      const tracked = async () =>
        (
          await db.client.select().from(skill).where(eq(skill.repoId, repo.id))
        )[0];
      const edit = async (body: string, server = app) => {
        const r = await request(
          "skills/outline/files",
          "PUT",
          {
            files: [{ path: "SKILL.md", content: doc(body) }],
            message: "Edit outline",
          },
          server,
        );
        expect(r.status, await r.clone().text()).toBe(200);
      };
      if (scenario !== scenarios[0]) {
        if (scenario.startsWith("refresh with")) {
          const sibling = (name: string) =>
            doc("Sibling").replace("name: outline", "name: " + name);
          files.set("z-later/SKILL.md", sibling("later"));
          await push();
          await toggle(true);
          await drain();
          if (scenario.includes("renamed")) {
            await edit("Local");
            await drain();
            files.set("outline/SKILL.md", sibling("renamed"));
            await push();
            expect(
              await db.client
                .select()
                .from(skill)
                .where(eq(skill.repoId, repo.id)),
            ).toContainEqual(
              expect.objectContaining({
                name: "outline",
                treeSha: "renamed",
                repoConflict: true,
              }),
            );
          }
          if (scenario.includes("oversize")) {
            await db.client
              .update(githubRepo)
              .set({
                selection: JSON.stringify({
                  kind: "Folder of skills",
                  grants: [],
                }),
              })
              .where(eq(githubRepo.id, repo.id));
            await db.client.insert(stack).values({
              workspaceId: ws.id,
              repoId: repo.id,
              folder: "",
              name: "handbook",
              description: "Guide",
            });
            files.set("z-later/oversize.bin", "large");
          } else {
            expect(
              (
                await request("skills", "POST", {
                  name: "taken",
                  description: "Guide",
                  instructions: "Guide",
                })
              ).status,
            ).toBe(201);
            files.set("z-later/SKILL.md", sibling("taken"));
          }
          await push();
          const refresh = async (bound: number) => {
            await db.client
              .update(githubRepo)
              .set({ dirty: true })
              .where(eq(githubRepo.id, repo.id));
            const start = requests.length;
            limit = start + bound;
            await refreshRepoEdits(db.client, github(fetcher), repo.id);
            expect(requests.length).toBeLessThanOrEqual(limit);
            return requests.length - start;
          };
          if (scenario.includes("persistent")) {
            keepDirty = true;
            expect(await refresh(12)).toBe(12);
            expect(
              (
                await db.client
                  .select()
                  .from(githubRepo)
                  .where(eq(githubRepo.id, repo.id))
              )[0],
            ).toMatchObject({
              dirty: true,
              lastError: expect.stringContaining("pass"),
              retryAfter: expect.any(Date),
            });
            return;
          }
          const known = await refresh(21);
          expect(known).toBe(scenario.includes("renamed") ? 10 : 4);
          if (db.kind !== "pglite") throw Error("Expected PGlite");
          await db.client.$client.query(
            "update skill_version_file set mode_known=false where version_id in (select v.id from skill_version v join skill s on s.id=v.skill_id where s.repo_id=$1 and s.name='later')",
            [repo.id],
          );
          limit = requests.length + 24;
          const result = await syncRepo(
            db.client,
            github(fetcher),
            repo.id,
            ws.id,
          );
          expect(result.skipped.join(" ")).toMatch(
            scenario.includes("oversize") ? /exceeds/ : /already exists/,
          );
          const unresolved = await db.client.$client.query(
            "select s.name from skill_version_file f join skill_version v on v.id=f.version_id join skill s on s.id=v.skill_id where not f.mode_known and s.repo_id=$1 and s.name='later'",
            [repo.id],
          );
          expect(unresolved.rows.length).toBeGreaterThan(0);
          expect(
            (
              await db.client
                .select()
                .from(githubRepo)
                .where(eq(githubRepo.id, repo.id))
            )[0].dirty,
          ).toBe(false);
          expect(await refresh(known)).toBe(known);
          return;
        }
        await push();
        const original = await tracked();
        if (scenario.endsWith("conflict reaches the pull")) {
          await toggle(true);
          await request("skills/outline/files", "PUT", {
            files: [
              { path: "SKILL.md", content: doc("Local") },
              { path: "new.txt", content: "new" },
            ],
            message: "Local edit",
          });
          await drain();
          if (scenario.startsWith("legacy")) {
            if (db.kind !== "pglite") throw Error("Expected PGlite");
            await db.client.$client.query(
              "update skill_version_file set mode_known=false where version_id in (select id from skill_version where skill_id=$1)",
              [original.id],
            );
            mode = "100755";
          }
          files.set("outline/SKILL.md", doc("Repository edit"));
          limit = requests.length + 24;
          await push();
          expect(requests.length).toBeLessThanOrEqual(limit);
          expect(pullBody).toContain("Review: outline");
          expect(
            (await live()).files.find(
              (f: { path: string }) => f.path === "new.txt",
            ).executable,
          ).toBe(false);
          return;
        }
        if (scenario === "legacy file modes backfill once") {
          if (db.kind !== "pglite") throw Error("Expected PGlite");
          const pg = db.client.$client;
          const reset = () =>
            pg.query(
              "update skill_version_file set mode_known=false where version_id in (select id from skill_version where skill_id=$1)",
              [original.id],
            );
          const { version, semver } = await live();
          limit = requests.length + 35;
          const beforeBackfill = requests.length;
          await reset();
          await push();
          expect(
            requests
              .slice(beforeBackfill)
              .filter(
                (path) =>
                  path.includes("/git/blobs/") || path === "/commits?path",
              ),
          ).toEqual([]);
          expect(await live()).toMatchObject({
            version,
            files: [expect.objectContaining({ executable: false })],
          });
          const before = reads;
          await push();
          expect(reads).toBe(before);
          await reset();
          mode = "100755";
          failFolder = true;
          files.set(
            "z-later/SKILL.md",
            doc("Later").replace("name: outline", "name: later"),
          );
          await push();
          expect((await live()).version).toBe(version + 1);
          files.delete("z-later/SKILL.md");
          const start = requests.length;
          await push();
          expect(
            requests
              .slice(start)
              .filter(
                (path) =>
                  path.startsWith("/git/blobs/") || path === "/commits?path",
              ),
          ).toEqual([]);
          expect(requests.length).toBeLessThanOrEqual(limit);
          expect(await live()).toMatchObject({
            version: version + 1,
            semver: nextVersion(semver),
            files: [expect.objectContaining({ executable: true })],
          });
          return;
        }
        if (scenario === "mode-only edits sync in both directions") {
          await toggle(true);
          const item = await request("skills/tracker/item", "POST", {
            kind: "mcp",
            name: "tracker",
            server: {
              description: "Track",
              url: "https://tracker.example/mcp",
              secrets: [],
            },
          });
          expect(item.status).toBe(201);
          await drain();
          expect(opens).toBe(0);
          expect(delta.some((change) => change.path.includes("tracker"))).toBe(
            false,
          );
          mode = "100755";
          await push();
          const current = await live();
          expect(current.files[0].executable).toBe(true);
          expect(opens).toBe(0);
          await request("skills/outline/files", "PUT", {
            files: [{ ...current.files[0], executable: false }],
            message: "Clear executable bit",
          });
          await drain();
          expect(delta).toContainEqual(
            expect.objectContaining({
              path: "outline/SKILL.md",
              mode: "100644",
            }),
          );
          return;
        }
        if (scenario !== "one-way folder move preserves identity") {
          expect((await toggle(true)).status).toBe(200);
          await edit("Local");
          await drain();
        }
        const closeWebhook = async () => {
          const body = JSON.stringify({
            installation: { id: Number(installationId) },
            repository: { id: 81 },
            number: 1,
            action: "closed",
          });
          const start = tasks.length;
          await app.request("/api/github/webhook", {
            method: "POST",
            body,
            headers: {
              "x-github-event": "pull_request",
              "x-hub-signature-256":
                "sha256=" +
                createHmac("sha256", "hook").update(body).digest("hex"),
            },
          });
          await Promise.all(tasks.slice(start));
        };
        switch (scenario) {
          case "sync failure reaches the refresh status":
            failFolder = true;
            rev++;
            await edit("Another");
            await drain();
            expect(
              (await (await request("github/repos")).json())[0].repos[0]
                .lastError,
            ).toContain("503");
            break;
          case "branch cleanup failure is not a decline":
            failDelete = true;
            files.set("outline/SKILL.md", doc("Local"));
            await push();
            failDelete = false;
            await push();
            expect(
              (await (await request("github/repos")).json())[0].repos[0],
            ).toMatchObject({ status: "up to date", lastError: null });
            break;
          case "restoring base accepts a rename":
          case "legacy rename preserves pending history":
            files.set(
              "outline/SKILL.md",
              doc("Initial").replace("name: outline", "name: renamed"),
            );
            await push();
            expect(await tracked()).toMatchObject({
              id: original.id,
              repoConflict: true,
            });
            expect((await live()).files[0].content).toBe(doc("Local"));
            expect((await live()).source).toMatchObject({
              needsReview: true,
              prUrl: url + 1,
            });
            expect(
              (await (await request("github/repos")).json())[0].repos[0],
            ).toMatchObject({ unsent: 1, status: "needs review" });
            if (scenario === "restoring base accepts a rename") {
              const call = await connector(owner.cookie, app);
              expect(await call("get_skill", { name: "outline" })).toContain(
                "Needs review: " + url + 1,
              );
              await edit("Initial");
              await drain();
              expect(await tracked()).toMatchObject({
                name: "renamed",
                repoConflict: false,
              });
            } else {
              await toggle(false);
              await push();
              expect(await live()).toMatchObject({
                files: [{ path: "SKILL.md", content: doc("Local") }],
              });
              expect(await tracked()).toMatchObject({ name: "renamed" });
            }
            break;
          case "reviewer resolution becomes the new version":
            requests.length = 0;
            pulls.set(1, "merged");
            files.set("outline/SKILL.md", doc("Resolved"));
            await push();
            expect(requests.indexOf("/pulls/1")).toBeLessThan(
              requests.indexOf("/commits"),
            );
            expect((await live()).files[0].content).toBe(doc("Resolved"));
            expect(opens).toBe(1);
            break;
          case "declined edits survive a disjoint repository change":
            pulls.set(1, "closed");
            await closeWebhook();
            files.set("outline/note.txt", "Remote");
            await push();
            expect(await tracked()).toMatchObject({ repoConflict: true });
            expect(opens).toBe(1);
            break;
          case "a kept skill can be deleted": {
            files.clear();
            await push();
            if (db.kind !== "pglite") throw Error("Expected PGlite");
            await db.client.$client.query(
              "update skill_version_file set mode_known=false where version_id in (select id from skill_version where skill_id=$1)",
              [original.id],
            );
            await db.client
              .update(githubRepo)
              .set({ dirty: true })
              .where(eq(githubRepo.id, repo.id));
            limit = requests.length + 16;
            const beforeKept = requests.length;
            await refreshRepoEdits(db.client, github(fetcher), repo.id);
            expect(
              requests
                .slice(beforeKept)
                .filter((path) => path.startsWith("/git/trees/")),
            ).toHaveLength(1);
            expect(requests.length).toBeLessThanOrEqual(limit);
            limit = Infinity;
            expect(
              (
                await request("skills/outline/state", "PUT", {
                  state: "archived",
                })
              ).status,
            ).toBe(200);
            await drain();
            expect([...pulls.values()]).not.toContain("open");
            await request("skills/outline/state", "PUT", { state: "active" });
            await drain();
            expect([...pulls.values()]).toContain("open");
            await request("skills/outline/state", "PUT", { state: "archived" });
            expect((await request("skills/outline", "DELETE")).status).toBe(
              204,
            );
            await drain();
            expect(await tracked()).toBeUndefined();
            break;
          }
          case "cleanup failure still disables write-back":
            failClose = true;
            expect(await (await toggle(false)).json()).toMatchObject({
              writeBack: false,
              unsent: 1,
            });
            break;
          case "one-way folder move preserves identity":
          case "a selected skill moves with its edit":
            await db.client
              .update(githubRepo)
              .set({
                selection: JSON.stringify({
                  kind: "Folder of skills",
                  grants: [],
                }),
              })
              .where(eq(githubRepo.id, repo.id));
            await db.client.insert(stack).values({
              workspaceId: ws.id,
              repoId: repo.id,
              folder: "",
              name: "handbook",
              description: "Guide",
            });
            folder = "moved";
            files.clear();
            files.set("moved/SKILL.md", doc("Initial"));
            await push();
            expect(await tracked()).toMatchObject({
              id: original.id,
              folder: "moved",
            });
            if (scenario === "one-way folder move preserves identity") break;
            expect(delta.map((change) => change.path)).toEqual([
              "moved/SKILL.md",
            ]);
            break;
          case "closing an empty PR tolerates its own webhook":
            onClose = closeWebhook;
            files.set("outline/SKILL.md", doc("Local"));
            await push();
            expect(closed).toBe(1);
            expect(
              (await (await request("github/repos")).json())[0].repos[0],
            ).toMatchObject({ prUrl: null, status: "up to date" });
            expect(await tracked()).toMatchObject({
              repoConflict: false,
              repoPending: null,
            });
            expect(
              (
                await db.client
                  .select()
                  .from(githubRepo)
                  .where(eq(githubRepo.id, repo.id))
              )[0].prNumber,
            ).toBeNull();
            break;
        }
        return;
      }
      files.set("outline/SKILL.md", "\0");
      files.set("outline/oversize.bin", "large");
      const invalid = await (
        await request("github/repos/" + repo.id + "/sync", "POST")
      ).json();
      expect(invalid.skipped).toEqual(
        expect.arrayContaining([
          expect.stringContaining("oversize.bin exceeds"),
          expect.stringContaining("SKILL.md"),
        ]),
      );
      files.delete("outline/oversize.bin");
      files.set("outline/SKILL.md", doc("Initial"));
      await push();
      expect((await live()).source.writeBack).toBe(false);
      const member = await person("Finch Vale", "finch@vale.example");
      await db.client
        .insert(membership)
        .values({ workspaceId: ws.id, userId: member.userId, role: "member" });
      expect(
        (
          await app.request("/api/github/repos/" + repo.id, {
            method: "PATCH",
            headers: {
              cookie: member.cookie,
              "content-type": "application/json",
            },
            body: JSON.stringify({ writeBack: true }),
          })
        ).status,
      ).toBe(403);
      const stranger = await person("Ash Vale", "ash@vale.example");
      await stranger.request("workspaces", "POST", { name: "Brook" });
      expect(
        (
          await app.request("/api/github/repos/" + repo.id, {
            method: "PATCH",
            headers: {
              cookie: stranger.cookie,
              "content-type": "application/json",
            },
            body: JSON.stringify({ writeBack: true }),
          })
        ).status,
      ).toBe(404);
      const [delivery] = await db.client
        .insert(stack)
        .values({
          workspaceId: ws.id,
          name: "skill-edits",
          description: "Guide",
        })
        .returning();
      await db.client.insert(stackRepo).values({
        stackId: delivery.id,
        installationId,
        repoId: "81",
        fullName: full,
        defaultBranch,
        folder: "",
      });
      expect((await toggle(true)).status).toBe(409);
      await db.client.delete(stack).where(eq(stack.id, delivery.id));
      pause = async () => {
        await db.client
          .select()
          .from(githubRepo)
          .where(eq(githubRepo.id, repo.id));
      };

      expect((await toggle(true)).status).toBe(200);
      expect(
        (
          await request("skills/outline/files", "PUT", {
            files: [
              {
                path: "SKILL.md",
                content: doc("Rename").replace(
                  "name: outline",
                  "name: renamed",
                ),
              },
            ],
            message: "Rename",
          })
        ).status,
      ).toBe(409);
      expect((await tracked()).repoBase).toBe(1);
      expect(
        (await request("skills/outline/state", "PUT", { state: "archived" }))
          .status,
      ).toBe(409);
      expect((await request("skills/outline", "DELETE")).status).toBe(409);
      files.set("outline/SKILL.md", doc("Repo edit"));
      await push();
      expect((await tracked()).repoBase).toBe(2);
      await edit("Local edit");
      await drain();
      const list = async () =>
        (await (await request("github/repos")).json())[0].repos[0];
      expect(await list()).toMatchObject({
        prUrl: url + 1,
        status: "pull request open",
        lastError: null,
      });
      const beforeReads = reads;
      await request("github/repos/" + repo.id + "/sync", "POST");
      await drain();
      expect(reads).toBe(beforeReads);
      expect(commits).toBe(1);
      await db.client
        .update(githubRepo)
        .set({ leaseUntil: new Date(0) })
        .where(eq(githubRepo.id, repo.id));
      await request("github/repos/" + repo.id + "/sync", "POST");
      await drain();
      expect(
        (
          await db.client
            .select()
            .from(githubRepo)
            .where(eq(githubRepo.id, repo.id))
        )[0].leaseUntil,
      ).toBeNull();
      expect(commits).toBe(1);
      expect(opens).toBe(1);
      expect(pullBody).not.toMatch(/Wren Vale|Finch Vale/i);
      expect(pullBody.split("\n").at(-1)).toBe("Updated: outline");
      expect((await tracked()).repoPending).toBe(3);
      await edit("Second edit");
      await drain();
      expect(opens).toBe(1);
      expect(commits).toBe(2);
      files.set("outline/extra.txt", "Remote file");
      await push();
      expect((await live()).version).toBe(6);
      expect((await tracked()).repoBase).toBe(5);
      expect(commits).toBe(3);
      files.set("outline/SKILL.md", doc("Conflict"));
      await push();
      expect((await live()).version).toBe(6);
      expect((await tracked()).repoConflict).toBe(true);
      expect(pullBody).toContain("Review: outline");
      expect(JSON.stringify(delta)).toContain("<<<<<<<");
      files.set("outline/SKILL.md", doc("Second edit"));
      pulls.set(opens, "merged");
      await push();
      expect((await live()).version).toBe(6);
      expect((await tracked()).repoBase).toBe(6);
      await edit("Temporary");
      await drain();
      files.set("outline/SKILL.md", doc("Temporary"));
      files.delete("outline/extra.txt");
      await push();
      expect((await live()).version).toBe(7);
      expect(closed).toBe(1);
      expect(branch).toBe(null);
      await edit("Keep this edit");
      await drain();
      files.clear();
      await push();
      expect((await live()).version).toBe(8);
      expect((await tracked()).repoConflict).toBe(true);
      files.set("outline/SKILL.md", doc("Temporary"));
      await push();
      const bytes = Buffer.from([0, 255, 3]);
      const attachments = await storeAttachments(db.client, [
        rawAttachment("sample.bin", bytes),
      ]);
      await saveSkill(
        db.client,
        { userId: owner.userId, workspaceId: ws.id },
        "outline",
        {
          kind: "files",
          files: (await live()).files,
          attachments,
          message: "Add sample",
        },
      );
      await push();
      expect(blobs.get("binary")).toEqual(bytes);
      fail = true;
      await edit("Failed edit");
      await drain();
      const [failure] = await db.client
        .select()
        .from(githubRepo)
        .where(eq(githubRepo.id, repo.id));
      expect(failure.retryAfter!.getTime()).toBeGreaterThan(Date.now());
      expect(failure.lastError).toContain("503");
      expect(await list()).toMatchObject({
        lastError: failure.lastError,
        status: "edits not sent",
      });
      fail = false;
      await db.client
        .update(githubRepo)
        .set({ retryAfter: null })
        .where(eq(githubRepo.id, repo.id));
      let signalStarted!: () => void, resume!: () => void;
      const started = new Promise<void>((resolve) => {
        signalStarted = resolve;
      });
      pause = () =>
        new Promise<void>((resolve) => {
          resume = resolve;
          signalStarted();
        });
      await edit("Lease holder");
      await started;
      const closedWhileBusy = closed;
      expect((await toggle(false)).status).toBe(409);
      expect(closed).toBe(closedWhileBusy);
      await edit("Concurrent edit", other);
      await Promise.all(tasks.slice(1));
      resume();
      await drain();
      expect(JSON.stringify(delta)).toContain("Concurrent edit");
      expect(opens).toBe(3);
      branch = "manual";
      expect(await (await toggle(false)).json()).toMatchObject({
        writeBack: false,
        unsent: 1,
      });
      expect(branch).toBe("manual");
      expect(closed).toBe(2);
      const before = (await live()).version;
      await push();
      expect((await live()).version).toBe(before + 1);
      expect((await live()).files[0].content).toContain("Temporary");
      const history = await (
        await request("skills/outline/versions/" + before)
      ).json();
      expect(history.files[0].content).toContain("Concurrent edit");
      defaultBranch = "main";
      await toggle(true);
      await drain();
      await db.client
        .update(githubRepo)
        .set({ dirty: true })
        .where(eq(githubRepo.id, repo.id));
      expect(await list()).toMatchObject({
        status: "edits not sent",
        prUrl: null,
      });
      const beforeExpiry = commits;
      const clock = vi
        .spyOn(Date, "now")
        .mockReturnValueOnce(Date.now() - 310000);
      try {
        await refreshRepoEdits(db.client, github(fetcher), repo.id);
      } finally {
        clock.mockRestore();
      }
      const [expired] = await db.client
        .select()
        .from(githubRepo)
        .where(eq(githubRepo.id, repo.id));
      expect(expired.leaseUntil!.getTime()).toBeLessThan(Date.now());
      expect(commits).toBe(beforeExpiry);
      expect(await list()).toMatchObject({ status: "edits not sent" });
      moving = true;
      await refreshRepoEdits(db.client, github(fetcher), repo.id);
      moving = false;
      expect(await list()).toMatchObject({
        status: "edits not sent",
        lastError: expect.stringContaining("head changed"),
      });
      await db.client
        .update(githubRepo)
        .set({ retryAfter: null })
        .where(eq(githubRepo.id, repo.id));
      rev++;
      await edit("Local ahead");
      await drain();
      expect((await tracked()).repoPending).toBe((await live()).version);
      mergeDuringPush = true;
      await edit("Newer local");
      await drain();
      expect(pulls.get(opens - 1)).toBe("merged");
      await push();
      expect((await live()).files[0].content).toContain("Newer local");
      expect((await tracked()).repoConflict).toBe(false);
      expect(JSON.stringify(delta)).not.toContain("<<<<<<<");
      pulls.set(opens, "closed");
      const declinedCount = opens;
      const closeEvent = JSON.stringify({
        installation: { id: Number(installationId) },
        repository: { id: 81 },
        action: "closed",
        number: opens,
      });
      expect(
        (
          await app.request("/api/github/webhook", {
            method: "POST",
            body: closeEvent,
            headers: {
              "x-github-event": "pull_request",
              "x-hub-signature-256":
                "sha256=" +
                createHmac("sha256", "hook").update(closeEvent).digest("hex"),
            },
          })
        ).status,
      ).toBe(204);
      await drain();
      expect(await list()).toMatchObject({
        prUrl: null,
        status: "needs review",
      });
      await push();
      expect(opens).toBe(declinedCount);
      expect(await list()).toMatchObject({
        prUrl: null,
        status: "needs review",
      });
      await edit("After decline");
      await drain();
      expect(opens).toBe(declinedCount + 1);
      folder = "moved";
      files.clear();
      files.set("moved/SKILL.md", doc("Remote move"));
      await push();
      expect((await tracked()).folder).toBe("moved");
      expect((await live()).files[0].content).toContain("After decline");
      await db.client
        .update(githubRepo)
        .set({
          selection: JSON.stringify({ kind: "Folder of skills", grants: [] }),
        })
        .where(eq(githubRepo.id, repo.id));
      await db.client.insert(stack).values({
        workspaceId: ws.id,
        repoId: repo.id,
        folder: "",
        name: "handbook",
        description: "Guide",
      });
      files.set(
        "moved/SKILL.md",
        doc("Remote rename").replace("name: outline", "name: renamed"),
      );
      await push();
      expect((await tracked()).name).toBe("outline");
      extras = 201;
      await edit("Keep selected");
      await drain();
      expect((await tracked()).repoPending).toBe((await live()).version);
      extras = 0;
      files.clear();
      await push();
      const keptVersion = (await live()).version;
      expect(await (await toggle(false)).json()).toMatchObject({ unsent: 1 });
      await push();
      expect((await live()).version).toBe(keptVersion);
      expect(
        (await (await request("skills/outline/versions/" + keptVersion)).json())
          .files[0].content,
      ).toContain("Keep selected");
      expect(
        (
          await db.client.select().from(skill).where(eq(skill.name, "outline"))
        )[0].repoId,
      ).toBeNull();
      files.set(
        "moved/SKILL.md",
        doc("Fresh").replace("name: outline", "name: fresh"),
      );
      await push();
      expect((await toggle(true)).status).toBe(200);
      files.set("moved/take.bin", "\0take");
      await push();
      const fresh = async () => (await request("skills/fresh")).json();
      expect((await fresh()).attachments).toMatchObject([
        {
          path: "take.bin",
          hash: createHash("sha256").update("\0take").digest("hex"),
        },
      ]);
      expect(
        (
          await request("skills/fresh/files", "PUT", {
            files: [
              {
                path: "SKILL.md",
                content: doc("Edit fresh").replace(
                  "name: outline",
                  "name: fresh",
                ),
              },
            ],
            message: "Edit fresh",
          })
        ).status,
      ).toBe(200);
      await drain();
      files.set("moved/merge.bin", "\0merge");
      await push();
      expect((await fresh()).attachments).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            path: "merge.bin",
            hash: createHash("sha256").update("\0merge").digest("hex"),
          }),
        ]),
      );
      expect((await fresh()).files[0].content).toContain("Edit fresh");
      const closedBefore = closed;
      expect((await request("github/repos/" + repo.id, "DELETE")).status).toBe(
        204,
      );
      expect(closed).toBe(closedBefore + 1);
      await drain();
    } finally {
      Object.assign(env, settings);
    }
  },
  30000,
);
