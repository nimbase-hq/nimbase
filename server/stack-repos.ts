import { memberContext } from "./people.js";
import { z } from "zod";
import { and, eq, desc } from "drizzle-orm";
import { merge } from "node-diff3";
import { createPatch } from "diff";
import {
  githubInstallation,
  stackRepo,
  stackRepoSkill,
  stack,
  skillVersion,
} from "./db/schema.js";
import { type github, type TreeChange } from "./github.js";
import { readTree } from "./github-sync.js";
import { stackMembers } from "./stacks.js";
import {
  historyVersion,
  SkillError,
  type Db,
  lockWorkspace,
  type Access,
  saveSkill,
  requireLocal,
  skillPermission,
  requireEdit,
} from "./skills.js";
import { fileText, limitMessage } from "../shared/file-limits.js";
import { blobStore, rawAttachment, storageLimits } from "./blob-store.js";
import type { Attachment } from "../shared/skills.js";
type Client = ReturnType<typeof github>;
type Scan = Awaited<ReturnType<typeof readTree>>;
type Files = { path: string; content: string }[];
type RepoFile = Files[number] | (Attachment & { bytes?: Buffer });
async function versionCopy(
  db: Db,
  id: string,
  version: number,
): Promise<RepoFile[]> {
  const row = await historyVersion(db, id, version);
  return [...row.files, ...row.attachments];
}
type Repo = typeof stackRepo.$inferSelect;
async function members(db: Db, id: string) {
  return Promise.all(
    (await stackMembers(db, id)).map(async (m) => {
      const [v] = await db
        .select({ latest: skillVersion.number })
        .from(skillVersion)
        .where(eq(skillVersion.skillId, m.skillId))
        .orderBy(desc(skillVersion.number))
        .limit(1);
      return { ...m, ...v };
    }),
  );
}
function detectedFolder(scan: Scan, fallback: string) {
  for (const folder of [".agents/skills", ".claude/skills"])
    if (
      scan.tree.tree.some(
        (e) =>
          e.type === "blob" &&
          e.mode !== "120000" &&
          e.path.startsWith(folder + "/") &&
          /^[^/]+\/SKILL\.md$/.test(e.path.slice(folder.length + 1)),
      )
    )
      return folder;
  return fallback;
}
async function copy(client: Client, repo: Repo, scan: Scan, name: string) {
  const prefix = repo.folder + "/" + name + "/";
  const entries = scan.tree.tree.filter(
    (e) => e.type === "blob" && e.path.startsWith(prefix),
  );
  if (entries.length > storageLimits.files)
    throw new SkillError(400, limitMessage("files", storageLimits));
  const files: RepoFile[] = [];
  let total = 0;
  for (const e of entries) {
    if (e.mode === "120000") throw new Error("The skill contains a link.");
    if ((e.size ?? 0) > storageLimits.attachment)
      throw new SkillError(413, limitMessage("attachment", storageLimits));
    const bytes = await client.blob(repo.fullName, e.sha, scan.token);
    total += bytes.length;
    if (total > storageLimits.total)
      throw new SkillError(413, limitMessage("total", storageLimits));
    if (bytes.length > storageLimits.attachment)
      throw new SkillError(413, limitMessage("attachment", storageLimits));
    const path = e.path.slice(prefix.length);
    const content = fileText(bytes);
    files.push(
      content === undefined ? rawAttachment(path, bytes) : { path, content },
    );
  }
  return files;
}
function withoutEnding(content: string) {
  return content.endsWith("\n") ? content.slice(0, -1) : content;
}
function fileKey(f: RepoFile | undefined) {
  return !f
    ? undefined
    : "hash" in f
      ? "binary:" + f.hash
      : "text:" + withoutEnding(f.content);
}
function sameCopies(a: RepoFile[], b: RepoFile[]) {
  return (
    a.length === b.length &&
    a.every((f) => fileKey(f) === fileKey(b.find((g) => g.path === f.path)))
  );
}
function mergeCopies(
  base: RepoFile[],
  ours: RepoFile[],
  theirs: RepoFile[],
  repo: string,
  name: string,
) {
  const opaque = new Set(
    [...base, ...ours, ...theirs].filter((f) => "hash" in f).map((f) => f.path),
  );
  const text = (list: RepoFile[]) =>
    list.filter((f) => "content" in f).filter((f) => !opaque.has(f.path));
  const merged = mergeFiles(text(base), text(ours), text(theirs), repo, name);
  const files: RepoFile[] = [...merged.files];
  let conflict = merged.conflict;
  for (const path of opaque) {
    const before = base.find((f) => f.path === path),
      local = ours.find((f) => f.path === path),
      remote = theirs.find((f) => f.path === path);
    const changed = fileKey(local) !== fileKey(before);
    const overlap =
      changed &&
      fileKey(remote) !== fileKey(before) &&
      fileKey(local) !== fileKey(remote);
    conflict ||= overlap;
    const chosen = changed && !overlap ? local : remote;
    if (chosen) files.push(chosen);
  }
  return { files, conflict };
}
export function mergeFiles(
  base: Files,
  ours: Files,
  theirs: Files,
  repo: string,
  name: string,
) {
  const files: Files = [];
  let conflict = false;
  for (const path of new Set([...ours, ...theirs].map((f) => f.path))) {
    const at = (list: Files) => list.find((f) => f.path === path)?.content;
    const original = at(ours) ?? at(theirs)!;
    const normalized = (list: Files) => {
      const content = at(list);
      return content === undefined ? undefined : withoutEnding(content);
    };
    const a = normalized(ours),
      o = normalized(base),
      b = normalized(theirs);
    if (a === undefined && o !== undefined) continue;
    if (a === o || a === b) {
      if (b !== undefined) files.push({ path, content: at(theirs)! });
      continue;
    }
    if (o === b) {
      if (a !== undefined) files.push({ path, content: at(ours)! });
      continue;
    }
    const lines = (s: string | undefined) =>
      s === undefined ? [] : s.split("\n");
    const result = merge(lines(a), lines(o), lines(b), {
      label: { a: repo, b: name },
    });
    conflict ||= result.conflict;
    files.push({
      path,
      content: result.result.join("\n") + (original.endsWith("\n") ? "\n" : ""),
    });
  }
  return { files, conflict };
}
const running = new Map<string, Promise<void>>();
export async function deliver(
  db: Db,
  client: Client,
  id: string,
  options?: { replace?: string },
) {
  return queueRepo(id, () => update(db, client, id, options?.replace));
}
async function queueRepo(id: string, work: () => Promise<void>) {
  const previous = running.get(id);
  const task = (previous ?? Promise.resolve()).catch(() => {}).then(work);
  running.set(id, task);
  try {
    await task;
  } finally {
    if (running.get(id) === task) running.delete(id);
  }
}
async function update(db: Db, client: Client, id: string, replace?: string) {
  const [record] = await db
    .select({
      repo: stackRepo,
      name: stack.name,
      workspaceId: stack.workspaceId,
    })
    .from(stackRepo)
    .innerJoin(stack, eq(stack.id, stackRepo.stackId))
    .where(eq(stackRepo.id, id));
  if (!record) return;
  const { repo, name, workspaceId } = record,
    full = repo.fullName;
  const scan = await readTree(client, full, repo.installationId);
  if (!repo.checkedAt) repo.folder = detectedFolder(scan, repo.folder);
  const previous = await db
    .select()
    .from(stackRepoSkill)
    .where(eq(stackRepoSkill.stackRepoId, id));
  let pr = repo.prNumber,
    url = repo.prUrl;
  const branch = "nimbase/" + name;
  if (pr) {
    const pull = await client.pull(full, scan.token, pr);
    if (pull.state === "closed" || pull.merged) {
      if (pull.merged && branch !== scan.branch)
        await client.deleteBranch(full, scan.token, branch);
      for (const row of previous) {
        if (pull.merged && row.pending !== null) row.base = row.pending;
        row.pending = null;
        row.resetting = false;
        row.conflict = false;
      }
      pr = null;
      url = null;
    }
  }
  const changes: TreeChange[] = [],
    rows: typeof previous = [],
    links: string[] = [],
    updated: string[] = [],
    kept: string[] = [],
    conflicts: string[] = [];
  const linked =
    repo.folder === ".agents/skills" &&
    scan.tree.tree.some(
      (e) => e.mode === "120000" && /^\.claude\/skills\/[^/]+$/.test(e.path),
    );
  for (const m of await members(db, repo.stackId)) {
    const old = previous.find((r) => r.skillId === m.skillId);
    const row = old ?? {
      stackRepoId: id,
      skillId: m.skillId,
      base: m.latest,
      edited: false,
      conflict: false,
      pending: null,
      resetting: false,
    };
    const ours = await copy(client, repo, scan, m.name);
    const latest = await versionCopy(db, m.skillId, m.latest);
    const base =
      row.base === m.latest
        ? latest
        : await versionCopy(db, m.skillId, row.base);
    row.resetting ||= replace === m.name;
    row.edited = ours.length > 0 && !sameCopies(ours, base);
    row.pending = null;
    row.conflict = false;
    let target: RepoFile[] = ours;
    if (row.resetting || !ours.length) target = latest;
    else if (row.base !== m.latest) {
      const result = row.edited
        ? mergeCopies(base, ours, latest, full, name)
        : { files: latest, conflict: false };
      target = result.files;
      row.conflict = result.conflict;
    }
    if (row.edited && !row.resetting) kept.push(m.name);
    if (row.conflict) conflicts.push(m.name);
    if (!sameCopies(target, ours)) {
      row.pending = m.latest;
      updated.push(m.name);
      const prefix = repo.folder + "/" + m.name + "/";
      for (const path of new Set([...ours, ...target].map((f) => f.path))) {
        const next = target.find((f) => f.path === path);
        if (next && "hash" in next) {
          if (fileKey(next) !== fileKey(ours.find((f) => f.path === path)))
            changes.push({
              path: prefix + path,
              mode: "100644",
              type: "blob",
              sha: await client.createBlob(
                full,
                next.bytes ?? (await blobStore(db).get(next.hash)),
                scan.token,
              ),
            });
          continue;
        }
        const content = next?.content;
        const oldFile = ours.find((f) => f.path === path);
        const existing =
          oldFile && "content" in oldFile ? oldFile.content : undefined;
        if (
          content !== undefined &&
          existing !== undefined &&
          withoutEnding(content) === withoutEnding(existing)
        )
          continue;
        const mode =
          scan.tree.tree.find((e) => e.path === prefix + path)?.mode ??
          "100644";
        changes.push({
          path: prefix + path,
          mode,
          type: "blob",
          ...(content === undefined
            ? { sha: null }
            : {
                content:
                  existing === undefined
                    ? content
                    : withoutEnding(content) +
                      (existing.endsWith("\n") ? "\n" : ""),
              }),
        });
      }
    } else {
      row.resetting = false;
      row.base = m.latest;
      row.edited = !sameCopies(ours, latest);
    }
    const link = ".claude/skills/" + m.name;
    if (
      linked &&
      target.length &&
      !scan.tree.tree.some((e) => e.path === link)
    ) {
      changes.push({
        path: link,
        mode: "120000",
        type: "blob",
        content: "../../.agents/skills/" + m.name,
      });
      links.push(m.name);
    }
    rows.push(row);
  }
  if ((changes.length || pr) && branch === scan.branch)
    throw new SkillError(409, "The delivery branch is the default branch.");
  if (!changes.length && pr) {
    await client.closePull(full, scan.token, pr);
    await client.deleteBranch(full, scan.token, branch);
    pr = null;
    url = null;
  } else if (changes.length) {
    const title = "Update " + name + " skills";
    const tree = await client.createTree(
      full,
      scan.token,
      scan.tree.sha,
      changes,
    );
    const head = (
      await client.createCommit(
        full,
        scan.token,
        title,
        tree.sha,
        scan.head.sha,
      )
    ).sha;
    await client.pointBranch(full, scan.token, branch, head, !!pr);
    const body = [
      ...(updated.length ? ["Updated: " + updated.join(", ")] : []),
      "Repo edits kept: " + (kept.join(", ") || "none"),
      "Overlapping edits to review: " + (conflicts.join(", ") || "none"),
      ...(links.length ? ["Links added: " + links.join(", ")] : []),
    ].join("\n");
    if (pr) await client.updatePull(full, scan.token, pr, title, body);
    else {
      const pull = await client.openPull(
        full,
        scan.token,
        branch,
        scan.branch,
        title,
        body,
      );
      pr = pull.number;
      url = pull.html_url;
    }
  }
  await db.transaction(async (tx) => {
    await lockWorkspace(tx, workspaceId);
    const saved = await tx
      .update(stackRepo)
      .set({
        folder: repo.folder,
        defaultBranch: scan.branch,
        checkedAt: new Date(),
        prNumber: pr,
        prUrl: url,
      })
      .where(eq(stackRepo.id, id))
      .returning({ id: stackRepo.id });
    if (!saved.length) return;
    await tx.delete(stackRepoSkill).where(eq(stackRepoSkill.stackRepoId, id));
    if (rows.length) await tx.insert(stackRepoSkill).values(rows);
  });
}
function displayFiles(files: RepoFile[]) {
  return files
    .map((f) =>
      "content" in f
        ? f
        : { path: f.path, content: "Binary (" + f.size + " bytes) " + f.hash },
    )
    .map(({ path, content }) => ({
      path,
      content: !content.endsWith("\n") ? content + "\n" : content,
    }));
}
async function describe(
  db: Db,
  repo: Repo,
  live?: { client: Client; scan: Scan; allFiles: boolean },
) {
  const rows = await db
    .select()
    .from(stackRepoSkill)
    .where(eq(stackRepoSkill.stackRepoId, repo.id));
  const skills = await Promise.all(
    (await members(db, repo.stackId)).map(async (m) => {
      const row = rows.find((r) => r.skillId === m.skillId);
      let edited = row?.edited,
        patch: string | undefined;
      if (live && row && !row.resetting) {
        const files = await copy(live.client, repo, live.scan, m.name);
        const ours = displayFiles(files);
        const shared = await versionCopy(db, m.skillId, row.base);
        const base = displayFiles(shared);
        edited = ours.length > 0 && !sameCopies(files, shared);
        if (edited || row.conflict) {
          const paths = live.allFiles
            ? new Set([...base, ...ours].map((f) => f.path))
            : ["SKILL.md"];
          patch = Array.from(paths)
            .flatMap((path) => {
              const before = base.find((f) => f.path === path)?.content;
              const after = ours.find((f) => f.path === path)?.content;
              return before === after
                ? []
                : [createPatch(path, before ?? "", after ?? "")];
            })
            .join("\n");
        }
      }
      return {
        name: m.name,
        latest: m.latest,
        base: row?.base ?? null,
        status: row?.resetting
          ? row.pending !== null
            ? "open"
            : "behind"
          : repo.prNumber && (!row || (row.pending ?? row.base) < m.latest)
            ? "behind"
            : row?.conflict
              ? "conflict"
              : row?.pending
                ? "open"
                : edited
                  ? "edited"
                  : !row || row.base < m.latest
                    ? "behind"
                    : "current",
        patch,
      };
    }),
  );
  const pr = repo.prNumber ? { number: repo.prNumber, url: repo.prUrl! } : null;
  const status = pr
    ? skills.some((s) => s.status === "behind")
      ? "behind"
      : rows.some((r) => r.conflict)
        ? "conflict"
        : "open"
    : skills.some((s) => s.base === null || s.base < s.latest)
      ? "behind"
      : "current";
  return {
    detail: {
      id: repo.id,
      fullName: repo.fullName,
      folder: repo.folder,
      status,
      pr,
      skills,
    },
    edits: rows.filter((r) => r.edited && !r.resetting).length,
    count: rows.length,
  };
}
export async function listRepos(db: Db, id: string) {
  const repos = await db
    .select()
    .from(stackRepo)
    .where(eq(stackRepo.stackId, id))
    .orderBy(stackRepo.fullName);
  return Promise.all(
    repos.map(async (repo) => {
      const { detail, edits, count } = await describe(db, repo);
      return { ...detail, skills: count, edits };
    }),
  );
}
export async function repoDetail(
  db: Db,
  client: Client,
  repo: Repo,
  allFiles = false,
) {
  const scan = await readTree(client, repo.fullName, repo.installationId);
  return (await describe(db, repo, { client, scan, allFiles })).detail;
}
export async function promote(
  db: Db,
  client: Client,
  a: Access,
  repo: Repo,
  name: string,
) {
  const scan = await readTree(client, repo.fullName, repo.installationId),
    files = await copy(client, repo, scan, name);
  await db.transaction(async (tx) => {
    await lockWorkspace(tx, a.workspaceId);
    const m = (await members(tx, repo.stackId)).find((m) => m.name === name);
    if (!m) throw new SkillError(404, "Skill not found.");
    requireEdit((await skillPermission(tx, a, name)).level);
    await requireLocal(tx, m.skillId);
    const [row] = await tx
      .select()
      .from(stackRepoSkill)
      .where(
        and(
          eq(stackRepoSkill.stackRepoId, repo.id),
          eq(stackRepoSkill.skillId, m.skillId),
        ),
      );
    let target: RepoFile[] = files;
    let edited = false;
    if (row && row.base < m.latest) {
      const base = await versionCopy(tx, m.skillId, row.base);
      const latest = await versionCopy(tx, m.skillId, m.latest);
      const merged = mergeCopies(base, files, latest, repo.fullName, name);
      if (merged.conflict)
        throw new SkillError(
          409,
          "This repo is behind and its edit overlaps a newer change. Resolve it in the pull request first.",
        );
      target = merged.files;
      edited = !sameCopies(files, base);
    }
    const attachments = target.filter((f) => "hash" in f);
    for (const f of attachments)
      if (f.bytes) await blobStore(tx).put(f.hash, f.bytes);
    const saved = await saveSkill(tx, a, name, {
      kind: "files",
      base: m.latest,
      files: target.filter((f) => "content" in f),
      attachments,
      message: "From " + repo.fullName,
    });
    const needsUpdate = !sameCopies(files, target);
    const fields = {
      base: needsUpdate && row ? row.base : saved.version,
      edited: needsUpdate && edited,
      conflict: false,
      pending: null,
      resetting: needsUpdate,
    };
    await tx
      .insert(stackRepoSkill)
      .values({ ...fields, stackRepoId: repo.id, skillId: m.skillId })
      .onConflictDoUpdate({
        target: [stackRepoSkill.stackRepoId, stackRepoSkill.skillId],
        set: fields,
      });
  });
}
export async function deliveryAccess(db: Db, uid: string, name: string) {
  return db.transaction(async (tx) => {
    const member = await memberContext(tx, uid, true);
    const permission = await skillPermission(tx, member, name, stack);
    return { ...member, stackId: permission.id, stackName: name };
  });
}
export async function targetRepo(
  db: Db,
  stackId: string,
  id: string,
  byName = false,
) {
  const [repo] = await db
    .select()
    .from(stackRepo)
    .where(
      and(
        eq(stackRepo.stackId, stackId),
        eq(byName ? stackRepo.fullName : stackRepo.id, id),
      ),
    );
  if (!repo) throw new SkillError(404, "Repo not found.");
  return repo;
}
async function reachable(client: Client, installationId: string) {
  return client.repos(await client.token(installationId));
}
type DeliveryAccess = Awaited<ReturnType<typeof deliveryAccess>>;
export async function availableRepos(
  db: Db,
  client: Client,
  a: DeliveryAccess,
  skipUnavailable = false,
) {
  const installations = await db
    .select()
    .from(githubInstallation)
    .where(eq(githubInstallation.workspaceId, a.workspaceId));
  const added = await db
    .select()
    .from(stackRepo)
    .where(eq(stackRepo.stackId, a.stackId));
  const results = await Promise.all(
    installations.map(async (i) =>
      (
        await reachable(client, i.id).catch((error) => {
          if (skipUnavailable) return [];
          throw error;
        })
      ).map((r) => ({
        installationId: i.id,
        repoId: String(r.id),
        fullName: r.full_name,
        added: added.some((x) => x.repoId === String(r.id)),
      })),
    ),
  );
  return results.flat();
}
export const addInput = z.object({
  repos: z
    .array(z.object({ installationId: z.string(), repoId: z.string() }))
    .min(1),
  folder: z
    .string()
    .regex(/^(?!.*(?:^|\/)\.{1,2}(?:\/|$))[.\w-]+(?:\/[.\w-]+)*$/)
    .default(".claude/skills"),
});

