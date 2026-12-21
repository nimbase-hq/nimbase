import {
  replacePluginFiles,
  pluginSummary,
  storedPluginSummary,
} from "./plugin-files.js";
import { storeAttachments } from "./blob-store.js";
import { and, eq, inArray, sql } from "drizzle-orm";
import { skill, stack, stackSkill } from "./db/schema.js";
import { publicArchive } from "./public-import.js";
import {
  access,
  detail as skillDetail,
  historyVersion,
  lockWorkspace,
  readSkill,
  requireEdit,
  archivedMessage,
  sameFiles,
  saveSkill,
  skillPermission,
  SkillError,
  type Access,
  type Db,
} from "./skills.js";
import { createStack, stackDetail } from "./stacks.js";
export async function importFromGithub(
  db: Db,
  a: Access,
  input: {
    url: string;
    names?: string[];
    stack?: { name: string; description?: string };
  },
  preview: boolean,
  fetcher: typeof fetch,
  connector = false,
) {
  return importArchive(
    db,
    a,
    input,
    preview,
    await publicArchive(input.url, fetcher),
    connector,
  );
}
export async function importArchive(
  db: Db,
  a: Access,
  input: { names?: string[]; stack?: { name: string; description?: string } },
  preview: boolean,
  archive: Awaited<ReturnType<typeof publicArchive>>,
  connector = false,
) {
  const { names } = input;
  if (archive.plugins) {
    if (!preview && !connector)
      throw new SkillError(400, "Choose a plugin link to import.");
    return {
      web: {
        repo: archive.repo,
        ref: archive.ref,
        folder: archive.folder,
        sha: archive.sha,
        plugins: archive.plugins,
      },
      kind: archive.kind,
    };
  }
  return db.transaction(async (tx) => {
    await lockWorkspace(tx, a.workspaceId);
    const policy = await access(tx, a);
    const created =
      !preview && input.stack
        ? await createStack(tx, a, {
            ...input.stack,
            description:
              input.stack.description ??
              archive.plugin?.description ??
              "Imported from " + archive.repo,
            originUrl: archive.sha ? archive.url : null,
            originSha: archive.sha,
            originVersion: archive.plugin?.version,
          })
        : undefined;
    const existing = await tx
      .select({
        id: skill.id,
        name: skill.name,
        originUrl: skill.originUrl,
        archived: sql<boolean>`(${policy.scope} and ${skill.state}='archived')`,
        level: policy.fields.access,
      })
      .from(skill)
      .where(
        and(
          eq(skill.workspaceId, a.workspaceId),
          inArray(
            skill.name,
            archive.skills.map((item) => item.name),
          ),
        ),
      );
    const taken = new Set(existing.map((s) => s.name));
    const editable = new Map(
      existing.filter((s) => s.level === "edit").map((s) => [s.name, s]),
    );
    const imported: string[] = [],
      skipped: string[] = [],
      folders = new Map<string, string>(),
      members: string[] = [],
      skills = [];
    for (const item of archive.skills) {
      const { name, folder, description } = item;
      const reason =
        item.reason ??
        (existing.some((s) => s.name === name && s.archived)
          ? archivedMessage(name)
          : taken.has(name)
            ? "A skill with this name already exists"
            : undefined);
      const match = editable.get(name);
      const reusable =
        !!archive.sha &&
        !match?.archived &&
        !item.reason &&
        match?.originUrl === item.url;
      skills.push({
        name,
        folder,
        description,
        reason,
        reasonCode: item.reasonCode ?? (reason ? "nameTaken" : undefined),
        reusable: reusable || undefined,
        skipped: item.skipped,
        notes: item.notes,
      });
      if (!reason) taken.add(name);
      if (preview || (names && !names.includes(name))) continue;
      if (reusable && created) {
        folders.set(
          match.id,
          folder.slice(archive.folder ? archive.folder.length + 1 : 0),
        );
        members.push(match.id);
        continue;
      }
      if (reason) {
        skipped.push(name + ": " + reason);
        continue;
      }
      const saved = await saveSkill(tx, a, name, {
        kind: "files",
        files: item.files,
        attachments: await storeAttachments(tx, item.attachments),
        message: "Import from " + archive.repo,
      });
      const [added] = await tx
        .update(skill)
        .set({
          originUrl: archive.sha ? item.url : null,
          originSha: archive.sha,
          originVersion: saved.version,
        })
        .where(and(eq(skill.workspaceId, a.workspaceId), eq(skill.name, name)))
        .returning({ id: skill.id });
      imported.push(name);
      folders.set(
        added.id,
        folder.slice(archive.folder ? archive.folder.length + 1 : 0),
      );
      members.push(added.id);
      skipped.push(...item.skipped);
    }
    for (const name of names ?? [])
      if (!skills.some((s) => s.name === name))
        skipped.push(name + ": Skill not found.");
    if (created && archive.plugin) {
      await replacePluginFiles(
        tx,
        created.id,
        archive.pluginFiles,
        archive.pluginNotes,
      );
      skipped.push(...archive.pluginNotes);
    }
    if (created && members.length) {
      await tx.insert(stackSkill).values(
        members.map((skillId, position) => ({
          folder: archive.plugin ? folders.get(skillId) : null,
          stackId: created.id,
          skillId,
          position,
        })),
      );
    }
    const leftOut =
      input.stack && archive.plugin
        ? {
            ...(archive.leftOut?.skills
              ? { skills: archive.leftOut.skills }
              : {}),
          }
        : archive.leftOut;
    const carried =
      archive.plugin && input.stack
        ? created
          ? await storedPluginSummary(tx, created.id)
          : pluginSummary(archive.pluginFiles)
        : undefined;
    return {
      kind: archive.kind,
      leftOut,
      carried,
      web: preview
        ? {
            repo: archive.repo,
            ref: archive.ref,
            folder: archive.folder,
            sha: archive.sha,
            plugin: archive.plugin,
            leftOut,
            carried,
            pluginNotes: carried ? archive.pluginNotes : undefined,
            skills,
          }
        : {
            imported,
            skipped,
            carried,
            leftOut,
            notes: skills
              .filter((s) => imported.includes(s.name) && s.notes.length)
              .map(({ name, notes }) => ({ name, notes })),
            stack: created?.name,
          },
    };
  });
}
const connectedMessage =
  "Changes arrive when the repo is pushed. An admin can sync it from the web app.";
