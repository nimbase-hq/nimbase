import {
  configurationServers,
  configPaths,
  dependencyNames,
  isManifest,
  storedPluginFiles,
  changeGroups,
  memberFiles,
  preparePluginFiles,
  runningCode,
  runningChanges,
  replacePluginFiles,
  pluginSummary,
  storedRunningCode,
  storedPluginSummary,
} from "./plugin-files.js";
import { importAgent } from "../shared/skill-document.js";
import { hostPath } from "../shared/repo-shape.js";
import { heldNotice } from "../shared/skills.js";
import { digest, resolveText, storeAttachments } from "./blob-store.js";
import { and, eq, inArray, sql } from "drizzle-orm";
import {
  skill,
  skillVersion,
  skillVersionFile,
  stack,
  stackSkill,
} from "./db/schema.js";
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
import { createStack, resolvePlugins, stackDetail } from "./stacks.js";
function nameClash(kind?: string | null) {
  if (kind === null) return "This name is taken.";
  return (
    (kind === "agent"
      ? "A subagent"
      : kind === "mcp"
        ? "An MCP server"
        : "A skill") + " with this name already exists"
  );
}
function confirmationListing(
  running: ReturnType<typeof pluginSummary>["running"],
) {
  return running.summary
    .map(({ label, paths, count = paths.length }) =>
      label.startsWith("and ")
        ? label
        : count +
          " " +
          label +
          (count === 1 ? "" : "s") +
          " · " +
          paths.join(", "),
    )
    .join("\n");
}
function approvalCode(...parts: string[]) {
  return digest(Buffer.from(JSON.stringify(parts))).slice(0, 16);
}
function requireAllowance(
  admin: boolean,
  allowed: boolean | string | undefined,
  description: string,
  code: string | undefined,
  notice = "",
) {
  if (!admin || (code ? allowed !== code : allowed !== true))
    throw new SkillError(
      admin ? 409 : 403,
      (notice ? notice + " " : "") +
        "Runs code: " +
        description +
        ". " +
        (admin
          ? code
            ? "Ask the person, then call again with allow_code (CLI --allow-code <code>) set to " +
              code
            : "Confirm the listed files to continue."
          : notice
            ? "An admin needs to accept it."
            : "An admin needs to import it."),
    );
}
export async function importFromGithub(
  db: Db,
  a: Access,
  input: {
    url: string;
    allow_code?: boolean | string;
    fingerprint?: string;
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
function archiveMembers(archive: Awaited<ReturnType<typeof publicArchive>>) {
  return archive.skills
    .filter((s) => !s.reason && s.kind === "skill")
    .flatMap((s) =>
      memberFiles(
        s.folder.slice(archive.folder ? archive.folder.length + 1 : 0),
        [...s.files, ...s.attachments],
      ),
    );
}
function agentNames(archive: Awaited<ReturnType<typeof publicArchive>>) {
  return Object.fromEntries(
    archive.skills
      .filter((s) => s.kind === "agent")
      .map((s) => [
        s.folder.slice(archive.folder ? archive.folder.length + 1 : 0),
        s.name,
      ]),
  );
}
export async function importArchive(
  db: Db,
  a: Access,
  input: {
    allow_code?: boolean | string;
    fingerprint?: string;
    names?: string[];
    stack?: { name: string; description?: string };
  },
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
        plugins: archive.plugins.flatMap(({ hasAgents, ...plugin }) =>
          !connector ||
          plugin.skillCount ||
          hasAgents ||
          plugin.reason === "In another repo"
            ? [plugin]
            : [],
        ),
      },
      kind: archive.kind,
    };
  }
  return db.transaction(async (tx) => {
    await lockWorkspace(tx, a.workspaceId);
    const policy = await access(tx, a);
    const description =
      input.stack?.description ??
      archive.plugin?.description ??
      "Imported from " + archive.repo;
    const files =
      input.stack && archive.plugin
        ? await preparePluginFiles(
            { name: input.stack.name, description },
            archive.pluginFiles,
            archive.pluginNotes,
            false,
            archive.agentRoots,
          )
        : [];
    const existing = await tx
      .select({
        id: skill.id,
        kind: sql<
          string | null
        >`case when ${policy.scope} then ${skill.kind} end`,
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
    const bundle =
      input.stack && archive.plugin
        ? [...files, ...archiveMembers(archive)]
        : [];
    const imported: string[] = [],
      subagents: string[] = [],
      skipped: string[] = [],
      folders = new Map<string, string>(),
      members: string[] = [],
      skills = [];
    const pending = [];
    const keepCarried = new Set<string>();
    const omittedAgents = new Set<string>();
    for (const item of archive.skills) {
      const { name, folder, description } = item;
      const reason =
        item.reason ??
        (existing.some((s) => s.name === name && s.archived)
          ? archivedMessage(name)
          : taken.has(name)
            ? nameClash(existing.find((s) => s.name === name)?.kind)
            : undefined);
      const match = editable.get(name);
      const reusable =
        !!archive.sha &&
        !match?.archived &&
        !item.reason &&
        match?.kind === item.kind &&
        match.originUrl === item.url;
      skills.push({
        kind: item.kind,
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
      if (item.kind === "agent") {
        const path = folder.slice(
          archive.folder ? archive.folder.length + 1 : 0,
        );
        if (
          names &&
          !names.includes(name) &&
          !archive.skills.some((s) => s.kind === "skill" && s.name === name)
        )
          omittedAgents.add(path);
        else if (reason && !reusable) keepCarried.add(path);
      }
      if (preview || (names && !names.includes(name))) continue;
      pending.push({ item, reason, reuse: reusable ? match : undefined });
    }
    for (const name of names ?? [])
      if (!skills.some((s) => s.name === name))
        skipped.push(name + ": Skill not found.");
    if (
      !input.stack &&
      pending.length &&
      pending.every(({ item, reason }) => item.kind === "agent" && !reason)
    )
      throw new SkillError(400, "Import subagents as part of a stack.");
    const incomingSummary = pluginSummary(bundle);
    const running = incomingSummary.running;
    if (!preview && running.fingerprint) {
      requireAllowance(
        policy.admin,
        input.allow_code,
        confirmationListing(running),
        connector
          ? approvalCode(
              "import",
              a.workspaceId,
              archive.url,
              input.stack!.name,
              running.fingerprint,
            )
          : undefined,
      );
      if (!connector && input.fingerprint !== running.fingerprint)
        throw new SkillError(409, "The source changed. Preview it again.");
    }
    const created =
      !preview && input.stack
        ? await createStack(tx, a, {
            ...input.stack,
            description,
            originUrl: archive.sha ? archive.url : null,
            originSha: archive.sha,
            originVersion: archive.plugin?.version,
          })
        : undefined;
    for (const { item, reason, reuse } of pending) {
      const { name, folder } = item;
      if (item.kind === "agent" && !created) {
        skipped.push(
          name +
            ": " +
            (reuse
              ? "Already here."
              : (reason ?? "Import subagents as part of a stack.")),
        );
        continue;
      }
      if (reuse && created) {
        folders.set(
          reuse.id,
          folder.slice(archive.folder ? archive.folder.length + 1 : 0),
        );
        members.push(reuse.id);
        if (connector) skipped.push(name + ": Already here. Added to stack.");
        continue;
      }
      if (reason) {
        skipped.push(name + ": " + reason);
        continue;
      }
      const saved = await saveSkill(tx, a, name, {
        kind: "files",
        itemKind: item.kind,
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
      if (item.kind === "agent") subagents.push(name);
      folders.set(
        added.id,
        folder.slice(archive.folder ? archive.folder.length + 1 : 0),
      );
      members.push(added.id);
      skipped.push(...item.skipped);
    }
    if (created && archive.plugin) {
      await replacePluginFiles(
        tx,
        created.id,
        files.filter(
          (f) => !archive.agentPaths.has(f.path) || keepCarried.has(f.path),
        ),
      );
      await tx
        .update(stack)
        .set({
          acceptedSource: {
            ...runningCode(bundle),
            agentNames: agentNames(archive),
            omittedAgents: [...omittedAgents],
          },
          ...(running.fingerprint
            ? { allowedBy: a.userId, allowedAt: new Date() }
            : {}),
        })
        .where(eq(stack.id, created.id));
    }
    if (!preview && created) skipped.push(...archive.pluginNotes);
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
        : archive.leftOut && {
            ...archive.leftOut,
            ...(archive.leftOut.agents && {
              agents: Math.max(
                0,
                archive.leftOut.agents - archive.agentPaths.size,
              ),
            }),
          };
    const carried =
      archive.plugin && input.stack
        ? created
          ? await storedPluginSummary(tx, created.id)
          : {
              ...pluginSummary(
                files.filter(
                  (f) =>
                    !archive.agentPaths.has(f.path) || keepCarried.has(f.path),
                ),
              ),
              running: incomingSummary.running,
            }
        : undefined;
    const servers = configurationServers(archive.pluginFiles);
    const configs = configPaths(archive.pluginFiles);
    const extras =
      preview && carried && (servers.length || archive.agentPaths.size)
        ? pluginSummary(
            files.filter(
              (f) =>
                !archive.agentPaths.has(f.path) &&
                !isManifest(f.path) &&
                !configs.has(hostPath(f.path)),
            ),
          )
        : undefined;
    return {
      kind: archive.kind,
      runsAsStack:
        connector && preview && archive.plugin && !input.stack
          ? runningCode([...archive.pluginFiles, ...archiveMembers(archive)])
              .description
          : undefined,
      leftOut,
      carried,
      web: preview
        ? {
            repo: archive.repo,
            ref: archive.ref,
            folder: archive.folder,
            sha: archive.sha,
            servers: input.stack ? servers : undefined,
            extras,
            requires: archive.plugin
              ? await resolvePlugins(
                  tx,
                  a,
                  dependencyNames(archive.pluginFiles),
                )
              : undefined,
            plugin: archive.plugin,
            leftOut,
            carried,
            pluginNotes: carried ? archive.pluginNotes : undefined,
            skills,
          }
        : {
            imported,
            subagents: subagents.length ? subagents : undefined,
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
  if (live.kind === "agent")
    throw new SkillError(
      400,
      name + " is a subagent. Update its stack instead.",
    );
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
        ? await historyVersion(
            tx,
            current.id,
            current.originVersion,
            false,
            false,
          )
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
    | {
        allow_code?: boolean | string;
        fingerprint?: string;
        sha?: string;
        add?: string[];
        update?: string[];
        remove?: string[];
        decline?: string[];
      }
    | undefined,
  preview: boolean,
  fetcher: typeof fetch,
  connector = false,
) {
  const defaults =
    connector &&
    !preview &&
    !input?.add &&
    !input?.update &&
    !input?.remove &&
    !input?.decline;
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
    const [current] = await tx.select().from(stack).where(eq(stack.id, p.id));
    if (
      p.id !== source.id ||
      current.repoId ||
      current.originUrl !== source.originUrl
    )
      throw new SkillError(409, "The stack changed. Check for updates again.");
    const policy = await access(tx, a);

    const files = archive.plugin
      ? await preparePluginFiles(
          source,
          archive.pluginFiles,
          archive.pluginNotes,
          true,
          archive.agentRoots,
        )
      : archive.pluginFiles;
    const bundle = [...files, ...archiveMembers(archive)];
    const before =
      current.acceptedSource ?? (await storedRunningCode(tx, p.id, bundle));
    const legacyCommit =
      archive.agentPaths.size > 0 &&
      !current.acceptedSource?.omittedAgents &&
      current.originSha === archive.sha;
    const incoming = runningCode(
      legacyCommit
        ? bundle.filter(
            (f) =>
              !("folder" in f) ||
              before.entries[[f.folder, "SKILL.md"].filter(Boolean).join("/")],
          )
        : bundle,
    );
    const codeChanges = runningChanges(before, incoming);
    const groups = changeGroups(codeChanges, before, incoming);
    const review = incoming.fingerprint ? incoming : before;
    if (!preview && before.fingerprint !== incoming.fingerprint) {
      if (codeChanges.length) {
        requireAllowance(
          policy.admin,
          input?.allow_code,
          confirmationListing(review) + "\n" + codeChanges.join(", "),
          connector
            ? approvalCode("update", a.workspaceId, p.id, incoming.bundleHash)
            : undefined,
          heldNotice(groups),
        );
        if (!connector && input?.fingerprint !== incoming.bundleHash)
          throw new SkillError(
            409,
            "The source changed. Check for updates again.",
          );
      }
      await tx
        .update(stack)
        .set({
          allowedBy: incoming.fingerprint ? a.userId : null,
          allowedAt: incoming.fingerprint ? new Date() : null,
        })
        .where(eq(stack.id, p.id));
    }
    const members = await tx
      .select({
        id: skill.id,
        kind: skill.kind,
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
      remainingRequired = false,
      remaining = false;
    const existing = await tx
      .select({
        id: skill.id,
        kind: sql<
          string | null
        >`case when ${policy.scope} then ${skill.kind} end`,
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
      kind?: string;
      conversion?: boolean;
      optional?: boolean;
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
      decline: new Set(input?.decline),
    };
    function select(group: keyof typeof requests, row: Row) {
      const selected = defaults
        ? (codeChanges.length > 0 || group !== "remove") &&
          !row.reason &&
          !row.optional
        : requests[group].delete(row.name);
      if (selected && !row.reason) applied.push(group + " · " + row.name);
      if (
        row.reason &&
        (selected ||
          defaults ||
          codeChanges.length ||
          (row.kind === "agent" && group === "add"))
      )
        skipped.push(row.name + ": " + row.reason);
      if (!selected && !row.reason) {
        remaining = true;
        if (!row.optional) remainingRequired = true;
      }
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
      ) {
        if (!preview) {
          const unknown = new Set(
            [...live.files, ...live.attachments]
              .filter((f) => f.executable === undefined)
              .map((f) => f.path),
          );
          const known = [...item.files, ...item.attachments]
            .filter((f) => f.executable === false && unknown.has(f.path))
            .map((f) => f.path);
          if (known.length)
            await tx
              .update(skillVersionFile)
              .set({ executable: false, modeKnown: true })
              .where(
                and(
                  eq(
                    skillVersionFile.versionId,
                    sql`(select ${skillVersion.id} from ${skillVersion} where ${skillVersion.skillId} = ${stored.id} and ${skillVersion.number} = ${live.version})`,
                  ),
                  eq(skillVersionFile.modeKnown, false),
                  inArray(skillVersionFile.path, known),
                ),
              );
        }
        return true;
      }
      if (stored.baseline === null || stored.baseline === live.version)
        return false;
      const baseline = await historyVersion(
        tx,
        stored.id,
        stored.baseline,
        false,
        false,
      );
      return (
        sameFiles(item.files, baseline.files) &&
        equalAttachments(item.attachments, baseline.attachments)
      );
    }
    const storedFiles = await storedPluginFiles(tx, p.id);
    const carriedPaths = new Set(storedFiles.map((f) => f.path));
    const nextNames = agentNames(archive);
    const previousNames = { ...current.acceptedSource?.agentNames };
    const legacyFiles = current.acceptedSource?.agentNames
      ? []
      : storedFiles.filter(
          (file) =>
            !Object.hasOwn(nextNames, file.path) &&
            archive.agentRoots.has(
              file.path.split("/").slice(0, -1).join("/"),
            ) &&
            /\.md$/i.test(file.path) &&
            !file.binary,
        );
    for (const file of await resolveText(tx, legacyFiles)) {
      try {
        previousNames[file.path] = importAgent(
          file.content ?? "",
          file.path.split("/").pop()!.slice(0, -3),
        ).name;
      } catch {
        continue;
      }
    }
    function importedAgent(member: (typeof members)[number]) {
      return (
        member.folder !== null &&
        member.url ===
          archive.url.split("#")[0] +
            "/" +
            member.folder.split("/").map(encodeURIComponent).join("/")
      );
    }
    const keepCarried = new Set<string>();
    const taken = new Set(existing.map((s) => s.name));
    const matched = new Set<string>();
    const omittedAgents = new Set(current.acceptedSource?.omittedAgents);
    const sourceSkills = new Set(
      archive.skills.filter((s) => s.kind === "skill").map((s) => s.name),
    );
    const declined = new Set(current.acceptedSource?.declinedConversions);
    for (const item of archive.skills) {
      const member =
        members.find(
          (s) =>
            s.url === item.url &&
            (item.kind !== "agent" ||
              (s.name === item.name && importedAgent(s))),
        ) ??
        (item.kind === "agent"
          ? members.find(
              (s) =>
                s.kind === "agent" && s.name === item.name && importedAgent(s),
            )
          : undefined);
      if (member) matched.add(member.id);
      const row: Row = {
        kind: item.kind,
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
        const same = !item.reason && (await matchesSource(item, live, member));
        if (same && member.url === item.url) {
          unchanged++;
          continue;
        }
        if (live.access !== "edit") row.reason = "Cannot edit";
        else if (item.name !== member.name) row.reason = "Source name changed";
        changed.push(row);
        if (!select("update", row)) continue;
        if (member.url !== item.url) {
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
          if (same) {
            await tx
              .update(skill)
              .set({ originUrl: item.url, originSha: archive.sha })
              .where(eq(skill.id, member.id));
            continue;
          }
        }
        base = live.version;
        if (row.edited)
          edits.push({ name: row.name, version: base, semver: live.semver });
      } else {
        const path = item.folder.slice(
          archive.folder ? archive.folder.length + 1 : 0,
        );
        const oldPath =
          item.kind === "agent" &&
          Object.keys(previousNames).find(
            (old) =>
              !Object.hasOwn(nextNames, old) &&
              previousNames[old] === item.name,
          );
        if (oldPath) {
          if (omittedAgents.delete(oldPath)) omittedAgents.add(path);
          if (declined.delete(oldPath)) declined.add(path);
        }
        row.conversion =
          item.kind === "agent" &&
          (carriedPaths.has(path) ||
            (!!oldPath && carriedPaths.has(oldPath)) ||
            declined.has(path));
        if (
          row.conversion &&
          (declined.has(path) || requests.decline.delete(item.name))
        ) {
          if (declined.has(path) && requests.decline.delete(item.name))
            skipped.push(item.name + ": Already declined.");
          if (!declined.has(path))
            applied.push("Kept as a plugin file · " + path);
          declined.add(path);
          keepCarried.add(path);
          continue;
        }
        row.optional = row.conversion || omittedAgents.has(path);
        const reuse = existing.find(
          (s) =>
            !s.archived &&
            s.name === item.name &&
            s.kind === item.kind &&
            (item.kind !== "agent" ||
              !members.some((member) => member.id === s.id)) &&
            s.url === item.url &&
            s.level === "edit",
        );
        if (!reuse && !row.reason && taken.has(item.name)) {
          row.reason = existing.some((s) => s.name === item.name && s.archived)
            ? archivedMessage(item.name)
            : nameClash(existing.find((s) => s.name === item.name)?.kind);
          row.reasonCode = "nameTaken";
        }
        if (!row.reason) taken.add(item.name);
        added.push(row);
        if (!select("add", row)) {
          if (connector && row.conversion && !row.reason)
            skipped.push(
              row.name + ": Becomes a subagent. Select it with add.",
            );
          if (
            row.conversion ||
            (item.kind === "agent" &&
              row.reason &&
              (!omittedAgents.has(path) || sourceSkills.has(item.name)))
          )
            keepCarried.add(path);
          continue;
        }
        omittedAgents.delete(path);
        if (reuse) {
          if (
            !(await matchesSource(
              item,
              await skillDetail(tx, policy, reuse.name),
              reuse,
            ))
          ) {
            remaining = true;
            remainingRequired = true;
          }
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
        itemKind: item.kind,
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

    for (const member of members) {
      if (
        !member.visible ||
        !member.url ||
        !(
          member.url === archive.url.split("#")[0] ||
          member.url.startsWith(archive.url.split("#")[0] + "/")
        ) ||
        (member.kind === "agent" &&
          (!importedAgent(member) ||
            files.some(
              (f) =>
                hostPath(f.path) === "agents/" + member.name + ".md" &&
                !archive.agentPaths.has(f.path),
            ))) ||
        matched.has(member.id)
      )
        continue;
      const row = {
        kind: member.kind,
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
    const carried = files.filter(
      (f) =>
        keepCarried.has(f.path) ||
        (!archive.agentPaths.has(f.path) && !omittedAgents.has(f.path)),
    );
    if (preview) {
      for (const member of members) {
        if (!member.visible || member.kind !== "agent") continue;
        const destination = "agents/" + member.name + ".md";
        const clash = carried.find(
          (f) =>
            hostPath(f.path) === destination &&
            (f.path !== member.folder || !archive.agentPaths.has(f.path)),
        );
        if (clash)
          added.push({
            kind: "agent",
            name: clash.path,
            description: "",
            reason:
              "The retained subagent exports to this path. Remove it to export the plugin file.",
          });
      }
    }
    const pluginFilesChanged = await replacePluginFiles(
      tx,
      p.id,
      carried,
      preview,
      true,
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
            !!codeChanges.length ||
            !!(added.length + changed.length + removed.length) ||
            pluginFilesChanged,
          pluginFilesChanged,
          codeChanges,
          groups,
          summary: review.summary,
          listing: confirmationListing(review),
          fingerprint: codeChanges.length
            ? incoming.bundleHash
            : incoming.fingerprint,
          added,
          changed,
          removed,
          unchanged,
        },
      };
    if (remainingRequired && codeChanges.length)
      throw new SkillError(
        409,
        "Select the reviewed skill files together with the plugin update.",
      );
    if (
      applied.length ||
      pluginFilesChanged ||
      codeChanges.length ||
      [...omittedAgents].some(
        (path) => !current.acceptedSource?.omittedAgents?.includes(path),
      )
    )
      await tx
        .update(stack)
        .set({
          acceptedSource: {
            ...incoming,
            agentNames: nextNames,
            ...(declined.size && { declinedConversions: [...declined] }),
            ...(current.acceptedSource?.omittedAgents && {
              omittedAgents: [...omittedAgents],
            }),
          },
        })
        .where(eq(stack.id, p.id));
    for (const names of Object.values(requests))
      for (const missing of names)
        skipped.push(missing + ": No longer available.");
    if (pluginFilesChanged) applied.push("Updated plugin files");
    if (applied.length) skipped.push(...archive.pluginNotes);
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
