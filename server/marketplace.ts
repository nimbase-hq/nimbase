import { gt, and, eq, isNull, notInArray, or } from "drizzle-orm";
import {
  marketplace,
  githubRepo,
  importRun,
  workspace,
  skill as skillTable,
  stack,
  stackGrant,
  stackRepo,
  stackRepoSkill,
} from "./db/schema.js";
import {
  planStack,
  publicationMembers,
  publishPull,
  pullState,
  availableRepos,
} from "./stack-repos.js";
import { type Db, SkillError, lockWorkspace } from "./skills.js";
import { type github, type TreeChange } from "./github.js";
import { readTree } from "./github-sync.js";
import { pluginBundle, pluginBytes, credentialFile } from "./plugin-files.js";
import { blobStore } from "./blob-store.js";
import {
  readCatalog,
  catalog,
  catalogs,
  connections,
} from "./marketplace-catalog.js";
type Client = ReturnType<typeof github>;
export async function marketplaceState(db: Db, workspaceId: string) {
  const [repo] = await db
    .select()
    .from(marketplace)
    .where(
      and(
        eq(marketplace.workspaceId, workspaceId),
        eq(marketplace.enabled, true),
      ),
    );
  const stacks = repo
    ? await db
        .select({ name: stack.name, id: stackRepo.id })
        .from(stackRepo)
        .innerJoin(stack, eq(stack.id, stackRepo.stackId))
        .where(eq(stackRepo.marketplaceId, workspaceId))
        .orderBy(stack.name)
    : [];
  const reviews = repo
    ? await db
        .select({
          stack: stack.name,
          repoId: stackRepo.id,
          skill: skillTable.name,
          conflict: stackRepoSkill.conflict,
        })
        .from(stackRepo)
        .innerJoin(stack, eq(stack.id, stackRepo.stackId))
        .innerJoin(stackRepoSkill, eq(stackRepoSkill.stackRepoId, stackRepo.id))
        .innerJoin(skillTable, eq(skillTable.id, stackRepoSkill.skillId))
        .where(
          and(
            eq(stackRepo.marketplaceId, workspaceId),
            or(
              eq(stackRepoSkill.conflict, true),
              eq(stackRepoSkill.edited, true),
            ),
          ),
        )
    : [];
  return {
    stacks,
    reviews,
    error: repo?.lastError ?? null,
    fullName: repo?.fullName ?? null,
    status: !repo
      ? "not set up"
      : reviews.length
        ? "needs review"
        : repo.prNumber && !repo.dirty && !repo.leaseUntil && !repo.lastError
          ? "pull request open"
          : "up to date",
    refreshPending: !!(repo?.dirty || repo?.leaseUntil),
    prUrl:
      repo?.lastError || repo?.dirty || repo?.leaseUntil
        ? null
        : (repo?.prUrl ?? null),
    connections: repo ? connections(repo.fullName) : [],
  };
}
export async function chooseMarketplace(
  db: Db,
  client: Client,
  workspaceId: string,
  fullName: string | null,
) {
  const found = fullName
    ? (
        await availableRepos(db, client, { workspaceId, stackId: "" }, true)
      ).find((r) => r.fullName === fullName)
    : null;
  if (fullName && !found) throw new SkillError(404, "Repo unavailable.");
  const key = eq(marketplace.workspaceId, workspaceId);
  const lease = new Date(Date.now() + 5 * 60_000);
  const configure = (cleaned = false) =>
    db.transaction(async (tx) => {
      await lockWorkspace(tx, workspaceId);
      const [prior] = await tx
        .select()
        .from(marketplace)
        .where(eq(marketplace.workspaceId, workspaceId))
        .for("update");
      if (
        found &&
        (
          await tx
            .select()
            .from(githubRepo)
            .where(eq(githubRepo.repoId, found.repoId))
        ).length
      )
        throw new SkillError(409, "This repo is a connected source.");
      if (cleaned && prior?.leaseUntil?.getTime() !== lease.getTime())
        throw new SkillError(409, "Marketplace settings changed. Try again.");
      if (
        !cleaned &&
        prior?.leaseUntil &&
        prior.leaseUntil > new Date() &&
        prior.repoId !== found?.repoId
      )
        throw new SkillError(
          409,
          "Marketplace refresh in progress. Try again shortly.",
        );
      if (
        !cleaned &&
        prior &&
        (prior.prNumber || (prior.enabled && prior.branchHead && !found)) &&
        prior.repoId !== found?.repoId
      ) {
        await tx.update(marketplace).set({ leaseUntil: lease }).where(key);
        return prior;
      }
      if (prior)
        await tx
          .update(marketplace)
          .set({
            enabled: !!found,
            dirty: !!found,
            ...(cleaned && {
              leaseUntil: null,
              prNumber: null,
              prUrl: null,
              branchHead: null,
            }),
          })
          .where(eq(marketplace.workspaceId, workspaceId));
      if (prior && !found)
        await tx
          .delete(stackRepo)
          .where(eq(stackRepo.marketplaceId, workspaceId));
      if (found && prior && prior.repoId !== found.repoId)
        await tx
          .delete(marketplace)
          .where(eq(marketplace.workspaceId, workspaceId));
      if (found && prior?.repoId !== found.repoId)
        await tx.insert(marketplace).values({
          workspaceId,
          installationId: found.installationId,
          repoId: found.repoId,
          fullName: found.fullName,
        });
      return null;
    });
  const old = await configure();
  if (old) {
    try {
      const token = await client.token(old.installationId);
      if (!old.prNumber) {
        const branch = "nimbase/marketplace";
        await client.deleteBranchAt(
          old.fullName,
          token,
          branch,
          await client.mergedBranch(old.fullName, token, branch),
        );
      } else {
        const pull = await client.pull(old.fullName, token, old.prNumber);
        if (pull.state === "open")
          await client.closePull(old.fullName, token, old.prNumber);
        await client.deleteBranchAt(
          old.fullName,
          token,
          "nimbase/marketplace",
          old.branchHead,
        );
      }
    } catch {
      if (old.prNumber) {
        await db
          .update(marketplace)
          .set({ leaseUntil: null, ...(!found && { enabled: false }) })
          .where(and(key, eq(marketplace.leaseUntil, lease)));
        throw new SkillError(
          409,
          "Could not clean up " +
            old.fullName +
            ". Check GitHub access and retry.",
        );
      }
    }
    await configure(true);
  }
  if (found) await refreshMarketplace(db, client, workspaceId, true);
  return marketplaceState(db, workspaceId);
}
export async function refreshMarketplace(
  db: Db,
  client: Client,
  workspaceId: string,
  force = false,
  reset?: { id: string; skill: string },
) {
  const key = eq(marketplace.workspaceId, workspaceId);
  const until = new Date(Date.now() + 5 * 60_000);
  const claimed = await db.transaction(async (tx) => {
    const [r] = await tx.select().from(marketplace).where(key).for("update");
    if (!r?.enabled) return;
    if (
      !force &&
      (
        await tx
          .select({ id: importRun.userId })
          .from(importRun)
          .where(
            and(
              eq(importRun.workspaceId, workspaceId),
              isNull(importRun.finishedAt),
              gt(importRun.updatedAt, new Date(Date.now() - 5 * 60_000)),
            ),
          )
          .limit(1)
      ).length
    )
      return;
    if (r.leaseUntil && r.leaseUntil > new Date()) {
      if (reset)
        throw new SkillError(
          409,
          "Marketplace refresh in progress. Retry the reset shortly.",
        );
      if (force)
        await tx
          .update(marketplace)
          .set({ dirty: true, retryAfter: null })
          .where(key);
      return;
    }
    if (
      !force &&
      ((!r.dirty && !r.leaseUntil) ||
        (r.retryAfter && r.retryAfter > new Date()))
    )
      return;
    await tx
      .update(marketplace)
      .set({ leaseUntil: until, dirty: false })
      .where(key);
    return r;
  });
  if (!claimed) return;
  const repo = claimed;
  let claim = and(key, eq(marketplace.leaseUntil, until));
  try {
    const { ws, stacks, collision } = await db.transaction(async (tx) => {
      const [ws] = await tx
        .select()
        .from(workspace)
        .where(eq(workspace.id, workspaceId));
      const stacks = await tx
        .select({ stack })
        .from(stack)
        .innerJoin(stackGrant, eq(stackGrant.stackId, stack.id))
        .where(
          and(
            eq(stack.workspaceId, workspaceId),
            eq(stackGrant.kind, "workspace"),
            eq(stackGrant.subjectId, workspaceId),
          ),
        )
        .orderBy(stack.name);

      const [collision] = await tx
        .select({ id: stackRepo.id })
        .from(stackRepo)
        .innerJoin(stack, eq(stack.id, stackRepo.stackId))
        .where(
          and(
            eq(stackRepo.repoId, repo.repoId),
            eq(stack.name, "marketplace"),
            isNull(stackRepo.marketplaceId),
          ),
        );
      return { ws, stacks, collision };
    });
    const names = stacks.map((s) => s.stack.name);
    if (collision)
      throw new SkillError(
        409,
        "A stack delivery already uses the marketplace branch.",
      );
    const scan = await readTree(client, repo.fullName, repo.installationId);
    const branch = "nimbase/marketplace";
    if (scan.branch === branch)
      throw new SkillError(
        409,
        "The marketplace branch is the default branch.",
      );
    const state = await pullState(client, repo, scan, branch);
    if (state === "merged") repo.owned = repo.pending;
    const baseModes =
      state === "merged" ? repo.pluginModes.pending : repo.pluginModes.base;
    const nextModes: Record<string, boolean> = {};
    const indexes = new Map<string, string | undefined>();
    for (const path of catalogs) {
      const entry = scan.tree.tree.find((e) => e.path === path);
      if (entry && (entry.type !== "blob" || entry.mode === "120000"))
        throw new SkillError(409, "Invalid marketplace file: " + path);
      const existing = entry
        ? (await client.blob(repo.fullName, entry.sha, scan.token)).toString()
        : undefined;
      indexes.set(path, existing);
      for (const item of readCatalog(path, existing).plugins) {
        const source =
          typeof item.source === "string"
            ? item.source
            : item.source?.source === "local"
              ? item.source.path
              : null;
        if (
          names.includes(item.name) &&
          source === "./plugins/" + item.name &&
          !repo.owned.includes(item.name)
        )
          repo.owned.push(item.name);
      }
    }
    const changes: TreeChange[] = [],
      body: string[] = [],
      keep = new Set<string>(),
      planned = new Set<string>();
    async function write(
      path: string,
      content: Buffer,
      binary = false,
      executable?: boolean,
    ) {
      keep.add(path);
      const entry = scan.tree.tree.find((e) => e.path === path);
      const mode =
        (executable ?? entry?.mode === "100755") ? "100755" : "100644";
      if (
        mode === (entry?.mode ?? "100644") &&
        entry?.type === "blob" &&
        entry.mode !== "120000" &&
        (await client.blob(repo.fullName, entry.sha, scan.token)).equals(
          content,
        )
      )
        return;
      changes.push({
        path,
        mode,
        type: "blob",
        ...(binary
          ? { sha: await client.createBlob(repo.fullName, content, scan.token) }
          : { content: content.toString() }),
      });
    }
    const tracking: {
      id: string;
      rows: (typeof stackRepoSkill.$inferInsert)[];
    }[] = [];
    const publications = await db.transaction(
      async (tx) => {
        const result = [];
        for (const { stack: s } of stacks) {
          const folder = "plugins/" + s.name;
          if (
            !repo.owned.includes(s.name) &&
            scan.tree.tree.some(
              (e) => e.path === folder || e.path.startsWith(folder + "/"),
            )
          )
            throw new SkillError(
              409,
              "Marketplace folder already exists: " + folder,
            );
          await tx
            .insert(stackRepo)
            .values({
              stackId: s.id,
              marketplaceId: workspaceId,
              repoId: repo.repoId,
              installationId: repo.installationId,
              fullName: repo.fullName,
              folder,
              defaultBranch: scan.branch,
            })
            .onConflictDoNothing();
          const [target] = await tx
            .select()
            .from(stackRepo)
            .where(
              and(
                eq(stackRepo.stackId, s.id),
                eq(stackRepo.marketplaceId, workspaceId),
              ),
            );
          const inputs = await publicationMembers(tx, target, state);
          const bundleMembers = inputs.versions.map(({ member, latest }) => ({
            ...member,
            files: latest
              .filter((f) => "content" in f)
              .filter((f) => !credentialFile(f.path)),
          }));
          const [plugin] = await pluginBundle(tx, s, bundleMembers, folder);
          result.push({ s, target, inputs, plugin, folder });
        }
        return result;
      },
      { isolationLevel: "repeatable read" },
    );
    for (const { s, target, inputs, plugin, folder } of publications) {
      const plan = await planStack(
        db,
        client,
        target,
        scan,
        s.name,
        state,
        reset?.id === target.id ? reset.skill : undefined,
        inputs,
      );
      changes.push(...plan.changes);
      for (const skill of new Set([...plan.kept, ...plan.conflicts]))
        body.push("Review: " + s.name + "/" + skill);
      for (const path of new Set(plan.skipped)) body.push(path);
      tracking.push({ id: target.id, rows: plan.rows });
      for (const name of plan.removed)
        body.push("Removed: " + s.name + "/" + name);

      for (const path of plan.keep) keep.add(path);
      for (const change of plan.changes) planned.add(change.path);
      const declared = new Set<string>();
      async function writePluginFile(
        path: string,
        input: Buffer,
        binary: boolean,
        executable?: boolean,
      ) {
        if (credentialFile(path)) return;
        let bytes = pluginBytes(path, input, [], declared);
        if (!bytes) return;
        if (/(^|\/)plugin\.json$/.test(path)) {
          const value = JSON.parse(bytes.toString());
          if ("version" in value) {
            delete value.version;
            bytes = Buffer.from(JSON.stringify(value, null, 2) + "\n");
          }
        }
        const target = folder + "/" + path;
        if (executable !== undefined) nextModes[target] = executable;
        const existing = scan.tree.tree.find(
          (e) => e.path === target && e.type === "blob" && e.mode !== "120000",
        );
        const first = existing && !(target in baseModes);
        if (first) baseModes[target] = executable ?? existing.mode === "100755";
        await write(
          target,
          bytes,
          binary,
          existing && (first || baseModes[target] === executable)
            ? undefined
            : executable,
        );
      }
      const files = plugin.files.sort(
        (a, b) =>
          Number(b.path.endsWith("plugin.json")) -
          Number(a.path.endsWith("plugin.json")),
      );
      for (const f of files)
        await writePluginFile(
          f.path,
          Buffer.from(f.content),
          false,
          f.executable,
        );
      for (const f of plugin.attachments ?? [])
        await writePluginFile(
          f.path,
          await blobStore(db).get(f.hash),
          true,
          f.executable,
        );
      if (!repo.owned.includes(s.name)) body.push("Added: " + s.name);
    }
    const owned = new Set([...repo.owned, ...names]);
    for (const e of scan.tree.tree) {
      const [plugins, name] = e.path.split("/");
      if (
        plugins === "plugins" &&
        owned.has(name) &&
        e.type === "blob" &&
        !keep.has(e.path) &&
        !planned.has(e.path)
      )
        changes.push({
          path: e.path,
          type: "blob",
          mode: e.mode ?? "100644",
          sha: null,
        });
    }
    const updated = new Set<string>();
    for (const name of names) {
      if (
        repo.owned.includes(name) &&
        changes.some((c) => c.path.startsWith("plugins/" + name + "/"))
      )
        updated.add(name);
    }
    for (const name of repo.owned.filter((n) => !names.includes(n)))
      body.push("Removed: " + name);
    for (const [path, existing] of indexes) {
      await write(
        path,
        Buffer.from(
          catalog(
            path,
            existing,
            ws.name,
            repo.owned,
            stacks.map((s) => s.stack),
            updated,
          ),
        ),
      );
    }
    for (const name of updated) body.push("Updated: " + name);
    const renewed = new Date(Date.now() + 5 * 60_000);
    const [latest] = await db
      .update(marketplace)
      .set({ leaseUntil: renewed })
      .where(claim)
      .returning({ dirty: marketplace.dirty });
    if (!latest) return;
    claim = and(key, eq(marketplace.leaseUntil, renewed));
    if (latest.dirty && !reset) {
      await db.update(marketplace).set({ leaseUntil: null }).where(claim);
      await refreshMarketplace(db, client, workspaceId);
      return;
    }
    const { pr, url, branchHead } = await publishPull(
      client,
      repo.fullName,
      scan,
      branch,
      repo.prNumber,
      repo.prUrl,
      changes,
      "Update workspace marketplace",
      body.join("\n"),
      repo.branchHead,
    );
    const again = await db.transaction(async (tx) => {
      const [current] = await tx
        .select()
        .from(marketplace)
        .where(claim)
        .for("update");
      if (!current) return false;
      for (const target of tracking) {
        await tx
          .delete(stackRepoSkill)
          .where(eq(stackRepoSkill.stackRepoId, target.id));
        if (target.rows.length)
          await tx.insert(stackRepoSkill).values(target.rows);
      }
      await tx.delete(stackRepo).where(
        and(
          eq(stackRepo.marketplaceId, workspaceId),
          stacks.length
            ? notInArray(
                stackRepo.stackId,
                stacks.map((s) => s.stack.id),
              )
            : undefined,
        ),
      );
      await tx
        .update(stackRepo)
        .set({ prNumber: pr, prUrl: url, checkedAt: new Date() })
        .where(eq(stackRepo.marketplaceId, workspaceId));
      await tx
        .update(marketplace)
        .set({
          leaseUntil: null,
          lastError: null,
          retryAfter: null,
          failures: 0,
          branchHead:
            branchHead ?? (!pr && !repo.prNumber ? repo.branchHead : null),
          prNumber: pr,
          prUrl: url,
          pluginModes: { base: pr ? baseModes : nextModes, pending: nextModes },
          owned: pr ? repo.owned : names,
          pending: names,
        })
        .where(eq(marketplace.workspaceId, workspaceId));
      return current.dirty;
    });
    if (again) await refreshMarketplace(db, client, workspaceId);
  } catch (error) {
    const message = (error instanceof Error ? error.message : "Refresh failed.")
      .split("\n")[0]
      .slice(0, 240);
    await db
      .update(marketplace)
      .set({
        dirty: true,
        leaseUntil: null,
        failures: repo.failures + 1,
        lastError: message + " Check the repo and refresh.",
        retryAfter: new Date(
          Date.now() + Math.min(60, 2 ** repo.failures) * 60_000,
        ),
      })
      .where(claim);
  }
}