export async function addRepos(
  db: Db,
  client: Client,
  a: DeliveryAccess,
  input: z.output<typeof addInput>,
) {
  const failures = new Map<string, string>();
  const missing = [];
  for (const r of input.repos) {
    let id: string | undefined;
    let fullName = r.repoId;
    try {
      const [installation] = await db
        .select()
        .from(githubInstallation)
        .where(
          and(
            eq(githubInstallation.workspaceId, a.workspaceId),
            eq(githubInstallation.id, r.installationId),
          ),
        );
      if (!installation) throw new SkillError(404, "Installation not found.");
      const found = (await reachable(client, installation.id)).find(
        (repo) => String(repo.id) === r.repoId,
      );
      if (!found) throw new SkillError(404, "Repo unavailable.");
      fullName = found.full_name;
      id = await db.transaction(async (tx) => {
        await lockWorkspace(tx, a.workspaceId);
        await tx
          .insert(stackRepo)
          .values({
            ...r,
            stackId: a.stackId,
            folder: input.folder,
            fullName,
            defaultBranch: found.default_branch,
          })
          .onConflictDoNothing();
        const [repo] = await tx
          .select()
          .from(stackRepo)
          .where(
            and(
              eq(stackRepo.stackId, a.stackId),
              eq(stackRepo.repoId, r.repoId),
            ),
          );
        return repo.id;
      });
      await deliver(db, client, id);
    } catch (error) {
      const problem =
        error instanceof SkillError
          ? error.message
          : "Could not update this repo.";
      if (id) failures.set(id, problem);
      else
        missing.push({
          id: r.repoId,
          fullName,
          folder: input.folder,
          skills: 0,
          edits: 0,
          status: "failed",
          pr: null,
          problem,
        });
    }
  }
  const repos = (await listRepos(db, a.stackId)).map((r) =>
    failures.has(r.id)
      ? { ...r, status: "failed", problem: failures.get(r.id) }
      : r,
  );
  return {
    repos: [...repos, ...missing].sort((a, b) =>
      a.fullName.localeCompare(b.fullName),
    ),
  };
}

