import { scanVersion } from "./security.js";
import { nextVersion } from "../shared/skills.js";
import {
  preparePluginFiles,
  runningChanges,
  isManifest,
  runningCode,
  storedRunningCode,
  memberFiles,
  changeGroups,
  replacePluginFiles,
  marketplaceFile,
  selectPluginFiles,
  type SelectionScan,
  pluginBytes,
} from "./plugin-files.js";
import {
  rawAttachment,
  digest,
  storeAttachments,
  storageLimits,
} from "./blob-store.js";
import { fileText, limitMessage, megabyte } from "../shared/file-limits.js";
import { folderOrder, hostPath } from "../shared/repo-shape.js";
import { versionCopy, pullState } from "./stack-repos.js";
import { planItem } from "../shared/sync/plan.js";
import { sameCopy, type Copy } from "../shared/sync/merge.js";
import { and, eq, sql, desc, notInArray, isNull } from "drizzle-orm";

import { groupSkills, skillDocument, repoShape } from "./repo-shape.js";
import { connectionChoice, connectionPreview } from "../shared/skills.js";
import type { z } from "zod";
import {
  githubRepo,
  skill,
  skillVersion,
  skillVersionFile,
  stackPluginFile,
  stack,
  stackSkill,
  stackRepo,
} from "./db/schema.js";
import { github } from "./github.js";
import {
  type Db,
  saveSkill,
  versionFiles,
  versionAttachments,
  importedMetadata,
  SkillError,
  access,
  lockWorkspace,
} from "./skills.js";

