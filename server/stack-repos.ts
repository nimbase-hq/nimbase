import {
  credentialFile,
  marketplaceFile,
  storedPluginFiles,
  pluginBytes,
} from "./plugin-files.js";
import { released } from "./release.js";
import { refreshMarketplace } from "./marketplace.js";
import { planItem } from "../shared/sync/plan.js";
import { memberContext } from "./people.js";
import { z } from "zod";
import { and, eq, desc, inArray, isNull } from "drizzle-orm";
import {
  fileKey,
  sameCopy,
  mergeCopy,
  withoutEnding,
} from "../shared/sync/merge.js";
import { createPatch } from "diff";
import {
  githubRepo,
  marketplace,
  githubInstallation,
  stackRepo,
  stackRepoSkill,
  skill,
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
type Files = { path: string; executable?: boolean; content: string }[];
type RepoFile = Files[number] | (Attachment & { bytes?: Buffer });
export async function versionCopy(
  db: Db,
  id: string,
  version: number,
  published = true,
): Promise<RepoFile[]> {
  const row = await historyVersion(db, id, version, false, published);
  return [...row.files, ...row.attachments];
}
type Repo = typeof stackRepo.$inferSelect;
async function members(db: Db, id: string, allKinds = false) {
  return Promise.all(
    (await stackMembers(db, id, true))
      .filter((m) => allKinds || m.kind === "skill")
      .map(async (m) => {
        const [v] = await db
          .select({
            latest: skillVersion.number,
            latestSemver: skillVersion.version,
          })
          .from(skillVersion)
          .where(and(eq(skillVersion.skillId, m.skillId), released))
          .orderBy(desc(skillVersion.number))
          .limit(1);
        if (!v) throw new SkillError(409, m.name + " has no released version.");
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
export function skillPrefix(
  repo: Repo,
  member: { name: string; folder?: string | null },
) {
  const folder = repo.marketplaceId
    ? (member.folder ?? "skills/" + member.name)
    : member.name;
  return [repo.folder, folder].filter(Boolean).join("/") + "/";
}
function reservedRootFile(
  repo: Repo,
  member: { folder?: string | null },
  path: string,
) {
  return (
    repo.marketplaceId &&
    member.folder === "" &&
    (marketplaceFile(path) ||
      path === "plugin.json" ||
      path === ".claude-plugin/plugin.json")
  );
}
async function copy(
  db: Db,
  client: Client,
  repo: Repo,
  scan: Scan,
  member: { name: string; folder?: string | null },
  skipped?: string[],
  inputs?: Pick<
    Awaited<ReturnType<typeof publicationMembers>>,
    "allMembers" | "pluginFiles"
  >,
) {
  const prefix = skillPrefix(repo, member);
  const excluded = new Set<string>();
  if (repo.marketplaceId && member.folder === "") {
    for (const f of inputs?.pluginFiles ??
      (await storedPluginFiles(db, repo.stackId)))
      excluded.add(prefix + f.path);
  }
  const nested =
    repo.marketplaceId && member.folder === ""
      ? (inputs?.allMembers ?? (await stackMembers(db, repo.stackId)))
          .filter((m) => m.folder !== "")
          .map((m) => skillPrefix(repo, m))
      : [];
  const entries = scan.tree.tree.filter(
    (e) =>
      e.type === "blob" &&
      e.path.startsWith(prefix) &&
      !reservedRootFile(repo, member, e.path.slice(prefix.length)) &&
      !excluded.has(e.path) &&
      !nested.some((p) => e.path.startsWith(p)),
  );
  if (!repo.marketplaceId && entries.length > storageLimits.files)
    throw new SkillError(400, limitMessage("files", storageLimits));
  const files: RepoFile[] = [];
  let total = 0;
  for (const e of entries) {
    if (
      repo.marketplaceId &&
      (e.mode === "120000" ||
        (e.size ?? 0) > storageLimits.attachment ||
        files.length >= storageLimits.files)
    ) {
      skipped?.push("Skipped: " + e.path);
      continue;
    }
    if (e.mode === "120000") throw new Error("The skill contains a link.");
    if ((e.size ?? 0) > storageLimits.attachment)
      throw new SkillError(413, limitMessage("attachment", storageLimits));
    const bytes = await client.blob(repo.fullName, e.sha, scan.token);
    if (
      repo.marketplaceId &&
      (bytes.length > storageLimits.attachment ||
        total + bytes.length > storageLimits.total)
    ) {
      skipped?.push("Skipped: " + e.path);
      continue;
    }
    total += bytes.length;
    if (total > storageLimits.total)
      throw new SkillError(413, limitMessage("total", storageLimits));
    if (bytes.length > storageLimits.attachment)
      throw new SkillError(413, limitMessage("attachment", storageLimits));
    const path = e.path.slice(prefix.length);
    const content = fileText(bytes);
    files.push(
      content === undefined
        ? rawAttachment(path, bytes, e.mode === "100755")
        : { path, content, executable: e.mode === "100755" },
    );
  }
  return files;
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
  if (!record || record.repo.marketplaceId) return;
  const { repo, name, workspaceId } = record,
    full = repo.fullName;
  const scan = await readTree(client, full, repo.installationId);
  if (!repo.checkedAt) repo.folder = detectedFolder(scan, repo.folder);
  const branch = "nimbase/" + name;
  const state = await pullState(client, repo, scan, branch);
  const { changes, rows, links, updated, kept, conflicts, leftOut } =
    await planStack(db, client, repo, scan, name, state, replace);
  const body = [
    ...(updated.length ? ["Updated: " + updated.join(", ")] : []),
    "Repo edits kept: " + (kept.join(", ") || "none"),
    "Overlapping edits to review: " + (conflicts.join(", ") || "none"),
    ...(leftOut ? [leftOut + " left out"] : []),
    ...(links.length ? ["Links added: " + links.join(", ")] : []),
  ].join("\n");
  const { pr, url } = await publishPull(
    client,
    full,
    scan,
    branch,
    repo.prNumber,
    repo.prUrl,
    changes,
    "Update " + name + " skills",
    body,
  );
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
export async function pullState(
  client: Client,
  repo: Pick<Repo, "fullName" | "prNumber" | "prUrl">,
  scan: Pick<Scan, "branch" | "token">,
  branch: string,
) {
  if (!repo.prNumber) return "none";
  const pull = await client.pull(repo.fullName, scan.token, repo.prNumber);
  if (!pull.merged && pull.state === "open") return "open";
  if (pull.merged && branch !== scan.branch && !("branchHead" in repo))
    await client.deleteBranch(repo.fullName, scan.token, branch);
  repo.prNumber = null;
  repo.prUrl = null;
  return pull.merged ? "merged" : "closed";
}
type Tracking = typeof stackRepoSkill.$inferSelect;
export async function publicationMembers(
  db: Db,
  repo: Repo,
  state: Awaited<ReturnType<typeof pullState>>,
) {
  const previous: Tracking[] = await db
    .select()
    .from(stackRepoSkill)
    .where(eq(stackRepoSkill.stackRepoId, repo.id));
  if (state === "closed" || state === "merged")
    for (const row of previous) {
      if (state === "merged" && row.pending !== null) row.base = row.pending;
      row.pending = null;
      row.resetting = false;
      row.conflict = false;
    }
  const allMembers = await stackMembers(db, repo.stackId);
  const published = await members(db, repo.stackId, !!repo.marketplaceId);
  const versions = await Promise.all(
    published.map(async (m) => {
      const row = previous.find((r) => r.skillId === m.skillId);
      const latest = await versionCopy(db, m.skillId, m.latest);
      const base =
        row && row.base !== m.latest
          ? await versionCopy(db, m.skillId, row.base)
          : latest;
      return { member: m, latest, base };
    }),
  );
  const pluginFiles = repo.marketplaceId
    ? await storedPluginFiles(db, repo.stackId)
    : [];
  return { previous, allMembers, versions, pluginFiles };
}
export async function treeChanges(
  db: Db,
  client: Client,
  full: string,
  scan: Scan,
  prefix: string,
  ours: RepoFile[],
  target: RepoFile[],
  sanitizeLinks = false,
) {
  const changes: TreeChange[] = [];
  for (const path of new Set([...ours, ...target].map((f) => f.path))) {
    const next = target.find((f) => f.path === path);
    const previousMode =
      scan.tree.tree.find((e) => e.path === prefix + path)?.mode ?? "100644";
    let mode = previousMode;
    if (sanitizeLinks || previousMode !== "120000") {
      if (next?.executable !== undefined)
        mode = next.executable ? "100755" : "100644";
      else if (previousMode === "120000") mode = "100644";
    }
    if (next && "hash" in next) {
      if (previousMode === "120000")
        mode = next.executable ? "100755" : "100644";
      if (
        mode !== previousMode ||
        fileKey(next) !== fileKey(ours.find((f) => f.path === path))
      )
        changes.push({
          path: prefix + path,
          mode,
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
      mode === previousMode &&
      withoutEnding(content) === withoutEnding(existing)
    )
      continue;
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
  return changes;
}
export async function planStack(
  db: Db,
  client: Client,
  repo: Repo,
  scan: Scan,
  name: string,
  state: Awaited<ReturnType<typeof pullState>>,
  replace?: string,
  snapshot?: Awaited<ReturnType<typeof publicationMembers>>,
) {
  const inputs = snapshot ?? (await publicationMembers(db, repo, state));
  const { previous, allMembers } = inputs;
  const skipped: string[] = [];
  const full = repo.fullName,
    id = repo.id;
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
  for (const m of allMembers.filter((m) => m.state === "archived")) {
    const tracked = previous.find((r) => r.skillId === m.skillId);
    if (!tracked) continue;
    const prefix = skillPrefix(repo, m);
    const link = ".claude/skills/" + m.name;
    const entries = scan.tree.tree.filter(
      (e) =>
        e.type === "blob" &&
        (e.path.startsWith(prefix) ||
          (linked && e.mode === "120000" && e.path === link)),
    );
    if (
      repo.marketplaceId
        ? entries.some((e) => e.path === prefix + "SKILL.md")
        : entries.length
    )
      rows.push({
        ...tracked,
        pending: null,
        edited: false,
        resetting: false,
        conflict: false,
      });
    if (repo.marketplaceId) continue;
    for (const entry of entries)
      changes.push({
        path: entry.path,
        mode: entry.mode ?? "100644",
        type: "blob",
        sha: null,
      });
  }
  const keep = new Set<string>();
  for (const {
    member: m,
    latest: latestFiles,
    base: baseFiles,
  } of inputs.versions) {
    if (m.kind !== "skill") continue;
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
    const ours = await copy(db, client, repo, scan, m, skipped, inputs);
    const permitted = (file: RepoFile) => {
      if (!repo.marketplaceId) return true;
      if (reservedRootFile(repo, m, file.path) || credentialFile(file.path))
        return false;
      if (
        ("size" in file ? file.size : Buffer.byteLength(file.content)) <=
        100 * 1024 * 1024
      )
        return true;
      skipped.push("File too large: " + skillPrefix(repo, m) + file.path);
      return false;
    };
    const publishable = (files: RepoFile[]): RepoFile[] =>
      repo.marketplaceId
        ? files.filter(permitted).flatMap((file): RepoFile[] => {
            if (!("content" in file)) return [file];
            const bytes = pluginBytes(file.path, Buffer.from(file.content), []);
            return bytes ? [{ ...file, content: bytes.toString() }] : [];
          })
        : files;
    const inherited = (files: RepoFile[]) =>
      publishable(files).map((f) => ({
        ...f,
        executable:
          f.executable ?? ours.find((o) => o.path === f.path)?.executable,
      }));
    const latest = inherited(latestFiles);
    const base = row.base === m.latest ? latest : inherited(baseFiles);
    row.resetting ||= replace === m.name;
    row.edited = ours.length > 0 && !sameCopy(ours, base);
    row.pending = null;
    row.conflict = false;
    const plan = planItem(
      base,
      latest,
      row.resetting || !ours.length ? undefined : ours,
      "write",
      { remote: full, nimbase: name },
    );
    const target = publishable(plan.files);
    for (const file of target) keep.add(skillPrefix(repo, m) + file.path);
    row.conflict = plan.kind === "conflict";
    if (row.edited && !row.resetting) kept.push(m.name);
    if (row.conflict) conflicts.push(m.name);
    if (!sameCopy(target, ours)) {
      row.pending = m.latest;
      updated.push(m.name);
      const prefix = skillPrefix(repo, m);
      changes.push(
        ...(await treeChanges(
          db,
          client,
          full,
          scan,
          prefix,
          ours,
          target,
          !!repo.marketplaceId,
        )),
      );
    } else if (!row.conflict) {
      row.resetting = false;
      row.base = m.latest;
      row.edited = !sameCopy(ours, latest);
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
  return {
    changes,
    rows,
    links,
    updated,
    kept,
    conflicts,
    skipped,
    keep,
    leftOut: allMembers.some((m) => m.kind !== "skill")
      ? allMembers.filter((m) => m.kind !== "skill" || m.state === "archived")
          .length
      : 0,
    removed: previous
      .filter((p) => !rows.some((r) => r.skillId === p.skillId))
      .flatMap((p) =>
        allMembers.filter((m) => m.skillId === p.skillId).map((m) => m.name),
      ),
  };
}
export async function publishPull(
  client: Client,
  full: string,
  scan: Scan,
  branch: string,
  pr: number | null,
  url: string | null,
  changes: TreeChange[],
  title: string,
  body: string,
  previousHead?: string | null,
) {
  let branchHead: string | null = null;
  if ((changes.length || pr) && branch === scan.branch)
    throw new SkillError(409, "The delivery branch is the default branch.");
  if (!changes.length && pr) {
    await client.closePull(full, scan.token, pr);
    if (previousHead === undefined)
      await client.deleteBranch(full, scan.token, branch);
    else await client.deleteBranchAt(full, scan.token, branch, previousHead);
    pr = null;
    url = null;
  } else if (changes.length) {
    const tree = await client.createTree(
      full,
      scan.token,
      scan.tree.sha,
      changes,
    );
    if (pr && previousHead) {
      const current = await client.commit(full, branch, "", scan.token);
      if (
        current.commit.tree.sha === tree.sha &&
        current.parents?.[0]?.sha === scan.head.sha
      ) {
        await client.updatePull(full, scan.token, pr, title, body);
        return { pr, url, branchHead: current.sha };
      }
    }
    const head = (
      await client.createCommit(
        full,
        scan.token,
        title,
        tree.sha,
        scan.head.sha,
      )
    ).sha;
    branchHead = head;
    await client.pointBranch(full, scan.token, branch, head, !!pr);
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
  return { pr, url, branchHead };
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
    .select({
      row: stackRepoSkill,
      state: skill.state,
      semver: skillVersion.version,
    })
    .from(stackRepoSkill)
    .innerJoin(skill, eq(skill.id, stackRepoSkill.skillId))
    .leftJoin(
      skillVersion,
      and(
        eq(skillVersion.skillId, stackRepoSkill.skillId),
        eq(skillVersion.number, stackRepoSkill.base),
      ),
    )
    .where(eq(stackRepoSkill.stackRepoId, repo.id));
  const skills = await Promise.all(
    (await members(db, repo.stackId)).map(async (m) => {
      const stored = rows.find((r) => r.row.skillId === m.skillId);
      const row = stored?.row;
      let edited = row?.edited,
        patch: string | undefined;
      if (live && row && !row.resetting) {
        const files = await copy(db, live.client, repo, live.scan, m);
        const ours = displayFiles(files);
        const shared = (await versionCopy(db, m.skillId, row.base)).filter(
          (f) => !reservedRootFile(repo, m, f.path),
        );
        const base = displayFiles(shared);
        edited = ours.length > 0 && !sameCopy(files, shared);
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
        latestSemver: m.latestSemver,
        baseSemver: stored?.semver ?? null,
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
      : rows.some(({ row }) => row.conflict)
        ? "conflict"
        : "open"
    : rows.some(({ state }) => state === "archived") ||
        skills.some((s) => s.base === null || s.base < s.latest)
      ? "behind"
      : "current";
  const leftOut = (await stackMembers(db, repo.stackId)).filter(
    (m) => m.state === "archived" || m.kind !== "skill",
  ).length;
  return {
    detail: {
      ...(leftOut && !repo.marketplaceId ? { leftOut } : {}),
      id: repo.id,
      fullName: repo.fullName,
      folder: repo.folder,
      status,
      pr,
      skills,
    },
    edits: rows.filter(({ row }) => row.edited && !row.resetting).length,
    count: rows.length,
  };
}
export async function listRepos(db: Db, id: string) {
  const repos = await db
    .select()
    .from(stackRepo)
    .where(and(eq(stackRepo.stackId, id), isNull(stackRepo.marketplaceId)))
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
    member = (await members(db, repo.stackId)).find((m) => m.name === name);
  if (!member) throw new SkillError(404, "Skill not found.");
  const files = (await copy(db, client, repo, scan, member)).filter(
    (f) => !repo.marketplaceId || !credentialFile(f.path),
  );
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
      const visible = (f: RepoFile) => !reservedRootFile(repo, m, f.path);
      const base = (await versionCopy(tx, m.skillId, row.base)).filter(visible);
      const latest = (await versionCopy(tx, m.skillId, m.latest)).filter(
        visible,
      );
      const merged = mergeCopy(base, latest, files, {
        remote: repo.fullName,
        nimbase: name,
      });
      if (merged.conflict)
        throw new SkillError(
          409,
          "This repo is behind and its edit overlaps a newer change. Resolve it in the pull request first.",
        );
      target = merged.files;
      edited = !sameCopy(files, base);
    }
    if (repo.marketplaceId) {
      const protectedFiles = (
        await versionCopy(tx, m.skillId, m.latest)
      ).filter(
        (f) =>
          reservedRootFile(repo, m, f.path) ||
          credentialFile(f.path) ||
          ("size" in f && f.size > 100 * 1024 * 1024),
      );
      const paths = new Set(protectedFiles.map((f) => f.path));
      target = [...target.filter((f) => !paths.has(f.path)), ...protectedFiles];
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
    if (saved.scan?.status === "pending" || saved.scan?.status === "rejected")
      return;
    const needsUpdate = !sameCopy(files, target);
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
  market = false,
) {
  const [repo] = await db
    .select()
    .from(stackRepo)
    .where(
      and(
        eq(stackRepo.stackId, stackId),
        byName && !market ? isNull(stackRepo.marketplaceId) : undefined,
        byName && market
          ? inArray(
              stackRepo.marketplaceId,
              db
                .select({ id: marketplace.workspaceId })
                .from(marketplace)
                .where(
                  and(
                    eq(marketplace.fullName, id),
                    eq(marketplace.enabled, true),
                  ),
                ),
            )
          : eq(byName ? stackRepo.fullName : stackRepo.id, id),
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
  a: { workspaceId: string; stackId: string },
  skipUnavailable = false,
) {
  const installations = await db
    .select()
    .from(githubInstallation)
    .where(eq(githubInstallation.workspaceId, a.workspaceId));
  const added = await db
    .select()
    .from(stackRepo)
    .where(
      and(eq(stackRepo.stackId, a.stackId), isNull(stackRepo.marketplaceId)),
    );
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
        ...(!a.stackId && { public: !r.private }),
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
        if (
          a.stackName === "skill-edits" &&
          (
            await tx
              .select({ id: githubRepo.id })
              .from(githubRepo)
              .where(
                and(
                  eq(githubRepo.repoId, r.repoId),
                  eq(githubRepo.writeBack, true),
                ),
              )
          ).length
        )
          throw new SkillError(
            409,
            "This branch is used by connected skill edits.",
          );
        if (
          a.stackName === "marketplace" &&
          (
            await tx
              .select()
              .from(marketplace)
              .where(
                and(
                  eq(marketplace.repoId, r.repoId),
                  eq(marketplace.enabled, true),
                ),
              )
          ).length
        )
          throw new SkillError(
            409,
            "This branch is used by the workspace marketplace.",
          );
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
              isNull(stackRepo.marketplaceId),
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
    .where(
      and(eq(stackRepo.stackId, a.stackId), isNull(stackRepo.marketplaceId)),
    )) {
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
  if (repo.marketplaceId) {
    if (action === "promote") await promote(db, client, a, repo, name);
    await refreshMarketplace(
      db,
      client,
      a.workspaceId,
      true,
      action === "promote" ? undefined : { id: repo.id, skill: name },
    );
  } else if (action === "promote") {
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
    if (repo?.marketplaceId)
      throw new SkillError(
        409,
        "Manage this repo through workspace marketplace settings.",
      );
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
