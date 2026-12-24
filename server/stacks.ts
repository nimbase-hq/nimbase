import { heldNotice, runningGroups } from "../shared/skills.js";
import {
  storedSummaryFiles,
  pluginSummary,
  dependencyNames,
  pluginBundle,
  runningCode,
  storedMemberFiles,
  replacePluginFiles,
  storedPluginSummary,
} from "./plugin-files.js";
import { z } from "zod";
import { eq, and, inArray, count, sql } from "drizzle-orm";
import {
  detail,
  access,
  skillPermission,
  skillSummaries,
  needsPaths,
  readNeeds,
  stackStatus,
  stackCreatorCanEdit,
  lockWorkspace,
  requireEdit,
  requireWritable,
  requireLocal,
  SkillError,
  type Access,
  type Db,
} from "./skills.js";
import { githubLink } from "./public-import.js";
import * as api from "../shared/skills.js";
import {
  stack,
  stackSkill,
  stackState,
  githubRepo,
  marketplace,
  stackGrant,
  skillVersion,
  skillVersionFile,
  blob,
  skill,
  user,
} from "./db/schema.js";
export function readSyncReport(value: string | null | undefined) {
  try {
    return api.repoSyncReport.parse(JSON.parse(value ?? "null"));
  } catch {
    return { problems: [], warnings: [] };
  }
}
export async function resolvePlugins(
  tx: Db,
  a: Access,
  names: string[],
): Promise<z.infer<typeof api.requiredPlugin>[]> {
  if (!names.length) return [];
  const policy = await access(tx, a, stack);
  const rows = await tx
    .select({ name: stack.name })
    .from(stack)
    .where(
      and(
        policy.scope,
        inArray(
          sql`lower(${stack.name})`,
          names.map((name) => name.toLowerCase()),
        ),
      ),
    );
  return names.map((name) => {
    const match = rows.find(
      (row) => row.name.toLowerCase() === name.toLowerCase(),
    );
    return match ? { name, stack: match.name } : { name };
  });
}
async function needFiles(
  tx: Db,
  a: Access,
  skills: { name: string; version: number }[],
) {
  const rows = await tx
    .select({
      name: skill.name,
      path: skillVersionFile.path,
      content: blob.content,
    })
    .from(skill)
    .innerJoin(skillVersion, eq(skillVersion.skillId, skill.id))
    .innerJoin(
      skillVersionFile,
      eq(skillVersionFile.versionId, skillVersion.id),
    )
    .innerJoin(
      blob,
      and(eq(blob.hash, skillVersionFile.blobHash), eq(blob.binary, false)),
    )
    .where(
      and(
        eq(skill.workspaceId, a.workspaceId),
        inArray(skillVersionFile.path, needsPaths),
        sql`(${skill.name}, ${skillVersion.number}) in (select name, version from jsonb_to_recordset(${JSON.stringify(skills.map(({ name, version }) => ({ name, version })))}::jsonb) as requested(name text, version integer))`,
      ),
    );
  const byName = new Map<string, typeof rows>();
  for (const row of rows)
    byName.set(row.name, [...(byName.get(row.name) ?? []), row]);
  return byName;
}
export async function commandOnlySkills(
  tx: Db,
  a: Access,
  skills: { name: string; version: number }[],
) {
  if (!skills.length) return new Set<string>();
  const files = await needFiles(tx, a, skills);
  return new Set(
    [...files]
      .filter(([, entries]) => readNeeds(entries).some((n) => n.cli && !n.mcp))
      .map(([name]) => name),
  );
}
export async function stackNeeds(
  tx: Db,
  a: Access,
  skills: { name: string; version: number }[],
) {
  if (!skills.length) return [];
  const byName = await needFiles(tx, a, skills);
  const combined = new Map<string, z.infer<typeof api.stackNeed>>();
  for (const member of skills) {
    for (const need of readNeeds(byName.get(member.name) ?? [])) {
      const key = need.name.toLowerCase();
      const item = combined.get(key) ?? {
        name: need.name,
        usedBy: [] as string[],
      };
      if (!item.mcp && need.mcp) item.mcp = need.mcp;
      if (!item.cli && need.cli) item.cli = need.cli;
      item.usedBy.push(member.name);
      combined.set(key, item);
    }
  }
  return [...combined.values()].sort(
    (a, b) => b.usedBy.length - a.usedBy.length || a.name.localeCompare(b.name),
  );
}
export async function stackDetail(
  tx: Db,
  a: Access,
  p: Awaited<ReturnType<typeof skillPermission>>,
) {
  const [{ row, ...status }] = await tx
    .select({
      row: stack,
      creator: user.name,
      ...stackStatus(a),
      published: sql<boolean>`exists(select 1 from ${marketplace} join ${stackGrant}
        on ${stackGrant.subjectId} = ${marketplace.workspaceId}
        where ${stackGrant.kind} = 'workspace' and ${stackGrant.stackId} = ${stack.id}
        and ${marketplace.enabled} and ${marketplace.workspaceId} = ${stack.workspaceId})`,
    })
    .from(stack)
    .leftJoin(user, eq(user.id, stack.createdBy))
    .where(eq(stack.id, p.id));
  const names = await stackMembers(tx, p.id);
  const summaries = new Map(
    (
      await skillSummaries(
        tx,
        a,
        false,
        false,
        names.map((s) => s.name),
        false,
        undefined,
        "hide",
        true,
      )
    ).map((s) => [s.name, s]),
  );
  const skills = names.flatMap((s) => summaries.get(s.name) ?? []);
  const roots = await storedSummaryFiles(tx, p.id);
  const members = await storedMemberFiles(
    tx,
    p.id,
    false,
    skills.map((s) => s.name),
  );
  const pluginFiles = pluginSummary([...roots, ...members]);
  if (skills.some((s) => s.kind && s.kind !== "skill")) {
    const policy = await access(tx, a);
    const visible = new Set(skills.map((s) => s.name));
    const [root] = await pluginBundle(
      tx,
      row,
      await Promise.all(
        names
          .filter((m) => visible.has(m.name))
          .map(async (m) => ({
            ...(await detail(tx, policy, m.name, undefined, false, true)),
            folder: m.folder,
          })),
      ),
    );
    const { summary, description, fingerprint } = runningCode([
      ...root.files,
      ...(root.attachments ?? []),
      ...members,
    ]);
    pluginFiles.running = { summary, description, fingerprint };
  }
  const held =
    row.heldFingerprint &&
    z
      .union([
        z.array(z.string()).transform((changes) => ({ changes })),
        z.object({
          changes: z.array(z.string()),
          summary: runningGroups.optional(),
          groups: z.array(
            z.object({ label: z.string(), changes: z.array(z.string()) }),
          ),
        }),
      ])
      .parse(JSON.parse(row.heldChanges ?? "[]"));
  return {
    ...status,
    allowedBy: row.allowedBy
      ? (
          await tx
            .select({ name: user.name })
            .from(user)
            .where(eq(user.id, row.allowedBy))
        )[0]?.name
      : undefined,
    allowedAt: row.allowedAt,
    held:
      held && row.heldFingerprint
        ? {
            fingerprint: row.heldFingerprint,
            ...held,
          }
        : undefined,
    pluginFiles,
    name: row.name,
    description: row.description,
    connection: row.repoId
      ? {
          id: row.repoId,
          syncedAt: row.syncedAt,
          problems: readSyncReport(row.problems).problems,
        }
      : undefined,
    origin: row.originUrl
      ? {
          url: row.originUrl,
          repo: githubLink(row.originUrl).repo,
          folder: githubLink(row.originUrl).folder,
          sha: row.originSha,
          version: row.originVersion ?? undefined,
        }
      : undefined,
    level: p.level,
    canDelete: p.canDelete,
    skills,
    requires: await resolvePlugins(tx, a, dependencyNames(roots)),
    needs: await stackNeeds(tx, a, skills),
  };
}
export const stackInput = api.createSkill.pick({
  name: true,
  description: true,
});
export async function createStack(
  tx: Db,
  a: Access,
  input: z.infer<typeof stackInput> &
    Partial<
      Pick<
        typeof stack.$inferInsert,
        "originUrl" | "originSha" | "originVersion"
      >
    >,
) {
  await access(tx, a, stack);
  const [row] = await tx
    .insert(stack)
    .values({ ...input, workspaceId: a.workspaceId, createdBy: a.userId })
    .onConflictDoNothing()
    .returning({
      id: stack.id,
      name: stack.name,
      description: stack.description,
    });
  if (!row) throw new SkillError(409, "Choose another stack name.");
  return row;
}
export function listStacks(db: Db, a: Access, includeConnection = false) {
  return db.transaction(
    async (tx) => {
      const p = await access(tx, a, stack);
      const visible = await access(tx, a);
      const visibleCount = (
        kind?: z.infer<typeof api.itemKind>,
        names = false,
      ) =>
        tx
          .select({
            total: names ? sql<string[]>`array_agg(${skill.name})` : count(),
          })
          .from(stackSkill)
          .innerJoin(skill, eq(skill.id, stackSkill.skillId))
          .where(
            and(
              eq(stackSkill.stackId, stack.id),
              sql`${skill.state} <> 'archived'`,
              visible.scope,
              kind ? eq(skill.kind, kind) : undefined,
            ),
          );
      const rows = await tx
        .select({
          id: stack.id,
          held: stack.heldChanges,
          name: stack.name,
          description: stack.description,
          level: p.fields.access,
          ...stackStatus(a),
          createdByMe: p.fields.createdByMe,
          creator: user.name,
          originUrl: stack.originUrl,
          ...(includeConnection
            ? {
                skillNames: sql<
                  string[]
                >`coalesce((${visibleCount("skill", true)}),array[]::text[])`,
                connected: sql<boolean>`${stack.repoId} is not null`,
                agentNames: sql<
                  string[]
                >`coalesce((${visibleCount("agent", true)}),array[]::text[])`,
                serverNames: sql<
                  string[]
                >`coalesce((${visibleCount("mcp", true)}),array[]::text[])`,
              }
            : {}),
          skillCount: sql<number>`(${visibleCount()})`.mapWith(Number),
        })
        .from(stack)
        .leftJoin(user, eq(user.id, stack.createdBy))
        .where(p.scope)
        .orderBy(stack.name);
      return Promise.all(
        rows.map(
          async ({
            id,
            held,
            agentNames,
            serverNames,
            skillNames,
            ...row
          }) => ({
            ...row,
            ...(includeConnection
              ? {
                  mcpCount: serverNames?.length ?? 0,
                  agentCount: agentNames?.length ?? 0,
                  runs: (
                    await storedPluginSummary(
                      tx,
                      id,
                      serverNames,
                      agentNames,
                      skillNames,
                    )
                  ).running.description,
                  held: held ? heldNotice(JSON.parse(held).groups) : undefined,
                }
              : {}),
          }),
        ),
      );
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}
export function setStackOn(db: Db, a: Access, name: string, on: boolean) {
  return db.transaction(async (tx) => {
    await lockWorkspace(tx, a.workspaceId);
    const p = await skillPermission(tx, a, name, stack);
    await tx
      .insert(stackState)
      .values({ stackId: p.id, userId: a.userId, on })
      .onConflictDoUpdate({
        target: [stackState.stackId, stackState.userId],
        set: { on },
      });
    return { on, isNew: false };
  });
}
export async function localStack(tx: Db, id: string) {
  if (
    (
      await tx
        .select({ repoId: stack.repoId })
        .from(stack)
        .where(eq(stack.id, id))
    )[0]?.repoId
  )
    throw new SkillError(403, "Edited in GitHub.");
}
export async function deleteResource(
  tx: Db,
  resource: typeof stack | typeof skill,
  p: Awaited<ReturnType<typeof skillPermission>>,
) {
  if (resource === skill) {
    const [row] = await tx.select().from(skill).where(eq(skill.id, p.id));
    if (row?.repoId && row.treeSha === "" && row.repoConflict) {
      await requireLocal(tx, p.id);
      await tx
        .update(githubRepo)
        .set({ dirty: true })
        .where(eq(githubRepo.id, row.repoId));
    } else await requireLocal(tx, p.id, true);
  }
  if (!p.canDelete)
    throw new SkillError(
      403,
      "Only the creator or an admin can delete this " +
        (resource === skill ? "skill" : "stack") +
        ".",
    );
  if (resource === stack) await replacePluginFiles(tx, p.id, []);
  await tx.delete(resource).where(eq(resource.id, p.id));
}
export async function replaceStack(
  tx: Db,
  a: Access,
  id: string,
  description?: string,
  skills?: string[],
) {
  if (description)
    await tx.update(stack).set({ description }).where(eq(stack.id, id));
  if (skills) {
    if (new Set(skills).size !== skills.length)
      throw new SkillError(400, "Choose each skill once.");
    const ids = [];
    for (const name of skills) ids.push(await editableSkillId(tx, a, name));
    const previous = await stackMembers(tx, id);
    const policy = await access(tx, a);
    const visible = new Set(
      (await stackMembers(tx, id, false, policy.scope)).map(
        (member) => member.skillId,
      ),
    );
    for (const [position, member] of previous.entries())
      if (
        (member.state === "archived" || !visible.has(member.skillId)) &&
        !ids.includes(member.skillId)
      )
        ids.splice(position, 0, member.skillId);
    await writeStackMembers(tx, id, ids, previous);
  }
}
export async function editableStack(db: Db, a: Access, name: string) {
  const p = await skillPermission(db, a, name, stack);
  await localStack(db, p.id);
  requireEdit(p.level, p);
  return p;
}
export async function stackMembers(
  db: Db,
  id: string,
  publish = false,
  scope?: ReturnType<typeof sql>,
) {
  return db
    .select({
      name: skill.name,
      kind: skill.kind,
      skillId: skill.id,
      folder: stackSkill.folder,
      state: skill.state,
    })
    .from(stackSkill)
    .innerJoin(skill, eq(skill.id, stackSkill.skillId))
    .innerJoin(stack, eq(stack.id, stackSkill.stackId))
    .where(
      and(
        eq(stackSkill.stackId, id),
        publish ? sql`${skill.state} <> 'archived'` : undefined,
        publish ? stackCreatorCanEdit : undefined,
        scope,
      ),
    )
    .orderBy(stackSkill.position);
}
export async function appendSkill(db: Db, a: Access, id: string, name: string) {
  const members = await stackMembers(db, id);
  const existing = members.find((m) => m.name === name);
  const permission = await skillPermission(db, a, name).catch((e) => {
    if (e instanceof SkillError && e.status === 404)
      throw new SkillError(
        404,
        "Skill " + name + " not found. Call find_skills to choose a skill.",
      );
    throw e;
  });
  if (existing) {
    requireWritable(existing);
    return false;
  }
  requireEdit(permission.level, permission);
  const skillId = permission.id;
  await db.insert(stackSkill).values({
    stackId: id,
    skillId,
    position: sql`(select coalesce(max(position),-1)+1 from ${stackSkill} where ${stackSkill.stackId}=${id})`,
  });
  return true;
}
export async function saveIntoStack<T>(
  db: Db,
  a: Access,
  name: string,
  stackName: string | undefined,
  save: (tx: Db) => Promise<T>,
) {
  if (!stackName) return { saved: await save(db), added: false };
  return db.transaction(async (tx) => {
    await lockWorkspace(tx, a.workspaceId);
    const p = await editableStack(tx, a, stackName);
    const saved = await save(tx);
    return { saved, added: await appendSkill(tx, a, p.id, name) };
  });
}

async function editableSkillId(db: Db, a: Access, name: string) {
  const p = await skillPermission(db, a, name);
  requireEdit(p.level, p);
  return p.id;
}
export async function writeStackMembers(
  db: Db,
  id: string,
  ids: string[],
  members?: Awaited<ReturnType<typeof stackMembers>>,
) {
  const previous = members ?? (await stackMembers(db, id));
  await db.delete(stackSkill).where(eq(stackSkill.stackId, id));
  if (ids.length)
    await db.insert(stackSkill).values(
      ids.map((skillId, position) => ({
        stackId: id,
        skillId,
        position,
        folder: previous.find((m) => m.skillId === skillId)?.folder,
      })),
    );
}