type Client = ReturnType<typeof github>;
const latestVersionId = sql`(select ${skillVersion.id} from ${skillVersion} where ${skillVersion.skillId} = ${skill.id} order by ${skillVersion.number} desc limit 1)`;
const unknownSkillModes = sql<boolean>`exists (select 1 from ${skillVersionFile} where ${skillVersionFile.versionId} = ${latestVersionId} and not ${skillVersionFile.modeKnown})`;
export async function readTree(
  client: Client,
  full: string,
  installationId: string,
  providedToken?: string,
) {
  const token = providedToken ?? (await client.token(installationId));

  const { default_branch: branch } = await client.repo(full, token);
  const head = await client.commit(full, branch, "", token);
  const tree = await client.tree(full, head.commit.tree.sha, token);
  if (tree.truncated)
    throw new Error("GitHub returned a truncated repository tree.");
  return { token, branch, head, tree };
}
async function detect(
  client: Client,
  full: string,
  scan: Awaited<ReturnType<typeof readTree>>,
  selectedFolders?: Set<string>,
  manifestShapes = new Map<string, string>(),
) {
  const entries = scan.tree.tree.filter((e) => e.type === "blob");
  const cache = new Map<string, Promise<Buffer>>();
  async function read(entry: (typeof entries)[number]) {
    const plugin = hostPath(entry.path).split("/").at(-1) === "plugin.json";
    const shape = plugin && manifestShapes.get(entry.sha);
    if (shape) return Buffer.from(shape);
    const data =
      cache.get(entry.sha) ?? client.blob(full, entry.sha, scan.token);
    cache.set(entry.sha, data);
    const bytes = await data;
    if (plugin) {
      try {
        const value = JSON.parse(bytes.toString());
        manifestShapes.set(
          entry.sha,
          JSON.stringify(value, [
            "name",
            "description",
            "version",
            "skills",
            "$schema",
            "hooks",
            "mcpServers",
            "lspServers",
          ]),
        );
      } catch {
        manifestShapes.set(entry.sha, "null");
      }
    }
    return bytes;
  }
  const shape = await repoShape(
    entries,
    "",
    (p) => p,
    read,
    selectedFolders,
    full,
  );
  const kind = shape.kind;
  const groups = await Promise.all(
    (
      shape.plugins?.filter(
        (p) => p.skillCount || p.runsCode || selectedFolders?.has(p.folder),
      ) ?? [
        {
          folder: "",
          runsCode: shape.runsCode ?? false,
          name: shape.plugin?.name ?? full.split("/")[1],
          description: shape.plugin?.description ?? "",
        },
      ]
    ).map(async (p) => {
      const part =
        "rootPlugin" in p && p.rootPlugin
          ? p.rootPlugin()
          : p.folder
            ? await repoShape(
                entries,
                p.folder,
                (q) => q,
                read,
                undefined,
                full,
              )
            : shape;
      return {
        ...p,
        version: part.plugin?.version,
        folders: part.entries
          .filter((e) => skillDocument(e.path))
          .map((e) => e.path.split("/").slice(0, -1).join("/"))
          .sort(),
      };
    }),
  );
  return connectionPreview.parse({ kind, groups, sha: scan.head.sha });
}
export async function previewRepo(
  client: Client,
  full: string,
  installationId: string,
) {
  return detect(client, full, await readTree(client, full, installationId));
}
export async function closeRepoEdits(
  client: Client,
  repo: typeof githubRepo.$inferSelect,
) {
  if (!repo.prUrl && !repo.branchHead) return;
  const token = await client.token(repo.installationId);
  if (repo.prNumber && repo.prUrl)
    await client.closePull(repo.fullName, token, repo.prNumber);
  if (repo.branchHead && repo.defaultBranch !== "nimbase/skill-edits")
    await client.deleteBranchAt(
      repo.fullName,
      token,
      "nimbase/skill-edits",
      repo.branchHead,
    );
}
export async function disconnectRepo(tx: Db, id: string) {
  await tx
    .update(skill)
    .set({
      repoId: null,
      folder: null,
      treeSha: null,
      repoBase: null,
      repoPending: null,
      repoConflict: false,
    })
    .where(and(eq(skill.repoId, id), eq(skill.kind, "skill")));
  await tx
    .update(stack)
    .set({
      repoId: null,
      folder: null,
      originUrl: null,
      heldSha: null,
      heldFolders: null,
      heldChanges: null,
      heldFingerprint: null,
      declinedFingerprint: null,
      originVersion: null,
      originSha: null,
      syncedAt: null,
      problems: null,
    })
    .where(eq(stack.repoId, id));
  await tx.delete(githubRepo).where(eq(githubRepo.id, id));
}
export async function readFolder(
  client: Client,
  full: string,
  token: string,
  folder: string,
  candidates: Awaited<ReturnType<typeof readTree>>["tree"]["tree"],
  strict: boolean,
  warn?: (message: string) => void,
) {
  const prefix = folder ? folder + "/" : "";
  if (candidates.length > storageLimits.files * 2)
    throw new SkillError(
      400,
      "Use at most " + storageLimits.files * 2 + " candidate files.",
    );
  const blobs = candidates.filter((e) => {
    if ((e.size ?? 0) <= storageLimits.attachment) return true;
    const warning =
      e.path + " exceeds " + storageLimits.attachment / megabyte + " MB.";
    if (strict) throw new SkillError(400, warning);
    warn?.(warning);
    return false;
  });
  const files: { path: string; executable?: boolean; content: string }[] = [];
  const attachments: ReturnType<typeof rawAttachment>[] = [];
  let total = 0;
  for (let i = 0; i < blobs.length; i += 4) {
    const batch = blobs.slice(i, i + 4);
    const chunks = await Promise.all(
      batch.map((e) => client.blob(full, e.sha, token)),
    );
    for (const [j, data] of chunks.entries()) {
      const path = batch[j].path;
      total += data.length;
      if (total > storageLimits.total)
        throw new SkillError(413, limitMessage("total", storageLimits));
      const content = fileText(data);
      const relative = path.slice(prefix.length);
      if (content === undefined)
        attachments.push(
          rawAttachment(relative, data, batch[j].mode === "100755"),
        );
      else
        files.push({
          path: relative,
          content,
          executable: batch[j].mode === "100755",
        });
    }
  }
  if (files.length + attachments.length > storageLimits.files)
    throw new SkillError(400, limitMessage("files", storageLimits));
  const { name, notes: repairs } = importedMetadata(
    files,
    folder.split("/").pop() ?? "",
    full.split("/")[1],
  );
  return { files, attachments, name, repairs };
}
export async function latestRepoVersion(db: Db, id: string) {
  const [row] = await db
    .select({ number: skillVersion.number })
    .from(skillVersion)
    .where(eq(skillVersion.skillId, id))
    .orderBy(desc(skillVersion.number))
    .limit(1);
  return row.number;
}
export async function planRepoSkill(
  db: Db,
  row: typeof skill.$inferSelect,
  latest: number,
  remote: Copy | undefined,
  full: string,
  remoteName?: string,
  incoming = false,
) {
  const local = await versionCopy(db, row.id, latest, !incoming);
  const base =
    row.repoBase === latest
      ? local
      : row.repoBase === null
        ? undefined
        : await versionCopy(db, row.id, row.repoBase, false);
  if (
    remoteName !== undefined &&
    remoteName !== row.name &&
    (!base || !sameCopy(local, base))
  )
    return { kind: "conflict", files: local } as const;
  return planItem(base, local, remote, "write", {
    remote: full,
    nimbase: "Nimbase",
  });
}
export async function syncRepo(
  db: Db,
  client: ReturnType<typeof github>,
  id: string,
  workspaceId: string,
  expectedSha?: string,
  enabling = false,
  approval?: { stackId: string; userId: string; fingerprint: string },
) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const [repo] = await db
      .select()
      .from(githubRepo)
      .where(
        and(eq(githubRepo.id, id), eq(githubRepo.workspaceId, workspaceId)),
      );
    if (!repo) throw new SkillError(404, "Repository not found.");
    if (enabling && repo.writeBack)
      return { imported: [], skipped: [], notes: [] };
    const imported: string[] = [],
      skipped: string[] = [],
      notes: { name: string; notes: string[] }[] = [],
      warnings: string[] = [],
      problems: { folder: string; reason: string }[] = [];
    let reviewChanged = false;
    try {
      const changes: {
        attachments: ReturnType<typeof rawAttachment>[];
        folder: string;
        files: { path: string; executable?: boolean; content: string }[];
        name: string;
        old: { id: string; name: string } | undefined;
        treeSha: string;
        commit: Awaited<ReturnType<typeof client.commit>>;
      }[] = [];
      const existing = await db
        .select({
          id: skill.id,
          name: skill.name,
          folder: skill.folder,
          treeSha: skill.treeSha,
          unknownModes: unknownSkillModes,
          conflict: skill.repoConflict,
          repoPending: skill.repoPending,
        })
        .from(skill)
        .where(and(eq(skill.repoId, id), eq(skill.kind, "skill")));
      const full = repo.fullName;
      const token = await client.token(repo.installationId);
      const originalPr = repo.prNumber;
      const state =
        repo.writeBack && repo.prUrl
          ? await pullState(
              client,
              repo,
              { token, branch: repo.defaultBranch },
              "nimbase/skill-edits",
            )
          : "none";
      const scan = await readTree(client, full, repo.installationId, token);
      const { branch, head, tree } = scan;
      if (expectedSha && expectedSha !== head.sha)
        throw new SkillError(409, "The repo changed. Open the dialog again.");
      const config: {
        kind: z.infer<typeof connectionPreview>["kind"];
        grants: z.infer<typeof connectionChoice>["grants"];
      } | null = repo.selection ? JSON.parse(repo.selection) : null;
      const linked =
        config || approval
          ? await db.select().from(stack).where(eq(stack.repoId, id))
          : [];
      if (
        !expectedSha &&
        !approval &&
        !enabling &&
        state === "none" &&
        repo.lastSha === head.sha &&
        linked.length &&
        linked.some((row) => row.heldSha === head.sha) &&
        linked.every((row) => row.acceptedSource || row.heldSha === head.sha) &&
        existing.every(
          (row) =>
            !row.unknownModes ||
            linked.some((s) => s.heldFolders?.includes(row.folder ?? "")),
        )
      )
        return { imported, skipped, notes };
      const selectedFolders = new Set(
        linked.flatMap((row) => (row.folder === null ? [] : [row.folder])),
      );
      const manifestShapes = new Map(
        linked.flatMap((row) =>
          Object.entries(row.acceptedSource?.manifestShapes ?? {}),
        ),
      );
      const shape = config
        ? await detect(client, full, scan, selectedFolders, manifestShapes)
        : null;
      const reviewed = linked.find((row) => row.id === approval?.stackId);
      if (approval && !reviewed)
        throw new SkillError(409, "The held update changed.");
      if (
        approval &&
        reviewed &&
        (!(shape?.kind === "Plugin" || shape?.kind === "Marketplace") ||
          !shape.groups.some((group) => group.folder === reviewed.folder))
      ) {
        await db.transaction(async (tx) => {
          await lockWorkspace(tx, workspaceId);
          if (
            !(await access(tx, { userId: approval.userId, workspaceId })).admin
          )
            throw new SkillError(403, "An admin needs to accept it.");
          const cleared = await tx
            .update(stack)
            .set({
              heldSha: null,
              heldFolders: null,
              heldChanges: null,
              heldFingerprint: null,
              declinedFingerprint: null,
            })
            .where(
              and(
                eq(stack.id, reviewed.id),
                eq(stack.repoId, id),
                eq(stack.heldFingerprint, approval.fingerprint),
              ),
            )
            .returning({ id: stack.id });
          if (!cleared.length)
            throw new SkillError(409, "The held update changed.");
        });
        return {
          imported,
          skipped,
          notes,
          message:
            "Hold cleared because this stack is no longer in the repository's plugin layout.",
        };
      }
      const mixedRoot =
        config?.kind === "Skill" &&
        shape?.kind === "Folder of skills" &&
        shape.groups.some((group) => group.folders.includes(""));
      const removedSkills =
        repo.writeBack &&
        (config?.kind === "Skill" || config?.kind === "Folder of skills") &&
        (shape?.kind === "Skill" || shape?.kind === "Folder of skills") &&
        shape.groups.every((group) =>
          group.folders.every((folder) =>
            existing.some((row) => row.folder === folder),
          ),
        );
      if (config && config.kind !== shape?.kind && !mixedRoot && !removedSkills)
        throw new SkillError(409, "The repository shape changed.");
      const groups = shape?.groups ?? [];
      const included = new Set(groups.flatMap((g) => g.folders));
      const grouped = groupSkills(tree.tree, config ? included : undefined);
      const folders = [...grouped.keys()].filter(
        (f) => !config || included.has(f),
      );
      const names = new Set<string>();
      const sourceMembers = new Map<
        string,
        Parameters<typeof memberFiles>[1]
      >();
      const modeBackfills = new Map<string, (tx: Db) => Promise<void>>();
      const copies = new Map<string, string>();
      for (const folder of folders.sort(folderOrder)) {
        if (
          !approval &&
          !expectedSha &&
          repo.lastSha === head.sha &&
          linked.some(
            (row) =>
              row.heldSha === head.sha && row.heldFolders?.includes(folder),
          )
        )
          continue;
        const treeSha = folder
          ? tree.tree.find((e) => e.path === folder && e.type === "tree")!.sha
          : tree.sha;
        const old = existing.find((s) => s.folder === folder);
        try {
          if (
            !(state === "merged" && old?.repoPending != null) &&
            !expectedSha &&
            old?.treeSha === treeSha &&
            !names.has(old.name)
          ) {
            if (old.unknownModes && !old.conflict) {
              const executable = new Set(
                grouped
                  .get(folder)!
                  .filter((e) => e.mode === "100755")
                  .map((e) => e.path.slice(folder ? folder.length + 1 : 0)),
              );
              const backfill = async (tx: Db) => {
                const [row] = await tx
                  .select()
                  .from(skill)
                  .where(
                    and(
                      eq(skill.id, old.id),
                      eq(skill.repoId, id),
                      eq(skill.treeSha, treeSha),
                    ),
                  )
                  .for("update");
                if (!row || row.repoConflict) return;
                const [version] = await tx
                  .select()
                  .from(skillVersion)
                  .where(eq(skillVersion.skillId, row.id))
                  .orderBy(desc(skillVersion.number))
                  .limit(1);
                const entries = await tx
                  .select()
                  .from(skillVersionFile)
                  .where(eq(skillVersionFile.versionId, version.id));
                if (!entries.some((f) => !f.modeKnown)) return;
                if (
                  entries.some((f) => !f.modeKnown && executable.has(f.path))
                ) {
                  const [saved] = await tx
                    .insert(skillVersion)
                    .values({
                      skillId: row.id,
                      number: version.number + 1,
                      version: nextVersion(version.version),
                      message: "Import executable file modes",
                      authorUserId: repo.connectedBy,
                      commitSha: head.sha,
                      commitAuthor: head.commit.author.name,
                      commitUrl:
                        "https://github.com/" + full + "/commit/" + head.sha,
                    })
                    .returning();
                  await tx.insert(skillVersionFile).values(
                    entries.map((f) => ({
                      ...f,
                      versionId: saved.id,
                      executable: f.modeKnown
                        ? f.executable
                        : executable.has(f.path),
                      modeKnown: true,
                    })),
                  );
                  await scanVersion(
                    tx,
                    { workspaceId: row.workspaceId, userId: repo.connectedBy },
                    row.name,
                    saved,
                    await versionFiles(tx, saved.id),
                    await versionAttachments(tx, saved.id),
                  );
                  if (row.repoBase === version.number)
                    await tx
                      .update(skill)
                      .set({ repoBase: saved.number })
                      .where(eq(skill.id, row.id));
                } else
                  await tx
                    .update(skillVersionFile)
                    .set({ modeKnown: true })
                    .where(eq(skillVersionFile.versionId, version.id));
              };
              if (config?.kind === "Plugin" || config?.kind === "Marketplace")
                modeBackfills.set(folder, backfill);
              else
                await db.transaction(async (tx) => {
                  await lockWorkspace(tx, workspaceId);
                  await backfill(tx);
                });
            }
            names.add(old.name);
            continue;
          }

          const { files, attachments, name, repairs } = await readFolder(
            client,
            full,
            token,
            folder,
            grouped.get(folder)!,
            !!config,
            (message) => {
              warnings.push(message);
              skipped.push(message);
            },
          );
          sourceMembers.set(folder, [...files, ...attachments]);
          if (names.has(name)) {
            copies.set(folder, name);
            const warning = (folder || ".") + ": Copy of " + name;
            warnings.push(warning);
            skipped.push(warning);
            continue;
          }
          if (repairs.length) {
            notes.push({ name, notes: repairs });
            warnings.push(...repairs.map((note) => name + ": " + note));
          }
          names.add(name);
          const commit = folder
            ? await client.commit(full, head.sha, folder, token)
            : head;
          changes.push({
            folder,
            files,
            attachments,
            name,
            old,
            treeSha,
            commit,
          });
        } catch (error) {
          if (!(error instanceof SkillError)) throw error;
          problems.push({ folder: folder || ".", reason: error.message });
          skipped.push((folder || ".") + ": " + error.message);
        }
      }
      let skippedPluginRead = false;
      const previous: { warnings?: string[]; failed?: boolean } = JSON.parse(
        repo.problems ?? "{}",
      );
      const carried = new Map<string, { path: string; bytes: Buffer }[]>();
      const sourceTrees = new Map<
        string,
        {
          treeHash: string;
          scans: SelectionScan[];
          memberTrees: Record<string, string>;
          manifestShapes: Record<string, string>;
        }
      >();
      function treeHash(entries: typeof tree.tree) {
        return digest(
          Buffer.from(
            JSON.stringify(
              entries
                .map((e) => [e.path, e.mode, e.sha])
                .sort(([a], [b]) => (a ?? "").localeCompare(b ?? "")),
            ),
          ),
        );
      }
      if (config?.kind === "Plugin" || config?.kind === "Marketplace")
        for (const row of linked) {
          const prefix =
            row.folder && !row.folder.startsWith("./") ? row.folder + "/" : "";
          const folders =
            groups.find((g) => g.folder === row.folder)?.folders ?? [];
          const blobs = tree.tree.filter(
            (e) => e.type === "blob" && e.path.startsWith(prefix),
          );
          const memberTrees = Object.fromEntries(
            folders.map((folder) => [
              folder,
              treeHash(grouped.get(folder) ?? []),
            ]),
          );
          const scans: SelectionScan[] = [];
          const cache = new Map<string, Buffer>();
          const selected = await selectPluginFiles(
            blobs.filter((e) => e.mode !== "120000"),
            row.folder?.startsWith("./") ? "" : (row.folder ?? ""),
            async (batch) => {
              const buffers = [];
              for (const entry of batch) {
                const bytes =
                  cache.get(entry.sha) ??
                  (await client.blob(full, entry.sha, token));
                cache.set(entry.sha, bytes);
                buffers.push(bytes);
              }
              return buffers;
            },
            undefined,
            { previous: row.acceptedSource?.scans, scans, hash: treeHash },
          );
          const signature = digest(
            Buffer.from(
              JSON.stringify([
                treeHash(selected.files.map((f) => f.entry)),
                memberTrees,
              ]),
            ),
          );
          sourceTrees.set(row.id, {
            treeHash: signature,
            scans,
            memberTrees,
            manifestShapes: Object.fromEntries(
              blobs
                .filter((e) => manifestShapes.has(e.sha))
                .map((e) => [e.sha, manifestShapes.get(e.sha)!]),
            ),
          });
          if (
            approval?.stackId !== row.id &&
            !expectedSha &&
            (repo.lastSha === head.sha ||
              (!row.heldSha && row.acceptedSource?.treeHash === signature))
          ) {
            const files = await db
              .select({
                path: stackPluginFile.path,
                known: stackPluginFile.modeKnown,
              })
              .from(stackPluginFile)
              .where(eq(stackPluginFile.stackId, row.id));
            if (
              row.heldSha === head.sha ||
              (row.acceptedSource &&
                files.every((f) => f.known && !marketplaceFile(f.path)))
            ) {
              skippedPluginRead = true;
              continue;
            }
          }
          for (const folder of folders) {
            if (
              sourceMembers.has(folder) ||
              problems.some((p) => p.folder === (folder || "."))
            )
              continue;
            const candidates = grouped.get(folder);
            if (!candidates) continue;
            const accepted = row.acceptedSource;
            if (
              accepted &&
              accepted.memberTrees?.[folder] === memberTrees[folder]
            ) {
              const cached = candidates.flatMap((entry) => {
                const path = entry.path.slice(prefix.length);
                const saved =
                  Object.hasOwn(accepted.entries, path) &&
                  accepted.entries[path];
                return saved && !isManifest(path)
                  ? [
                      {
                        path: entry.path.slice(folder ? folder.length + 1 : 0),
                        hash: saved[0],
                        executable: saved[1],
                      },
                    ]
                  : [];
              });
              if (cached.length === candidates.length) {
                sourceMembers.set(folder, cached);
                continue;
              }
            }
            const source = await readFolder(
              client,
              full,
              token,
              folder,
              candidates,
              !!config,
            );
            sourceMembers.set(folder, [...source.files, ...source.attachments]);
          }
          const files = [];
          const declared = new Set<string>();
          for (const { path, entry } of selected.files) {
            const bytes = pluginBytes(
              path,
              cache.get(entry.sha) ??
                (await client.blob(full, entry.sha, token)),
              selected.skipped,
              declared,
            );
            if (bytes)
              files.push({ path, bytes, executable: entry.mode === "100755" });
          }
          carried.set(
            row.id,
            await preparePluginFiles(row, files, selected.skipped, true),
          );
          warnings.push(...selected.skipped);
        }
      const applied = await db.transaction(async (scan) => {
        await lockWorkspace(scan, workspaceId);
        if (
          approval &&
          !(await access(scan, { userId: approval.userId, workspaceId })).admin
        )
          throw new SkillError(403, "An admin needs to accept it.");
        const [current] = await scan
          .select()
          .from(githubRepo)
          .where(eq(githubRepo.id, id));
        if (
          !current ||
          current.writeBack !== repo.writeBack ||
          current.prNumber !== originalPr ||
          current.branchHead !== repo.branchHead ||
          current.selection !== repo.selection ||
          current.lastSha !== repo.lastSha ||
          current.fullName !== repo.fullName
        )
          return false;
        let declined = repo.prNumber !== null && !repo.prUrl;
        if (state === "closed") {
          const [newEdit] = await scan
            .select({ id: skill.id })
            .from(skill)
            .where(
              and(
                eq(skill.repoId, id),
                sql`exists (select 1 from ${skillVersion} where ${skillVersion.skillId} = ${skill.id} and ${skillVersion.number} > coalesce(${skill.repoPending}, ${skill.repoBase}, 0) and ${skillVersion.commitSha} is null)`,
              ),
            )
            .limit(1);
          const [unsent] = await scan
            .select({ id: skill.id })
            .from(skill)
            .where(
              and(
                eq(skill.repoId, id),
                sql`${skill.repoBase} is distinct from (select max(${skillVersion.number}) from ${skillVersion} where ${skillVersion.skillId} = ${skill.id})`,
              ),
            )
            .limit(1);
          declined = !!unsent && !newEdit;
          await scan
            .update(skill)
            .set({ repoConflict: true })
            .where(
              and(eq(skill.repoId, id), sql`${skill.repoPending} is not null`),
            );
        }
        async function remove(scan: Db, id: string) {
          const [s] = await scan.select().from(skill).where(eq(skill.id, id));
          if (
            repo.writeBack &&
            s &&
            s.repoBase !== (await latestRepoVersion(scan, id))
          ) {
            if (s.repoConflict && s.treeSha === "") return;
            await scan
              .update(skill)
              .set({ repoConflict: true, treeSha: "" })
              .where(eq(skill.id, id));
            await scan
              .update(githubRepo)
              .set({ dirty: true })
              .where(eq(githubRepo.id, repo.id));
          } else await scan.delete(skill).where(eq(skill.id, id));
        }
        const heldStacks = new Set<string>();
        const heldFolders = new Set<string>();
        for (const connectedStack of linked) {
          const files = carried.get(connectedStack.id);
          if (!files && connectedStack.heldSha)
            heldStacks.add(connectedStack.id);
          if (!files)
            for (const folder of connectedStack.heldFolders ?? [])
              heldFolders.add(folder);
          if (files) {
            const [row] = await scan
              .select()
              .from(stack)
              .where(eq(stack.id, connectedStack.id));
            const prefix =
              row.folder && !row.folder.startsWith("./")
                ? row.folder + "/"
                : "";
            const folders =
              groups.find((g) => g.folder === row.folder)?.folders ?? [];

            const members = folders.flatMap((folder) =>
              memberFiles(
                folder.slice(prefix.length),
                sourceMembers.get(folder) ?? [],
              ),
            );
            const bundle = [...files, ...members];
            const before =
              row.acceptedSource ??
              (await storedRunningCode(scan, row.id, bundle));
            const incoming = runningCode(bundle);
            const differences = runningChanges(before, incoming);
            const reviewed = approval?.stackId === row.id;
            if (reviewed && row.heldFingerprint !== approval.fingerprint)
              throw new SkillError(409, "The held update changed.");
            const accepting =
              reviewed && incoming.bundleHash === approval.fingerprint;
            if (reviewed && !accepting && differences.length)
              reviewChanged = true;
            const clear = {
              heldSha: null,
              heldFolders: null,
              heldChanges: null,
              heldFingerprint: null,
              declinedFingerprint: null,
            };
            if (differences.length && !accepting) {
              heldStacks.add(row.id);
              const prior = await scan
                .select({ folder: skill.folder })
                .from(stackSkill)
                .innerJoin(skill, eq(skill.id, stackSkill.skillId))
                .where(eq(stackSkill.stackId, row.id));
              const held = new Set([
                ...folders,
                ...prior.map((s) => s.folder ?? ""),
              ]);
              for (const folder of held) heldFolders.add(folder);
              await scan
                .update(stack)
                .set(
                  row.declinedFingerprint === incoming.bundleHash
                    ? {
                        ...clear,
                        heldSha: head.sha,
                        heldFolders: [...held],
                        declinedFingerprint: incoming.bundleHash,
                      }
                    : {
                        ...clear,
                        heldSha: head.sha,
                        heldFolders: [...held],
                        heldFingerprint: incoming.bundleHash,
                        heldChanges: JSON.stringify({
                          summary: (incoming.fingerprint ? incoming : before)
                            .summary,
                          changes: differences,
                          groups: changeGroups(differences, before, incoming),
                        }),
                      },
                )
                .where(eq(stack.id, row.id));
            } else {
              await replacePluginFiles(scan, row.id, files, false, true);
              await scan
                .update(stack)
                .set({
                  ...clear,
                  acceptedSource: { ...incoming, ...sourceTrees.get(row.id) },
                  ...(accepting
                    ? { allowedBy: approval.userId, allowedAt: new Date() }
                    : !incoming.fingerprint
                      ? { allowedBy: null, allowedAt: null }
                      : {}),
                })
                .where(eq(stack.id, row.id));
            }
          }
        }
        for (const [folder, backfill] of modeBackfills)
          if (!heldFolders.has(folder)) await backfill(scan);
        const moved = new Map<string, (typeof existing)[number]>();
        if (config)
          for (const removed of existing.filter(
            (s) => !included.has(s.folder ?? ""),
          )) {
            if (heldFolders.has(removed.folder ?? "")) continue;
            const destination = changes.find(
              (c) => !c.old && c.name === removed.name,
            );
            if (destination) moved.set(destination.folder, removed);
            else await remove(scan, removed.id);
          }
        for (const {
          folder,
          files,
          attachments,
          name,
          old,
          treeSha,
          commit,
        } of changes) {
          if (heldFolders.has(folder)) continue;
          try {
            await scan.transaction(async (tx) => {
              const previous =
                moved.get(folder) ??
                existing.find(
                  (s) => s.name === name && copies.get(s.folder ?? "") === name,
                );
              if (previous)
                await tx
                  .update(skill)
                  .set({ folder })
                  .where(eq(skill.id, previous.id));
              let merged: Copy | undefined;
              const target = config
                ? (old ?? previous)
                : (existing.find((s) => s.name === name) ?? old);
              if (target) {
                const paths = [...files, ...attachments]
                  .filter((f) => f.executable === true)
                  .map((f) => f.path);
                await tx
                  .update(skillVersionFile)
                  .set({ modeKnown: true })
                  .where(
                    and(
                      eq(skillVersionFile.modeKnown, false),
                      paths.length
                        ? notInArray(skillVersionFile.path, paths)
                        : undefined,
                      eq(
                        skillVersionFile.versionId,
                        sql`(select ${latestVersionId} from ${skill} where ${skill.id} = ${target.id})`,
                      ),
                    ),
                  );
              }
              if (repo.writeBack && target) {
                const [row] = await tx
                  .select()
                  .from(skill)
                  .where(eq(skill.id, target.id));
                const latest = await latestRepoVersion(tx, row.id);
                if (state === "merged" && row.repoPending !== null) {
                  row.repoBase = row.repoPending;
                  await tx
                    .update(skill)
                    .set({ repoBase: row.repoBase })
                    .where(eq(skill.id, row.id));
                }
                const plan = await planRepoSkill(
                  tx,
                  row,
                  latest,
                  [...files, ...attachments],
                  full,
                  name,
                  true,
                );
                if (plan.kind === "merge") merged = plan.files;
                else if (plan.kind !== "take") {
                  const nextTreeSha =
                    plan.kind === "conflict" && name !== row.name
                      ? "renamed"
                      : treeSha;
                  await tx
                    .update(skill)
                    .set({
                      folder,
                      treeSha: nextTreeSha,
                      repoConflict:
                        plan.kind === "conflict" ||
                        (declined && plan.kind === "send"),
                      ...(plan.kind === "advance" || plan.kind === "nothing"
                        ? { repoBase: latest }
                        : {}),
                    })
                    .where(eq(skill.id, row.id));
                  if (
                    plan.kind === "conflict" &&
                    (!row.repoConflict || row.treeSha !== nextTreeSha)
                  )
                    await tx
                      .update(githubRepo)
                      .set({ dirty: true })
                      .where(eq(githubRepo.id, id));
                  return;
                }
              }
              if (
                (config || repo.writeBack) &&
                old &&
                old.name !== name &&
                target?.id === old.id
              ) {
                const [taken] = await tx
                  .select({ id: skill.id })
                  .from(skill)
                  .where(
                    and(
                      eq(skill.workspaceId, workspaceId),
                      eq(skill.name, name),
                    ),
                  );
                if (taken)
                  throw new SkillError(
                    409,
                    "A skill with this name already exists.",
                  );
                await tx
                  .update(skill)
                  .set({ name })
                  .where(eq(skill.id, old.id));
              }
              const saved = await saveSkill(
                tx,
                { userId: repo.connectedBy, workspaceId },
                name,
                {
                  kind: "files",
                  attachments: await storeAttachments(tx, attachments),
                  files,
                  message:
                    commit.commit.message
                      .split(/[\r\n\u2028\u2029]/)[0]
                      .slice(0, 200) || "Import skill",
                },
                null,
                undefined,
                {
                  grants: mixedRoot && folder ? [] : config?.grants,
                  repoId: id,
                  folder,
                  treeSha,
                  commitSha: commit.sha,
                  commitUrl:
                    "https://github.com/" + full + "/commit/" + commit.sha,
                  commitAuthor: commit.commit.author.name,
                },
              );
              if (repo.writeBack) {
                await tx
                  .update(skill)
                  .set({
                    repoBase: saved.version,
                    repoConflict: !!merged && declined,
                  })
                  .where(eq(skill.id, saved.skillId));
                if (merged)
                  await saveSkill(
                    tx,
                    { userId: repo.connectedBy, workspaceId },
                    name,
                    {
                      kind: "files",
                      files: merged.filter((f) => "content" in f),
                      attachments: merged.filter((f) => "hash" in f),
                      message: "Merge repository changes",
                    },
                  );
              }
              if (!config && old && old.name !== name) {
                const [remaining] = await tx
                  .select()
                  .from(skill)
                  .where(and(eq(skill.id, old.id), eq(skill.folder, folder)));
                if (remaining && remaining.name !== name)
                  await remove(tx, old.id);
              }
            });
            imported.push(name);
          } catch (e) {
            if (!(e instanceof SkillError)) throw e;
            problems.push({ folder: folder || ".", reason: e.message });
            skipped.push((folder || ".") + ": " + e.message);
          }
        }
        if (state === "merged")
          await scan
            .update(skill)
            .set({ repoPending: null })
            .where(and(eq(skill.repoId, id), eq(skill.kind, "skill")));
        if (enabling) {
          const [collision] = await scan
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
            throw new SkillError(
              409,
              "A stack delivery already uses the skill-edits branch.",
            );
          await scan
            .update(skill)
            .set({
              repoBase: sql`(select max(${skillVersion.number}) from ${skillVersion} where ${skillVersion.skillId} = ${skill.id})`,
            })
            .where(and(eq(skill.repoId, id), eq(skill.kind, "skill")));
        }
        if (enabling && problems.length)
          throw new SkillError(
            409,
            problems.map((p) => p.folder + ": " + p.reason).join("\n"),
          );
        if (!config)
          for (const s of await scan
            .select()
            .from(skill)
            .where(and(eq(skill.repoId, id), eq(skill.kind, "skill"))))
            if (!folders.includes(s.folder!)) await remove(scan, s.id);
        if (config) {
          const members = await scan
            .select()
            .from(skill)
            .where(and(eq(skill.repoId, id), eq(skill.kind, "skill")));
          const failedFolders = new Set(
            problems.map((p) => (p.folder === "." ? "" : p.folder)),
          );
          for (const member of members) {
            if (member.treeSha && failedFolders.has(member.folder ?? ""))
              await scan
                .update(skill)
                .set({ treeSha: null })
                .where(eq(skill.id, member.id));
          }
          for (const connectedStack of linked) {
            if (heldStacks.has(connectedStack.id)) continue;
            const group = groups.find(
              (g) => g.folder === connectedStack.folder,
            );
            const rows = (group?.folders ?? []).flatMap((folder, position) => {
              const member = members.find(
                (m) => m.folder === folder || m.name === copies.get(folder),
              );
              return member
                ? [
                    {
                      stackId: connectedStack.id,
                      skillId: member.id,
                      folder:
                        config?.kind === "Plugin" ||
                        config?.kind === "Marketplace"
                          ? folder.slice(
                              connectedStack.folder &&
                                !connectedStack.folder.startsWith("./")
                                ? connectedStack.folder.length + 1
                                : 0,
                            )
                          : null,
                      position,
                    },
                  ]
                : [];
            });
            const membership = eq(stackSkill.stackId, connectedStack.id);
            const previous = await scan
              .select()
              .from(stackSkill)
              .where(membership)
              .orderBy(stackSkill.position);
            if (
              rows.length !== previous.length ||
              rows.some(
                (r, i) =>
                  r.skillId !== previous[i].skillId ||
                  r.folder !== previous[i].folder ||
                  r.position !== previous[i].position,
              )
            ) {
              await scan.delete(stackSkill).where(membership);
              if (rows.length)
                await scan
                  .insert(stackSkill)
                  .values(rows)
                  .onConflictDoNothing();
            }
            await scan
              .update(stack)
              .set({
                originSha: head.sha,
                originVersion: group?.version ?? null,
                syncedAt: new Date(),
                problems: JSON.stringify({
                  problems: problems.filter((p) =>
                    group?.folders.includes(p.folder === "." ? "" : p.folder),
                  ),
                  warnings: [],
                }),
              })
              .where(eq(stack.id, connectedStack.id));
          }
        }
        await scan
          .update(githubRepo)
          .set({
            ...(repo.writeBack
              ? {
                  ...(state === "closed" ? { retryAfter: null } : {}),
                  branchHead:
                    state === "closed" || state === "merged"
                      ? null
                      : repo.branchHead,
                  prNumber: declined ? originalPr : repo.prNumber,
                  prUrl: repo.prUrl,
                  ...(declined
                    ? { dirty: false }
                    : (repo.prNumber && repo.lastSha !== head.sha) ||
                        state === "merged" ||
                        state === "closed"
                      ? { dirty: true }
                      : {}),
                }
              : {}),
            ...(enabling ? { writeBack: true } : {}),
            defaultBranch: branch,
            lastSha: head.sha,
            syncedAt: new Date(),
            problems: JSON.stringify({
              problems,
              warnings: skippedPluginRead
                ? [
                    ...new Set([
                      ...warnings,
                      ...(previous.failed ? [] : (previous.warnings ?? [])),
                    ]),
                  ]
                : warnings,
            }),
          })
          .where(eq(githubRepo.id, id));
        return true;
      });
      if (!applied) continue;
      if (reviewChanged)
        throw new SkillError(
          409,
          "The source changed. Review the current files.",
        );
      if (
        (state === "merged" || state === "closed") &&
        branch !== "nimbase/skill-edits"
      )
        await client.deleteBranchAt(
          full,
          token,
          "nimbase/skill-edits",
          repo.branchHead,
        );
    } catch (error) {
      if (expectedSha || enabling || approval) throw error;
      imported.length = 0;
      const warning =
        error instanceof Error ? error.message : "GitHub sync failed.";
      warnings.push(warning);
      skipped.push(warning);
      await db
        .update(githubRepo)
        .set({
          problems: JSON.stringify({ problems, warnings, failed: true }),
        })
        .where(
          and(
            eq(githubRepo.id, id),
            sql`${githubRepo.lastSha} is not distinct from ${repo.lastSha}`,
            sql`${githubRepo.selection} is not distinct from ${repo.selection}`,
          ),
        );
    }
    return { imported, skipped, notes };
  }
  throw new SkillError(409, "Repository changed during sync. Try again.");
}
