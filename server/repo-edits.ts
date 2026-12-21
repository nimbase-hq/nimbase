import { and, eq, isNull, sql } from "drizzle-orm";
import {
  githubRepo,
  skill,
  stack,
  stackPluginFile,
  stackRepo,
} from "./db/schema.js";
import type { github, TreeChange } from "./github.js";
import {
  latestRepoVersion,
  planRepoSkill,
  readFolder,
  readTree,
  syncRepo,
} from "./github-sync.js";
import { groupSkills } from "./repo-shape.js";
import { publishPull, treeChanges } from "./stack-repos.js";
import { lockWorkspace, type Db } from "./skills.js";

export async function refreshRepoEdits(
  db: Db,
  client: ReturnType<typeof github>,
  repoId: string,
): Promise<void> {
  for (let pass = 1; pass <= 4; pass++) {
    if (!(await refreshPass(db, client, repoId, pass))) return;
  }
}

async function refreshPass(
  db: Db,
  client: ReturnType<typeof github>,
  repoId: string,
  pass: number,
) {
  const key = eq(githubRepo.id, repoId);
  const lease = () => new Date(Date.now() + 300000);
  const until = lease();
  const [repo] = await db
    .update(githubRepo)
    .set({ leaseUntil: until, dirty: false })
    .where(
      and(
        key,
        eq(githubRepo.writeBack, true),
        sql`(${githubRepo.dirty} or ${githubRepo.leaseUntil} is not null) and (${githubRepo.leaseUntil} is null or ${githubRepo.leaseUntil} <= now()) and (${githubRepo.retryAfter} is null or ${githubRepo.retryAfter} <= now())`,
      ),
    )
    .returning();
  if (!repo) return;
  let claim = and(key, eq(githubRepo.leaseUntil, until));
  try {
    if (pass > 3)
      throw new Error(
        "Repository changed during three refresh passes. Retry after backoff.",
      );
    const [collision] = await db
      .select({ id: stackRepo.id })
      .from(stackRepo)
      .innerJoin(stack, eq(stack.id, stackRepo.stackId))
      .where(
        and(
          eq(stackRepo.repoId, repo.repoId),
          eq(stack.name, "skill-edits"),
          isNull(stackRepo.marketplaceId),
        ),
      );
    if (collision)
      throw new Error("A stack delivery already uses the skill-edits branch.");
    let scan = await readTree(client, repo.fullName, repo.installationId);
    const branch = "nimbase/skill-edits";
    for (let attempt = 0; ; attempt++) {
      const pull =
        repo.prNumber && repo.prUrl
          ? await client.pull(repo.fullName, scan.token, repo.prNumber)
          : null;
      if (
        scan.head.sha === repo.lastSha &&
        (!pull || (pull.state === "open" && !pull.merged))
      )
        break;
      if (attempt === 2)
        throw new Error(
          "Repository head changed during refresh. Retry after sync.",
        );
      const result = await syncRepo(db, client, repoId, repo.workspaceId);
      const [current] = await db.select().from(githubRepo).where(claim);
      if (!current) return;
      if (current.lastSha !== scan.head.sha && result.skipped.length)
        throw new Error(result.skipped.join("\n"));
      Object.assign(repo, current);
      scan = await readTree(client, repo.fullName, repo.installationId);
    }
    if (repo.prNumber && !repo.prUrl) {
      await db
        .update(githubRepo)
        .set({ leaseUntil: null, lastError: null })
        .where(claim);
      return;
    }
    const rows = await db
      .select()
      .from(skill)
      .where(and(eq(skill.repoId, repoId), eq(skill.kind, "skill")));
    const grouped = groupSkills(
      scan.tree.tree,
      repo.selection ? new Set(rows.map((r) => r.folder ?? "")) : undefined,
    );
    const pluginPaths = new Set(
      (
        await db
          .select({ folder: stack.folder, path: stackPluginFile.path })
          .from(stackPluginFile)
          .innerJoin(stack, eq(stack.id, stackPluginFile.stackId))
          .where(eq(stack.repoId, repoId))
      ).map(({ folder, path }) =>
        folder && !folder.startsWith("./") ? folder + "/" + path : path,
      ),
    );
    const held = new Set(
      (
        await db
          .select({ folders: stack.heldFolders })
          .from(stack)
          .where(eq(stack.repoId, repoId))
      ).flatMap((row) => row.folders ?? []),
    );
    const changes: TreeChange[] = [];
    const tracking: {
      id: string;
      pending: number | null;
      conflict: boolean;
      base: number | null;
    }[] = [];
    const body = [
      "Nimbase rebuilds this branch. Commits pushed to it are overwritten.",
    ];
    for (const row of rows) {
      if (row.state === "archived" || held.has(row.folder ?? "")) continue;
      const latest = await latestRepoVersion(db, row.id);
      if (
        latest === row.repoBase &&
        row.repoPending === null &&
        !row.repoConflict
      )
        continue;
      const folder = row.folder ?? "";
      const entries = grouped.get(folder);
      const copy = entries
        ? await readFolder(
            client,
            repo.fullName,
            scan.token,
            folder,
            entries,
            !!repo.selection,
          )
        : null;
      const remote = copy ? [...copy.files, ...copy.attachments] : [];
      const plan = await planRepoSkill(
        db,
        row,
        latest,
        copy ? remote : undefined,
        repo.fullName,
        copy?.name,
      );
      if (plan.kind === "take" && copy && copy.name !== row.name) {
        const sync = await syncRepo(
          db,
          client,
          repoId,
          repo.workspaceId,
          scan.head.sha,
        );
        if (!sync.imported.includes(copy.name))
          throw new Error(
            sync.skipped.join("\n") || "Could not import the renamed skill.",
          );
        await db
          .update(githubRepo)
          .set({ dirty: true, leaseUntil: null })
          .where(claim);
        return true;
      }
      const delta = await treeChanges(
        db,
        client,
        repo.fullName,
        scan,
        folder ? folder + "/" : "",
        remote,
        plan.files,
      );
      for (const change of delta) {
        const nested = [...grouped.keys()].some(
          (other) =>
            other !== folder &&
            other.startsWith(folder ? folder + "/" : "") &&
            change.path.startsWith(other + "/"),
        );
        if (
          nested ||
          (change.path.endsWith("/SKILL.md") &&
            change.path !== (folder ? folder + "/" : "") + "SKILL.md") ||
          pluginPaths.has(change.path) ||
          change.mode === "120000"
        )
          throw new Error("Change " + change.path + " in the repository.");
      }
      changes.push(...delta);
      const conflict =
        plan.kind === "conflict" || (!entries && latest !== row.repoBase);
      if (conflict) body.push("Review: " + row.name);
      if (delta.length) body.push("Updated: " + row.name);
      tracking.push({
        id: row.id,
        base:
          plan.kind === "advance" || plan.kind === "nothing"
            ? latest
            : row.repoBase,
        pending: delta.length ? latest : null,
        conflict,
      });
    }
    const renewed = lease();
    const [current] = await db
      .update(githubRepo)
      .set({ leaseUntil: renewed })
      .where(and(claim, sql`${githubRepo.leaseUntil} > now()`))
      .returning();
    if (!current) return;
    claim = and(key, eq(githubRepo.leaseUntil, renewed));
    const pullChanged = (current: typeof repo) =>
      current.prNumber !== repo.prNumber ||
      current.prUrl !== repo.prUrl ||
      current.branchHead !== repo.branchHead;
    if (
      current.dirty ||
      current.lastSha !== scan.head.sha ||
      pullChanged(current)
    ) {
      await db
        .update(githubRepo)
        .set({ leaseUntil: null, dirty: true })
        .where(claim);
      return true;
    }
    const { pr, url, branchHead } = await publishPull(
      client,
      repo.fullName,
      scan,
      branch,
      repo.prNumber,
      repo.prUrl,
      changes,
      "Update connected skills",
      body.join("\n"),
      repo.branchHead,
    );
    const published = pr
      ? await client.pull(repo.fullName, scan.token, pr)
      : null;
    const again = await db.transaction(async (tx) => {
      await lockWorkspace(tx, repo.workspaceId);
      const [current] = await tx
        .select()
        .from(githubRepo)
        .where(claim)
        .for("update");
      if (!current) return false;
      if (pullChanged(current)) {
        await tx.update(githubRepo).set({ leaseUntil: null }).where(claim);
        return current.dirty;
      }
      const stale =
        current.lastSha !== scan.head.sha ||
        (published !== null &&
          (published.state !== "open" || published.merged));
      if (!stale)
        for (const row of tracking)
          await tx
            .update(skill)
            .set({
              repoBase: row.base,
              repoPending: row.pending,
              repoConflict: row.conflict,
            })
            .where(and(eq(skill.id, row.id), eq(skill.repoId, repoId)));
      await tx
        .update(githubRepo)
        .set({
          prNumber: pr,
          prUrl: url,
          branchHead,
          dirty: current.dirty || stale,
          leaseUntil: null,
          failures: 0,
          retryAfter: null,
          lastError: null,
        })
        .where(claim);
      return current.dirty || stale;
    });
    return again;
  } catch (error) {
    await db
      .update(githubRepo)
      .set({
        leaseUntil: null,
        dirty: true,
        failures: repo.failures + 1,
        lastError: (error instanceof Error
          ? error.message
          : "Refresh failed."
        ).slice(0, 240),
        retryAfter: new Date(
          Date.now() + Math.min(60, 2 ** repo.failures) * 60000,
        ),
      })
      .where(claim);
  }
}