export async function updateSkillFromSource(
  db: Db,
  a: Access,
  name: string,
  fetcher: typeof fetch,
  preview = false,
  connector = false,
) {
  const live = await readSkill(db, a, name);
  if (connector && "source" in live && live.source && live.state !== "archived")
    throw new SkillError(403, connectedMessage);
  requireEdit(live.access, live);
  if (!live.origin)
    throw new SkillError(400, "This skill has no import source.");
  const archive = await publicArchive(live.origin.url, fetcher);
  const item = archive.skills.find((s) => s.folder === archive.folder);
  if (!item || item.reason)
    throw new SkillError(
      400,
      item?.reason ?? "The source folder has no SKILL.md.",
    );
  return db.transaction(async (tx) => {
    await lockWorkspace(tx, a.workspaceId);
    const [current] = await tx
      .select()
      .from(skill)
      .where(and(eq(skill.workspaceId, a.workspaceId), eq(skill.name, name)));
    if (current?.originUrl !== live.origin?.url)
      throw new SkillError(409, "The source changed.");
    const edited = current.originVersion !== live.version;
    const baseline =
      connector && edited && current.originVersion !== null
        ? await historyVersion(tx, current.id, current.originVersion)
        : null;
    const matches =
      connector &&
      [live, baseline].some(
        (v) =>
          v &&
          sameFiles(item.files, v.files) &&
          equalAttachments(item.attachments, v.attachments),
      );
    if (connector && (preview || matches))
      return {
        message: matches ? "Already up to date." : "Changed upstream.",
        edited,
        version: live.version,
        semver: live.semver,
      };
    let unchanged = false;
    const saved = await saveSkill(
      tx,
      a,
      name,
      {
        kind: "files",
        base: live.version,
        files: item.files,
        attachments: await storeAttachments(tx, item.attachments),
        message: "Update from " + archive.repo,
      },
      null,
      () => {
        unchanged = true;
      },
    );
    await tx
      .update(skill)
      .set({ originSha: archive.sha, originVersion: saved.version })
      .where(eq(skill.id, current.id));
    return {
      edited,
      version: live.version,
      semver: live.semver,
      message: unchanged ? "Already up to date." : "Updated from GitHub.",
    };
  });
}
export async function updateStackFromSource(
  db: Db,
  a: Access,
  name: string,
  input:
    | { sha?: string; add?: string[]; update?: string[]; remove?: string[] }
    | undefined,
  preview: boolean,
  fetcher: typeof fetch,
  connector = false,
) {
  const defaults =
    connector && !preview && !input?.add && !input?.update && !input?.remove;
  const permission = await skillPermission(db, a, name, stack);
  const [source] = await db
    .select()
    .from(stack)
    .where(eq(stack.id, permission.id));
  if (source?.repoId && connector) throw new SkillError(403, connectedMessage);
  requireEdit(permission.level);
  if (source?.repoId) throw new SkillError(403, "Edited in GitHub.");
  if (!source?.originUrl)
    throw new SkillError(400, "This stack has no import source.");
  const archive = await publicArchive(source.originUrl, fetcher);
  if (input?.sha !== undefined && input.sha !== archive.sha)
    throw new SkillError(409, "The source changed. Check for updates again.");
  if (archive.plugins)
    throw new SkillError(400, "Choose a plugin link to import.");
  return db.transaction(async (tx) => {
    await lockWorkspace(tx, a.workspaceId);
    const p = await skillPermission(tx, a, name, stack);
    requireEdit(p.level);
    if (p.id !== source.id) throw new SkillError(409, "The stack changed.");
    const policy = await access(tx, a);
    const members = await tx
      .select({
        id: skill.id,
        name: skill.name,
        description: skill.description,
        url: skill.originUrl,
        baseline: skill.originVersion,
        state: skill.state,
        visible: sql<boolean>`${policy.scope}`,
        position: stackSkill.position,
        folder: stackSkill.folder,
      })
      .from(stackSkill)
      .innerJoin(skill, eq(skill.id, stackSkill.skillId))
      .where(eq(stackSkill.stackId, p.id))
      .orderBy(stackSkill.position);
    let position = (members.at(-1)?.position ?? -1) + 1,
      unchanged = 0,
      remaining = false;
    const existing = await tx
      .select({
        id: skill.id,
        name: skill.name,
        url: skill.originUrl,
        baseline: skill.originVersion,
        archived: sql<boolean>`(${policy.scope} and ${skill.state}='archived')`,
        level: policy.fields.access,
      })
      .from(skill)
      .where(
        and(
          eq(skill.workspaceId, a.workspaceId),
          inArray(
            skill.name,
            archive.skills.map((s) => s.name),
          ),
        ),
      );
    type Row = {
      name: string;
      description: string;
      reason?: string;
      reasonCode?: string;
      edited?: boolean;
    };
    const added: Row[] = [],
      changed: Row[] = [],
      removed: Row[] = [],
      skipped: string[] = [];
    const edits: { name: string; version: number; semver: string }[] = [];
    const applied: string[] = [];
    const requests = {
      add: new Set(input?.add),
      update: new Set(input?.update),
      remove: new Set(input?.remove),
    };
    function select(group: keyof typeof requests, row: Row) {
      const selected = defaults
        ? group !== "remove" && !row.reason
        : requests[group].delete(row.name);
      if (selected && !row.reason) applied.push(group + " · " + row.name);
      if ((selected || defaults) && row.reason)
        skipped.push(row.name + ": " + row.reason);
      if (!selected && !row.reason) remaining = true;
      return selected && !row.reason;
    }
    async function matchesSource(
      item: (typeof archive.skills)[number],
      live: Awaited<ReturnType<typeof skillDetail>>,
      stored: { id: string; baseline: number | null },
    ) {
      if (
        sameFiles(item.files, live.files) &&
        equalAttachments(item.attachments, live.attachments)
      )
        return true;
      if (stored.baseline === null || stored.baseline === live.version)
        return false;
      const baseline = await historyVersion(tx, stored.id, stored.baseline);
      return (
        sameFiles(item.files, baseline.files) &&
        equalAttachments(item.attachments, baseline.attachments)
      );
    }
    const taken = new Set(existing.map((s) => s.name));
    for (const item of archive.skills) {
      const member = members.find((s) => s.url === item.url);
      const row: Row = {
        name: member?.name ?? item.name,
        description: item.description,
        reason: item.reason,
        reasonCode: item.reasonCode,
      };
      let base: number | undefined;
      if (member) {
        if (!member.visible) continue;
        if (member.state === "archived") {
          row.reason = archivedMessage(member.name);
          changed.push(row);
          select("update", row);
          continue;
        }
        if (!preview && archive.plugin && member.folder === null)
          await tx
            .update(stackSkill)
            .set({
              folder: item.folder.slice(
                archive.folder ? archive.folder.length + 1 : 0,
              ),
            })
            .where(
              and(
                eq(stackSkill.stackId, p.id),
                eq(stackSkill.skillId, member.id),
              ),
            );
        const live = await skillDetail(tx, policy, member.name);
        row.edited = member.baseline === null || live.version > member.baseline;
        if (!item.reason && (await matchesSource(item, live, member))) {
          unchanged++;
          continue;
        }
        if (live.access !== "edit") row.reason = "Cannot edit";
        else if (item.name !== member.name) row.reason = "Source name changed";
        changed.push(row);
        if (!select("update", row)) continue;
        base = live.version;
        if (row.edited)
          edits.push({ name: row.name, version: base, semver: live.semver });
      } else {
        const reuse = existing.find(
          (s) =>
            !s.archived &&
            s.name === item.name &&
            s.url === item.url &&
            s.level === "edit",
        );
        if (!reuse && !row.reason && taken.has(item.name)) {
          row.reason = existing.some((s) => s.name === item.name && s.archived)
            ? archivedMessage(item.name)
            : "A skill with this name already exists";
          row.reasonCode = "nameTaken";
        }
        if (!row.reason) taken.add(item.name);
        added.push(row);
        if (!select("add", row)) continue;
        if (reuse) {
          if (
            !(await matchesSource(
              item,
              await skillDetail(tx, policy, reuse.name),
              reuse,
            ))
          )
            remaining = true;
          await tx.insert(stackSkill).values({
            stackId: p.id,
            folder: archive.plugin
              ? item.folder.slice(
                  archive.folder ? archive.folder.length + 1 : 0,
                )
              : null,
            skillId: reuse.id,
            position: position++,
          });
          continue;
        }
      }
      const saved = await saveSkill(tx, a, row.name, {
        kind: "files",
        files: item.files,
        attachments: await storeAttachments(tx, item.attachments),
        base,
        createOnly: !member,
        message: (member ? "Update" : "Import") + " from " + archive.repo,
      });
      const [stored] = await tx
        .update(skill)
        .set({
          originUrl: archive.sha ? item.url : null,
          originSha: archive.sha,
          originVersion: saved.version,
        })
        .where(
          and(eq(skill.workspaceId, a.workspaceId), eq(skill.name, row.name)),
        )
        .returning({ id: skill.id });
      if (!member)
        await tx.insert(stackSkill).values({
          stackId: p.id,
          folder: archive.plugin
            ? item.folder.slice(archive.folder ? archive.folder.length + 1 : 0)
            : null,
          skillId: stored.id,
          position: position++,
        });
      skipped.push(...item.skipped);
    }
    const urls = new Set(archive.skills.map((s) => s.url));
    for (const member of members) {
      if (
        !member.visible ||
        !member.url ||
        !(
          member.url === archive.url.split("#")[0] ||
          member.url.startsWith(archive.url.split("#")[0] + "/")
        ) ||
        urls.has(member.url)
      )
        continue;
      const row = {
        name: member.name,
        description: member.description,
        reason:
          member.state === "archived"
            ? archivedMessage(member.name)
            : undefined,
      };
      removed.push(row);
      if (select("remove", row))
        await tx
          .delete(stackSkill)
          .where(
            and(
              eq(stackSkill.stackId, p.id),
              eq(stackSkill.skillId, member.id),
            ),
          );
    }
    const pluginFilesChanged = await replacePluginFiles(
      tx,
      p.id,
      archive.pluginFiles,
      archive.plugin ? archive.pluginNotes : undefined,
      preview,
    );
    const version = archive.plugin?.version;
    if (preview)
      return {
        edits,
        applied,
        web: {
          sha: archive.sha,
          version,
          differs:
            !!(added.length + changed.length + removed.length) ||
            pluginFilesChanged,
          pluginFilesChanged,
          added,
          changed,
          removed,
          unchanged,
        },
      };
    for (const names of Object.values(requests))
      for (const missing of names)
        skipped.push(missing + ": No longer available.");
    if (pluginFilesChanged) applied.push("Updated plugin files");
    skipped.push(...archive.pluginNotes);
    if (!remaining)
      await tx
        .update(stack)
        .set({ originSha: archive.sha, originVersion: version ?? null })
        .where(eq(stack.id, p.id));
    return {
      edits,
      applied,
      remaining,
      web: { ...(await stackDetail(tx, a, p)), skipped },
    };
  });
}

function equalAttachments(
  a: { path: string; hash: string; executable?: boolean }[],
  b: { path: string; hash: string; executable?: boolean }[],
) {
  return (
    a.length === b.length &&
    a.every((f) =>
      b.some(
        (g) =>
          f.path === g.path &&
          f.hash === g.hash &&
          (f.executable === undefined || !!f.executable === !!g.executable),
      ),
    )
  );
}