export async function updateRepos(db: Db, client: Client, a: DeliveryAccess) {
  const failed = new Set<string>();
  for (const r of await db
    .select()
    .from(stackRepo)
    .where(eq(stackRepo.stackId, a.stackId))) {
    try {
      await deliver(db, client, r.id);
    } catch {
      failed.add(r.id);
    }
  }
  return {
    repos: (await listRepos(db, a.stackId)).map((r) =>
      failed.has(r.id)
        ? { ...r, status: "failed", problem: "Could not update this repo." }
        : r,
    ),
  };
}

export async function resolveEdit(
  db: Db,
  client: Client,
  a: DeliveryAccess,
  repo: Repo,
  name: string,
  action: string,
) {
  if (!(await stackMembers(db, a.stackId)).some((m) => m.name === name))
    throw new SkillError(404, "Skill not found.");
  if (action === "promote") {
    await promote(db, client, a, repo, name);
    if (repo.prNumber) await deliver(db, client, repo.id);
  } else await deliver(db, client, repo.id, { replace: name });
  return repoDetail(db, client, await targetRepo(db, a.stackId, repo.id));
}
export async function removeRepo(
  db: Db,
  client: Client,
  a: DeliveryAccess,
  id: string,
) {
  await queueRepo(id, async () => {
    const condition = and(
      eq(stackRepo.stackId, a.stackId),
      eq(stackRepo.id, id),
    );
    const [repo] = await db.select().from(stackRepo).where(condition);
    if (repo?.prNumber)
      await closeDelivery(client, repo, repo.prNumber, a.stackName).catch(
        () => {},
      );
    await db.transaction(async (tx) => {
      await lockWorkspace(tx, a.workspaceId);
      await tx.delete(stackRepo).where(condition);
    });
  });
}
async function closeDelivery(
  client: Client,
  repo: Repo,
  prNumber: number,
  stackName: string,
) {
  const token = await client.token(repo.installationId);
  const pull = await client.pull(repo.fullName, token, prNumber);
  if (pull.state === "open" && !pull.merged) {
    await client.closePull(repo.fullName, token, prNumber);
    const branch = "nimbase/" + stackName;
    if (branch !== (await client.repo(repo.fullName, token)).default_branch)
      await client.deleteBranch(repo.fullName, token, branch);
  }
}
