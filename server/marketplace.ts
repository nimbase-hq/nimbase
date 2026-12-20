import { and, eq, isNull, notInArray, or } from "drizzle-orm";
import {
  marketplace,
  workspace,
  skill as skillTable,
  stack,
  stackGrant,
  stackRepo,
  stackRepoSkill,
} from "./db/schema.js";
import {
  planStack,
  publishPull,
  pullState,
  availableRepos,
} from "./stack-repos.js";
import { type Db, SkillError, lockWorkspace } from "./skills.js";
import { type github, type TreeChange } from "./github.js";
import { readTree } from "./github-sync.js";
import { pluginBundle, pluginBytes, credentialFile } from "./plugin-files.js";
import { blobStore } from "./blob-store.js";
import { catalog, catalogs, connections } from "./marketplace-catalog.js";
type Client = ReturnType<typeof github>;
export async function marketplaceState(db: Db, workspaceId: string) {
  const [repo] = await db
    .select()
    .from(marketplace)
    .where(eq(marketplace.workspaceId, workspaceId));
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
    fullName: repo?.fullName ?? null,
    status: !repo
      ? "not set up"
      : reviews.length || repo.dirty
        ? "needs review"
        : repo.prNumber
          ? "pull request open"
          : "up to date",
    prUrl: repo?.prUrl ?? null,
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
  await db.transaction(async (tx) => {
    await lockWorkspace(tx, workspaceId);
    const [prior] = await tx
      .select()
      .from(marketplace)
      .where(eq(marketplace.workspaceId, workspaceId));
    if (prior && prior.repoId !== found?.repoId)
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
    if (found) await refreshMarketplace(tx, client, workspaceId, true);
  });
  return marketplaceState(db, workspaceId);
}
export async function refreshMarketplace(
  db: Db,
  client: Client,
  workspaceId: string,
  force = false,
  reset?: { id: string; skill: string },
) {
  await db.transaction(async (tx) => {
    await lockWorkspace(tx, workspaceId);
    const [repo] = await tx
      .select()
      .from(marketplace)
      .where(eq(marketplace.workspaceId, workspaceId))
      .for("update");
    if (!repo || (!force && !repo.dirty)) return;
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
    const names = stacks.map((s) => s.stack.name);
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
    const changes: TreeChange[] = [],
      body: string[] = [],
      keep = new Set<string>(),
      skillFolders: string[] = [];
    async function write(path: string, content: Buffer, binary = false) {
      keep.add(path);
      const entry = scan.tree.tree.find((e) => e.path === path);
      if (
        entry?.type === "blob" &&
        entry.mode !== "120000" &&
        (await client.blob(repo.fullName, entry.sha, scan.token)).equals(
          content,
        )
      )
        return;
      changes.push({
        path,
        mode: "100644",
        type: "blob",
        ...(binary
          ? { sha: await client.createBlob(repo.fullName, content, scan.token) }
          : { content: content.toString() }),
      });
    }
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
      const plan = await planStack(
        tx,
        client,
        target,
        scan,
        s.name,
        state,
        reset?.id === target.id ? reset.skill : undefined,
      );
      changes.push(...plan.changes);
      for (const skill of new Set([...plan.kept, ...plan.conflicts]))
        body.push("Review: " + s.name + "/" + skill);
      for (const path of new Set(plan.skipped))
        body.push("File too large: " + path);
      await tx
        .delete(stackRepoSkill)
        .where(eq(stackRepoSkill.stackRepoId, target.id));
      if (plan.rows.length) await tx.insert(stackRepoSkill).values(plan.rows);
      const [plugin, ...skills] = await pluginBundle(
        tx,
        s,
        plan.bundleMembers,
        folder,
      );
      for (const skill of skills) skillFolders.push(skill.name + "/");
      const declared = new Set<string>();
      async function writePluginFile(
        path: string,
        input: Buffer,
        binary: boolean,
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
        await write(folder + "/" + path, bytes, binary);
      }
      const files = plugin.files.sort(
        (a, b) =>
          Number(b.path.endsWith("plugin.json")) -
          Number(a.path.endsWith("plugin.json")),
      );
      for (const f of files)
        await writePluginFile(f.path, Buffer.from(f.content), false);
      for (const f of plugin.attachments ?? [])
        await writePluginFile(f.path, await blobStore(tx).get(f.hash), true);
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
        !skillFolders.some((prefix) => e.path.startsWith(prefix))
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
    for (const path of catalogs) {
      const entry = scan.tree.tree.find((e) => e.path === path);
      const existing = entry
        ? (await client.blob(repo.fullName, entry.sha, scan.token)).toString()
        : undefined;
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
    const { pr, url } = await publishPull(
      client,
      repo.fullName,
      scan,
      branch,
      repo.prNumber,
      repo.prUrl,
      changes,
      "Update workspace marketplace",
      body.join("\n"),
    );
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
        dirty: false,
        prNumber: pr,
        prUrl: url,
        owned: pr ? repo.owned : names,
        pending: names,
      })
      .where(eq(marketplace.workspaceId, workspaceId));
  });
}
