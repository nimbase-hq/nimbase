import {
  itemInput,
  itemFile,
  agentMetadata,
  serverDocument,
} from "../shared/item-document.js";
import { released, publishedDescription } from "./release.js";
import { scanVersion } from "./security.js";
import { blobStore, storageLimits } from "./blob-store.js";
import { environmentFile, limitMessage } from "../shared/file-limits.js";
import { codexNeeds, needsPath, renderNeeds } from "../shared/import-needs.js";
export { needsPath, needsPaths, renderNeeds } from "../shared/import-needs.js";
import { randomBytes, createHash } from "node:crypto";
import { and, eq, desc, sql, inArray } from "drizzle-orm";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { parse } from "yaml";
import {
  editDocument,
  header,
  importDocument,
} from "../shared/skill-document.js";
export { header };
import { z } from "zod";
import * as api from "../shared/skills.js";
import {
  skillUse,
  githubRepo,
  membership,
  workspace,
  skillGrant,
  stackGrant,
  stackState,
  stack,
  stackSkill,
  team,
  teamMember,
  skill,
  skillVersion as version,
  skillVersionFile as entry,
  blob,
  user,
} from "./db/schema.js";
export type Db = PgDatabase<PgQueryResultHKT>;
type File = z.infer<typeof api.file>;
export class SkillError extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 409 | 413 | 429 | 502 | 503,
    message: string,
  ) {
    super(message);
  }
}
export type Access = { userId: string; workspaceId: string };
export async function access(
  db: Db,
  a: Access,
  resource: typeof skill | typeof stack = skill,
) {
  const [member] = await db
    .select()
    .from(membership)
    .where(
      and(
        eq(membership.userId, a.userId),
        eq(membership.workspaceId, a.workspaceId),
      ),
    );
  if (!member) throw new SkillError(403, "Join a workspace first.");
  return permissionPolicy(a, resource, member.role === "admin");
}
const matching = (
  g: typeof skillGrant | typeof stackGrant,
  subject: string | typeof stack.createdBy,
) => sql`(${g.kind} = 'workspace' or (${g.kind}='user' and ${g.subjectId}=${subject}) or
  (${g.kind}='team' and ${g.subjectId} in (select ${teamMember.teamId} from ${teamMember} where ${teamMember.userId}=${subject})))`;
export const stackCreatorCanEdit = sql`exists(select 1 from ${membership} where ${membership.userId}=${stack.createdBy} and ${membership.workspaceId}=${skill.workspaceId} and
    (${membership.role}='admin' or ${skill.createdBy}=${stack.createdBy} or exists(select 1 from ${skillGrant} where ${skillGrant.skillId}=${skill.id} and ${skillGrant.level}='edit' and ${matching(skillGrant, stack.createdBy)})))`;

export function stackStatus(a: Access) {
  const state = sql`from ${stackState} where ${stackState.stackId}=${stack.id} and ${stackState.userId}=${a.userId}`;
  const grants = sql`from ${stackGrant} where ${stackGrant.stackId}=${stack.id} and ${matching(stackGrant, a.userId)}`;
  const owner = sql<boolean>`coalesce(${stack.createdBy}=${a.userId},false)`;
  return {
    on: sql<boolean>`coalesce((select ${stackState.on} ${state}), ${stack.defaultOn} or ${owner})`,
    isNew: sql<boolean>`not ${stack.defaultOn} and not ${owner} and not exists(select 1 ${state}) and exists(select 1 ${grants})`,
    sharedBy: sql<
      string | null
    >`case when not ${owner} then (select ${user.name} from ${stackGrant} join ${user} on ${user.id}=${stackGrant.sharedBy} where ${stackGrant.stackId}=${stack.id} and ${matching(stackGrant, a.userId)} order by ${stackGrant.kind}, ${stackGrant.subjectId} limit 1) end`,
  };
}

function permissionPolicy(
  a: Access,
  resource: typeof skill | typeof stack,
  admin: boolean,
) {
  const owner = sql<boolean>`coalesce(${resource.createdBy} = ${a.userId},false)`;
  const grants =
    resource === stack
      ? sql`select ${stackGrant.level} from ${stackGrant} where ${stackGrant.stackId}=${stack.id} and ${matching(stackGrant, a.userId)}`
      : sql`select ${skillGrant.level} from ${skillGrant} where ${skillGrant.skillId}=${skill.id} and ${matching(skillGrant, a.userId)}
    union all select ${stackGrant.level} from ${stackGrant} join ${stackSkill} on ${stackSkill.stackId}=${stackGrant.stackId} join ${stack} on ${stack.id}=${stackSkill.stackId} where ${stackSkill.skillId}=${skill.id} and ${stackCreatorCanEdit} and ${matching(stackGrant, a.userId)}`;
  const matches = sql`from (${grants}) as matched(level)`;
  const canDelete = sql<boolean>`(${owner} or ${admin})`;
  const level = sql<
    "edit" | "use"
  >`case when ${canDelete} or exists(select 1 ${matches} where matched.level='edit') then 'edit' else 'use' end`;
  const scope = and(
    eq(resource.workspaceId, a.workspaceId),
    sql`(${canDelete} or exists(select 1 ${matches}))`,
  )!;
  const stacks = sql`from ${stackSkill} join ${stack} on ${stack.id}=${stackSkill.stackId} where ${stackSkill.skillId}=${skill.id} and ${stack.workspaceId}=${a.workspaceId} and (${admin} or ${stack.createdBy}=${a.userId} or exists(select 1 from ${stackGrant} where ${stackGrant.stackId}=${stack.id} and ${matching(stackGrant, a.userId)}))`;
  const enabled = stackStatus(a).on;
  const reachesAgents = sql<boolean>`((${owner} and not exists(select 1 from ${stackSkill} join ${stack} on ${stack.id}=${stackSkill.stackId} where ${stackSkill.skillId}=${skill.id} and ${stack.repoId} is not null)) or exists(select 1 from ${skillGrant} where ${skillGrant.skillId}=${skill.id} and ${matching(skillGrant, a.userId)}) or exists(select 1 ${stacks} and ${enabled}))`;
  return {
    admin,
    reachesAgents,
    stackNames: sql<
      string[]
    >`(select coalesce(json_agg(${stack.name} order by ${stack.name}),'[]') ${stacks})`,
    offStack: sql<
      string | null
    >`case when not ${reachesAgents} then (select ${stack.name} ${stacks} and not ${enabled} order by ${stack.name} limit 1) end`,
    scope,
    canDelete,
    sharedWithMe: sql<boolean>`(not (${owner}) and exists(select 1 ${matches}))`,
    fields: {
      access: level,
      createdByMe: owner,
      sharedWith: sql<{
        link: boolean;
        workspace: boolean;
        teams: number;
        people: number;
      }>`(select json_build_object('link', ${skill.link} is not null and (select ${workspace.publicLinks} from ${workspace} where ${workspace.id}=${skill.workspaceId}),'workspace',count(*) filter(where kind='workspace')>0,'teams',count(*) filter(where kind='team'),'people',count(*) filter(where kind='user')) from ${skillGrant} where ${skillGrant.skillId}=${skill.id})`,
    },
  };
}
type Policy = Awaited<ReturnType<typeof access>>;
export async function lockWorkspace(db: Db, id: string) {
  await db
    .select({ id: workspace.id })
    .from(workspace)
    .where(eq(workspace.id, id))
    .for("update");
}
export async function skillPermission(
  db: Db,
  a: Access,
  name: string,
  resource: typeof skill | typeof stack = skill,
  agent = false,
  includeArchived = false,
) {
  const p = await access(db, a, resource);
  const [row] = await db
    .select({
      id: resource.id,
      name: resource.name,
      kind: resource === skill ? skill.kind : sql<null>`null`,
      state: resource === skill ? skill.state : sql<null>`null`,
      level: p.fields.access,
      canDelete: p.canDelete,
    })
    .from(resource)
    .where(
      and(
        p.scope,
        eq(resource.name, name),
        agent && !includeArchived && resource === skill
          ? sql`${skill.state} <> 'archived'`
          : undefined,
        agent ? p.reachesAgents : undefined,
      ),
    );
  if (!row)
    throw new SkillError(
      404,
      resource === stack ? "Stack not found." : "Skill not found.",
    );
  if (agent && row.kind) requireSkill(name, row.kind);
  return { ...row, canChangeAccess: row.level === "edit" };
}
export async function skillAccessRoutes(db: Db, a: Access, id: string) {
  const grants = await db
    .select({ kind: skillGrant.kind, team: team.name })
    .from(skillGrant)
    .leftJoin(
      team,
      and(eq(skillGrant.kind, "team"), eq(team.id, skillGrant.subjectId)),
    )
    .where(and(eq(skillGrant.skillId, id), matching(skillGrant, a.userId)))
    .orderBy(team.name);
  const stacks = await db
    .select({ name: stack.name, on: stackStatus(a).on })
    .from(stackSkill)
    .innerJoin(skill, eq(skill.id, stackSkill.skillId))
    .innerJoin(stack, eq(stack.id, stackSkill.stackId))
    .where(
      and(
        eq(skill.id, id),
        stackCreatorCanEdit,
        sql`(${stack.createdBy}=${a.userId} or exists(select 1 from ${stackGrant} where ${stackGrant.stackId}=${stack.id} and ${matching(stackGrant, a.userId)}))`,
      ),
    )
    .orderBy(stack.name);
  return { grants, stacks };
}
export async function requireLocal(db: Db, skillId: string, strict = false) {
  const [repo] = await db
    .select({ name: githubRepo.fullName, writeBack: githubRepo.writeBack })
    .from(skill)
    .innerJoin(githubRepo, eq(skill.repoId, githubRepo.id))
    .where(eq(skill.id, skillId));
  if (repo && (strict || !repo.writeBack))
    throw new SkillError(
      409,
      "This skill lives in GitHub. Change it in " +
        repo.name +
        "." +
        (strict ? "" : " An admin can enable two-way sync for this repo."),
    );
}
export function archivedMessage(name: string) {
  return name + " is archived. Restore it first.";
}
export function requireWritable(row: { name: string; state?: string | null }) {
  if (row.state === "archived")
    throw new SkillError(409, archivedMessage(row.name));
}
export function requireEdit(
  level: "edit" | "use",
  row?: { name: string; state?: string | null },
) {
  if (row) requireWritable(row);
  if (level !== "edit")
    throw new SkillError(403, "You can use this skill but not edit it.");
}
function document(
  name: string,
  description: string,
  instructions: string,
  previous = "",
): File {
  try {
    return {
      path: "SKILL.md",
      content: editDocument(previous, name, description, instructions),
    };
  } catch (error) {
    throw new SkillError(400, (error as Error).message);
  }
}
export function importedMetadata(files: File[], ...fallback: string[]) {
  try {
    return importDocument(files, ...fallback);
  } catch (error) {
    throw new SkillError(400, (error as Error).message);
  }
}
const needsFile = z.strictObject({ needs: api.needs });
function skillNeeds(files: File[]) {
  const file = files.find((f) => f.path === needsPath);
  if (!file) return codexNeeds(files);
  let value: unknown;
  try {
    value = JSON.parse(file.content);
  } catch {
    throw new SkillError(400, "Fix nimbase.json: use valid JSON.");
  }
  const parsed = needsFile.safeParse(value);
  if (!parsed.success)
    throw new SkillError(
      400,
      "Fix nimbase.json: " + parsed.error.issues[0].message,
    );
  return parsed.data.needs;
}
export function readNeeds(files: File[]) {
  try {
    return skillNeeds(files);
  } catch {
    return [];
  }
}
function writeItem(input: z.infer<typeof itemInput>, previous?: string) {
  try {
    return itemFile(input, previous);
  } catch (error) {
    throw new SkillError(400, (error as Error).message);
  }
}
function validateItem(kind: "agent" | "mcp", name: string, files: File[]) {
  const file = files[0];
  if (
    files.length !== 1 ||
    file.path !== (kind === "agent" ? "AGENT.md" : "server.json")
  )
    throw new SkillError(400, "Unexpected item files.");
  if (
    file.content.includes("\0") ||
    Buffer.from(file.content).toString() !== file.content
  )
    throw new SkillError(400, "Use UTF-8 text without null characters.");
  if (Buffer.byteLength(file.content) > storageLimits.text)
    throw new SkillError(400, limitMessage("text", storageLimits));
  const fields =
    kind === "agent"
      ? agentMetadata(file.content)
      : serverDocument(file.content);
  if ("name" in fields && fields.name !== name)
    throw new SkillError(400, "Item name does not match.");
  return { name, description: fields.description };
}
export function validate(
  name: string,
  files: File[],
  imported = false,
  attachments: api.Attachment[] = [],
  limits = storageLimits,
) {
  const normalized = imported ? importedMetadata(files, name) : undefined;
  if (files.length + attachments.length > limits.files)
    throw new SkillError(400, limitMessage("files", limits));
  let total = 0;
  const paths = new Set<string>();
  for (const file of [...files, ...attachments]) {
    const { path } = file;
    const content = "content" in file ? file.content : "";
    if (
      !path ||
      path.includes("\\") ||
      /^[A-Za-z]:/.test(path) ||
      path.split("/").some((p) => !p || p === ".." || p === ".") ||
      paths.has(path)
    )
      throw new SkillError(
        400,
        "Use distinct relative file paths without dot segments.",
      );
    if (environmentFile(path))
      throw new SkillError(400, "Environment files are not allowed.");
    paths.add(path);
    if (
      [path, content].some(
        (s) => s.includes("\0") || Buffer.from(s).toString() !== s,
      )
    )
      throw new SkillError(400, "Use UTF-8 text without null characters.");
    const size = "size" in file ? file.size : Buffer.byteLength(content);
    if ("size" in file && size > limits.attachment)
      throw new SkillError(413, limitMessage("attachment", limits));
    total += size;
    if (total > limits.total)
      throw new SkillError(413, limitMessage("total", limits));
    if ("content" in file && size > limits.text)
      throw new SkillError(400, limitMessage("text", limits));
  }

  skillNeeds(files);
  const fields = normalized ?? skillMetadata(files);
  if (fields.name !== name)
    throw new SkillError(400, "Match the front matter name to the skill name.");
  return { name: fields.name, description: fields.description };
}
export function skillMetadata(files: File[]) {
  const content = files.find((f) => f.path === "SKILL.md")?.content;
  const match = content && header.exec(content);
  if (!match || match.index !== 0)
    throw new SkillError(400, "Start SKILL.md with YAML front matter.");
  if (Buffer.byteLength(match[1]) > 8192)
    throw new SkillError(400, "Keep front matter within 8 KB.");
  let metadata: unknown;
  try {
    metadata = parse(match[1]);
  } catch {
    throw new SkillError(400, "Fix the YAML in SKILL.md.");
  }
  const fields = api.createSkill
    .pick({ name: true, description: true })
    .safeParse(metadata);
  if (!fields.success)
    throw new SkillError(400, fields.error.issues[0].message);
  return fields.data;
}
function sourceFields<
  T extends {
    writeBack: boolean | null;
    canArchive: boolean;
    needsReview: boolean;
    prUrl: string | null;
    repoName: string | null;
    branch: string | null;
    folder: string | null;
  },
>(row: T) {
  const {
    repoName,
    writeBack,
    canArchive,
    needsReview,
    prUrl,
    branch,
    folder,
    ...fields
  } = row;
  return repoName && branch && folder !== null
    ? {
        ...fields,
        source: {
          fullName: repoName,
          writeBack: !!writeBack,
          ...(canArchive ? { canArchive: true } : {}),
          needsReview,
          prUrl,
          branch,
          folder,
          url:
            "https://github.com/" +
            repoName +
            "/tree/" +
            [branch, ...folder.split("/")].map(encodeURIComponent).join("/"),
        },
      }
    : fields;
}
const columns = {
  kind: skill.kind,
  state: skill.state,
  reason: skill.reason,

  stateChangedBy: sql<
    string | null
  >`(select u.name from "user" u where u.id=${skill.stateChangedBy})`,
  stateChangedAt: sql<string | null>`${skill.stateChangedAt}`.mapWith((value) =>
    new Date(value).toISOString(),
  ),
  originUrl: skill.originUrl,
  originSha: skill.originSha,
  repoName: githubRepo.fullName,
  writeBack: githubRepo.writeBack,
  canArchive: sql<boolean>`(${skill.treeSha}='' and ${skill.repoConflict} and ${githubRepo.writeBack})`,
  needsReview: skill.repoConflict,
  prUrl: githubRepo.prUrl,
  branch: githubRepo.defaultBranch,
  folder: skill.folder,
  name: skill.name,
  description: publishedDescription,
  version: version.number,
  semver: version.version,
  message: version.message,
  createdAt: version.createdAt,
  authorName: sql<string>`coalesce(${version.commitAuthor},${user.name})`,
  authorAgent: version.authorAgent,
  id: version.id,
};
function latest(
  db: Db,
  p: Policy,
  start?: string,
  list = false,
  skillsOnly = false,
  published = skillsOnly,
) {
  return db
    .selectDistinctOn([skill.name], {
      ...columns,
      ...(!list ? { review: version.review, findings: version.findings } : {}),
      replacement: sql<
        string | null
      >`(select r.name from skill r where r.id=${skill.replacementId} and r.state <> 'archived' ${skillsOnly ? sql`and r.kind='skill'` : sql``} and r.id in (select ${skill.id} from ${skill} where ${p.scope}))`,
      stacks: p.stackNames,
      ...(list
        ? {
            sharedWithMe: p.sharedWithMe,
          }
        : {}),
      skillId: skill.id,
      ...(start
        ? {
            uses: sql<number>`(select count(*)::int from ${skillUse} where ${skillUse.skillId}=${skill.id} and ${skillUse.createdAt} >= ${start})`,
            lastUsed: sql<
              string | null
            >`(select max(${skillUse.createdAt}) from ${skillUse} where ${skillUse.skillId}=${skill.id})`.mapWith(
              (value: string | Date) => new Date(value).toISOString(),
            ),
          }
        : {}),
      ...p.fields,
      reachesAgents: p.reachesAgents,
      offStack: p.offStack,
    })
    .from(skill)
    .leftJoin(githubRepo, eq(skill.repoId, githubRepo.id))
    .innerJoin(
      version,
      and(
        eq(skill.id, version.skillId),
        published ? released : sql`(${released} or ${p.fields.access}='edit')`,
      ),
    )
    .leftJoin(user, eq(user.id, version.authorUserId));
}
export async function detail(
  db: Db,
  p: Policy,
  name: string,
  start?: string,
  skillsOnly = false,
  published = skillsOnly,
) {
  const live = await versionDetail(db, p, name, start, skillsOnly, published);
  return { ...live, needs: readNeeds(live.files) };
}
async function versionDetail(
  db: Db,
  p: Policy,
  name: string,
  start?: string,
  skillsOnly = false,
  published = skillsOnly,
) {
  const [row] = await latest(db, p, start, false, skillsOnly, published)
    .where(and(p.scope, eq(skill.name, name)))
    .orderBy(skill.name, desc(version.number));
  if (!row) throw new SkillError(404, "Skill not found.");
  if (skillsOnly) requireSkill(name, row.kind);
  const { id, createdAt, originUrl, originSha, review, findings, ...rest } =
    sourceFields(row);
  const origin =
    originUrl && originSha
      ? {
          url: originUrl,
          repo: new URL(originUrl).pathname.split("/").slice(1, 3).join("/"),
          sha: originSha.slice(0, 7),
        }
      : undefined;
  const files = await versionFiles(db, id);
  const instructions =
    files
      .find((f) => f.path === (row.kind === "agent" ? "AGENT.md" : "SKILL.md"))
      ?.content.replace(header, "") ?? "";
  return {
    ...rest,
    ...(review && findings ? { scan: { status: review, findings } } : {}),
    origin,
    attachments: await versionAttachments(db, id),
    instructions,
    createdAt: createdAt.toISOString(),
    files,
  };
}
export async function versionAttachments(db: Db, id: string) {
  return (
    await db
      .select({
        executable: entry.executable,
        modeKnown: entry.modeKnown,
        path: entry.path,
        hash: blob.hash,
        size: blob.size,
      })
      .from(entry)
      .innerJoin(blob, eq(blob.hash, entry.blobHash))
      .where(and(eq(entry.versionId, id), eq(blob.binary, true)))
      .orderBy(entry.path)
  ).map(({ executable, modeKnown, ...file }) => ({
    ...file,
    ...(modeKnown ? { executable } : {}),
  }));
}
export async function versionFiles(db: Db, id: string) {
  return (
    await db
      .select({
        executable: entry.executable,
        modeKnown: entry.modeKnown,
        path: entry.path,
        content: blob.content,
      })
      .from(entry)
      .innerJoin(blob, eq(blob.hash, entry.blobHash))
      .where(and(eq(entry.versionId, id), eq(blob.binary, false)))
      .orderBy(entry.path)
  ).map(({ executable, modeKnown, ...file }) => ({
    ...file,
    ...(modeKnown ? { executable } : {}),
  }));
}
export function requireSkill(name: string, kind: "skill" | "agent" | "mcp") {
  if (kind !== "skill")
    throw new SkillError(
      404,
      name +
        " is " +
        (kind === "agent" ? "a subagent" : "an MCP server") +
        ". Open it in the web app.",
    );
}
export async function readSkill(
  db: Db,
  a: Access,
  name: string,
  agent: boolean | "connector" | "inspect" | "download" = false,
  days?: number,
) {
  return db.transaction(
    async (tx) => {
      const policy = await access(tx, a);
      const start = days ? windowStart(days) : undefined;
      const result = await detail(
        tx,
        policy,
        name,
        start,
        !!agent && agent !== "download",
        !!agent,
      );
      if (
        agent &&
        agent !== "inspect" &&
        agent !== "download" &&
        result.state === "archived"
      )
        throw new SkillError(409, name + " is archived.");
      if (
        agent &&
        agent !== "inspect" &&
        agent !== "download" &&
        !result.reachesAgents
      )
        throw new SkillError(
          result.offStack ? 403 : 404,
          result.offStack
            ? agent === "connector"
              ? name +
                " is in the " +
                result.offStack +
                " stack, which is off for this person. Tell them. Turn it on with set_stack_on only if they agree, or tell them you did."
              : "Turn on " + result.offStack + " to use this skill."
            : "Skill not found.",
        );
      if (!start || result.kind !== "skill") return result;
      const groups = await breakdown(
        tx,
        a,
        policy.admin,
        and(
          eq(skillUse.skillId, result.skillId),
          sql`${skillUse.createdAt} >= ${start}`,
        )!,
      );
      const { uses, lastUsed, ...fields } = result;
      const people = groups.byPerson;
      if (people && people.length > 3) {
        const others = people.splice(3);
        people.push({
          name: others.length + (others.length === 1 ? " other" : " others"),
          uses: others.reduce((sum, row) => sum + row.uses, 0),
        });
      }
      return { ...fields, usage: { total: uses, lastUsed, ...groups } };
    },
    {
      isolationLevel: "repeatable read",
      accessMode: "read only",
    },
  );
}
export async function listSkills(
  db: Db,
  a: Access,
  mine: boolean,
  shared = false,
  agent: boolean | "catalog" = false,
  archivedOnly = false,
  showArchived = false,
) {
  return db.transaction(
    (tx) =>
      skillSummaries(
        tx,
        a,
        mine,
        shared,
        undefined,
        agent,
        undefined,
        showArchived ? "show" : archivedOnly && !agent ? "only" : "hide",
      ),
    {
      isolationLevel: "repeatable read",
      accessMode: "read only",
    },
  );
}
export async function skillSummaries(
  db: Db,
  a: Access,
  mine: boolean,
  shared: boolean,
  names?: string[],
  agent: boolean | "catalog" = false,
  start = windowStart(30),
  archived: "show" | "only" | "hide" = "hide",
  published = !!agent,
) {
  const p = await access(db, a);
  const rows = await latest(db, p, start, agent !== true, !!agent, published)
    .where(
      and(
        p.scope,
        archived === "only"
          ? eq(skill.state, "archived")
          : archived === "show"
            ? undefined
            : sql`${skill.state} <> 'archived'`,
        agent === true ? p.reachesAgents : undefined,
        agent ? eq(skill.kind, "skill") : undefined,
        names ? inArray(skill.name, names) : undefined,
        shared ? p.sharedWithMe : undefined,
        mine ? eq(skill.createdBy, a.userId) : undefined,
      ),
    )
    .orderBy(skill.name, desc(version.number));
  return rows.map((row) =>
    api.summary.parse({
      ...sourceFields(row),
      createdAt: row.createdAt.toISOString(),
    }),
  );
}
type Save =
  | { kind: "item"; input: z.infer<typeof itemInput>; create: boolean }
  | { kind: "restore"; version: number | string }
  | { kind: "agent"; input: z.infer<typeof api.agentSave> }
  | { kind: "create"; input: z.infer<typeof api.createSkill> }
  | { kind: "update"; input: z.infer<typeof api.updateSkill> }
  | {
      kind: "files";
      itemKind?: "agent" | "skill";
      manifest?: true;
      attachments?: api.Attachment[];
      files: File[];
      message: string;
      bump?: z.infer<typeof api.bump>;
      base?: number;
      createOnly?: boolean;
    };
export function sameFiles(files: File[], previous: File[]) {
  return (
    files.length === previous.length &&
    new Set(files.map((file) => file.path)).size === files.length &&
    files.every((f) =>
      previous.some(
        (old) =>
          old.path === f.path &&
          old.content === f.content &&
          (f.executable === undefined || !!old.executable === !!f.executable),
      ),
    )
  );
}
export async function saveSkill(
  db: Db,
  a: Access,
  name: string,
  change: Save,
  authorAgent: string | null = null,
  onUnchanged?: () => void,
  origin?: {
    repoId: string;
    folder: string;
    treeSha: string;
    commitSha: string;
    commitUrl: string;
    grants?: { kind: "workspace" | "user" | "team"; subjectId: string }[];
    commitAuthor: string;
  },
) {
  return db.transaction(async (tx) => {
    await lockWorkspace(tx, a.workspaceId);
    const store = blobStore(
      tx,
      change.kind === "files" && change.manifest ? a : undefined,
    );
    const policy = origin
      ? permissionPolicy(a, skill, false)
      : await access(tx, a);
    let attachments = change.kind === "files" ? (change.attachments ?? []) : [];
    let files: File[] = [];
    let skillId: string | undefined;
    let number = 1;
    let latest: string | undefined;
    let message = "Create skill";
    const added = [
      ...(change.kind === "agent" || change.kind === "create"
        ? (change.input.files ?? [])
        : []),
    ];
    const deleted = new Set(
      change.kind === "agent" ? change.input.delete_files : [],
    );
    if (change.kind === "agent" && change.input.needs !== undefined) {
      if (added.some((f) => f.path === needsPath) || deleted.has(needsPath))
        throw new SkillError(
          400,
          "Use needs or edit nimbase.json through files and delete_files, not both.",
        );
      if (change.input.needs.length)
        added.push({
          path: needsPath,
          content: renderNeeds(change.input.needs),
        });
      else deleted.add(needsPath);
    }
    function preserveEmptyNeeds(files: File[]) {
      if (
        change.kind === "agent" &&
        change.input.needs?.length === 0 &&
        codexNeeds(files).length
      )
        files.push({ path: needsPath, content: renderNeeds([]) });
    }
    if (change.kind === "create" || change.kind === "agent") {
      if (change.kind === "agent") message = change.input.message;
      const input = api.createSkill.parse(change.input);
      files = [
        document(input.name, input.description, input.instructions),
        ...added,
      ];
      preserveEmptyNeeds(files);
    } else if (change.kind === "files" && change.base === undefined) {
      files = change.files;
      message = change.message.trim();
    }
    if (
      change.kind === "create" ||
      change.kind === "agent" ||
      (change.kind === "files" && change.base === undefined)
    ) {
      const fields =
        change.kind === "files"
          ? change.itemKind === "agent"
            ? { ...validateItem("agent", name, files), kind: "agent" as const }
            : { description: importedMetadata(files, name).description, name }
          : validate(name, files);
      const [created] = await tx
        .insert(skill)
        .values({
          ...fields,
          repoId: origin?.repoId,
          folder: origin?.folder,
          treeSha: origin?.treeSha,
          createdBy: a.userId,
          workspaceId: a.workspaceId,
        })
        .onConflictDoNothing()
        .returning();
      skillId = created?.id;
      if (created && change.kind === "files" && change.itemKind !== "agent")
        validate(name, files, true, attachments, store.limits);
      if (created && origin) {
        const grants = origin.grants ?? [
          { kind: "workspace" as const, subjectId: a.workspaceId },
        ];
        if (grants.length)
          await tx.insert(skillGrant).values(
            grants.map((g) => ({
              ...g,
              skillId: created.id,
              level: "use" as const,
            })),
          );
      }
    }
    if (change.kind === "item" && change.create) {
      files = [writeItem(change.input)];
      const fields = validateItem(change.input.kind, name, files);
      const [created] = await tx
        .insert(skill)
        .values({
          workspaceId: a.workspaceId,
          createdBy: a.userId,
          ...fields,
          kind: change.input.kind,
        })
        .onConflictDoNothing()
        .returning();
      if (!created) throw new SkillError(409, "Choose another name.");
      skillId = created.id;
      message =
        change.input.kind === "agent" ? "Create subagent" : "Create MCP server";
    }
    if (!skillId) {
      const [existing] = await tx
        .select()
        .from(skill)
        .where(and(policy.scope, eq(skill.name, name)))
        .for("update");

      if (
        existing &&
        !(
          change.kind === "files" &&
          change.itemKind === "agent" &&
          existing.kind === "agent"
        ) &&
        change.kind !== "item" &&
        change.kind !== "create" &&
        (change.kind !== "restore" || authorAgent)
      )
        requireSkill(name, existing.kind);
      if (
        existing &&
        change.kind === "item" &&
        existing.kind !== change.input.kind
      )
        throw new SkillError(409, "Item kind does not match.");
      if (existing) requireWritable(existing);
      if (existing && change.kind === "create")
        throw new SkillError(409, "Choose another skill name.");
      if (change.kind === "files" && change.createOnly)
        throw new SkillError(409, "A skill with this name already exists.");
      if (!existing && change.kind === "files" && change.base !== undefined)
        throw new SkillError(409, "The team's copy changed.");
      if (!existing) throw new SkillError(404, "Skill not found.");
      if (!origin) await requireLocal(tx, existing.id);
      else if (
        existing.repoId !== origin.repoId ||
        (origin.grants && existing.folder !== origin.folder)
      )
        throw new SkillError(409, "A skill with this name already exists.");
      else
        await tx
          .update(skill)
          .set({ folder: origin.folder, treeSha: origin.treeSha })
          .where(eq(skill.id, existing.id));
      skillId = existing.id;
      const live = await versionDetail(tx, policy, name);
      attachments =
        change.kind === "files" && change.attachments
          ? change.attachments
          : live.attachments.filter(
              (f) =>
                !deleted.has(f.path) && !added.some((t) => t.path === f.path),
            );
      requireEdit(live.access);
      if (
        change.kind === "files" &&
        change.base !== undefined &&
        change.base !== live.version
      )
        throw new SkillError(409, "The team's copy changed.");
      if (change.kind === "update" || change.kind === "agent") {
        const input = api.updateSkill.parse(change.input);
        const replaced = new Set([
          "SKILL.md",
          ...added.map((file) => file.path),
          ...deleted,
        ]);
        files = [
          document(
            name,
            input.description,
            input.instructions,
            live.files.find((f) => f.path === "SKILL.md")?.content,
          ),
          ...live.files.filter((file) => !replaced.has(file.path)),
          ...added,
        ];
        preserveEmptyNeeds(files);
        message = input.message?.trim() || "Update SKILL.md";
      } else if (change.kind === "item") {
        files = [writeItem(change.input, live.files[0].content)];
        message = change.input.message?.trim() || "Update " + files[0].path;
      } else if (change.kind === "restore") {
        const restored = await historyVersion(
          tx,
          skillId,
          change.version,
          false,
          !!authorAgent,
        );
        ({ files, attachments } = restored);
        message = "Restore v" + restored.semver;
      } else if (change.kind === "files") {
        files = change.files;
        message = change.message.trim();
      } else throw new SkillError(409, "Choose another skill name.");
      const previous = new Map(
        [...live.files, ...live.attachments].map((f) => [f.path, f]),
      );
      const contentHash = (file: { content: string } | { hash: string }) =>
        "hash" in file
          ? file.hash
          : createHash("sha256").update(file.content).digest("hex");
      const byHash = new Map(
        [...previous.values()].map((file) => [contentHash(file), file]),
      );
      const inherit = <
        T extends { path: string; executable?: boolean } & (
          { content: string } | { hash: string }
        ),
      >(
        f: T,
      ) => {
        const old =
          previous.get(f.path) ??
          (change.kind !== "restore" && f.executable === undefined
            ? byHash.get(contentHash(f))
            : undefined);
        return {
          ...f,
          executable:
            old &&
            old.executable === undefined &&
            f.executable === false &&
            !origin &&
            change.kind !== "restore"
              ? undefined
              : (f.executable ??
                (old
                  ? old.executable
                  : change.kind === "restore"
                    ? undefined
                    : false)),
        };
      };
      files = files.map(inherit);
      attachments = attachments.map(inherit);
      if (!message || /[\r\n\u2028\u2029\0]/u.test(message))
        throw new SkillError(400, "Use a one-line version message.");
      if (
        change.kind !== "agent" &&
        sameFiles(files, live.files) &&
        attachments.length === live.attachments.length &&
        new Set(attachments.map((f) => f.path)).size === attachments.length &&
        attachments.every((f) =>
          live.attachments.some(
            (old) =>
              old.path === f.path &&
              old.hash === f.hash &&
              old.size === f.size &&
              !!old.executable === !!f.executable,
          ),
        )
      ) {
        onUnchanged?.();
        return { ...live, needs: readNeeds(files) };
      }
      if (
        !origin &&
        existing.repoId &&
        change.kind === "files" &&
        importedMetadata(files, name).name !== name
      )
        await requireLocal(tx, existing.id, true);
      const fields =
        existing.kind !== "skill"
          ? validateItem(existing.kind, name, files)
          : validate(
              name,
              files,
              change.kind === "files" || change.kind === "restore",
              attachments,
              store.limits,
            );
      await tx.update(skill).set(fields).where(eq(skill.id, skillId));
      number = live.version + 1;
      latest = live.semver;
      if (!origin && existing.repoId)
        await tx
          .update(githubRepo)
          .set({
            dirty: true,
            prNumber: sql`case when ${githubRepo.prUrl} is null then null else ${githubRepo.prNumber} end`,
          })
          .where(
            and(
              eq(githubRepo.id, existing.repoId),
              eq(githubRepo.writeBack, true),
            ),
          );
    }
    const stored = await store.has(
      attachments.map((f) => f.hash),
      true,
    );
    if (attachments.some((f) => stored.get(f.hash) !== f.size))
      throw new SkillError(
        400,
        "Prepare and upload missing attachments before saving.",
      );
    const [saved] = await tx
      .insert(version)
      .values({
        skillId,
        number,
        version: api.nextVersion(
          latest,
          "input" in change
            ? change.input.bump
            : change.kind === "files"
              ? change.bump
              : undefined,
        ),
        message,
        authorUserId: a.userId,
        commitAuthor: origin?.commitAuthor,
        commitSha: origin?.commitSha,
        commitUrl: origin?.commitUrl,
        authorAgent,
      })
      .returning();
    const blobs = files.map(({ content }) => ({
      hash: createHash("sha256").update(content).digest("hex"),
      content,
      size: Buffer.byteLength(content),
    }));
    await tx
      .insert(blob)
      .values([...blobs].sort((a, b) => a.hash.localeCompare(b.hash)))
      .onConflictDoNothing();
    await tx.insert(entry).values(
      files.map((f, i) => ({
        path: f.path,
        versionId: saved.id,
        modeKnown: number === 1 || f.executable !== undefined,
        executable: f.executable,
        blobHash: blobs[i].hash,
      })),
    );
    if (attachments.length)
      await tx.insert(entry).values(
        attachments.map((f) => ({
          versionId: saved.id,
          path: f.path,
          modeKnown: number === 1 || f.executable !== undefined,
          executable: f.executable,
          blobHash: f.hash,
        })),
      );
    await scanVersion(tx, a, name, saved, files, attachments);
    return detail(tx, policy, name);
  });
}

const historyFields = {
  commitAuthor: version.commitAuthor,
  commitUrl: version.commitUrl,
  number: version.number,
  semver: version.version,
  message: version.message,
  authorName: sql<string>`coalesce(${version.commitAuthor},${user.name})`,
  authorAgent: version.authorAgent,
  createdAt: version.createdAt,
};
function versions(db: Db) {
  return db
    .select(historyFields)
    .from(version)
    .leftJoin(user, eq(user.id, version.authorUserId));
}
export function changesSinceUse(
  db: Db,
  skillId: string,
  number: number,
  userId: string,
  agent: string,
) {
  const lastUse = db
    .select({ time: sql`max(${skillUse.createdAt})` })
    .from(skillUse)
    .where(
      and(
        eq(skillUse.skillId, skillId),
        eq(skillUse.userId, userId),
        eq(skillUse.agent, agent),
      ),
    );
  return versions(db)
    .where(
      and(
        eq(version.skillId, skillId),
        released,
        sql`${version.number} <= ${number} and ${version.createdAt} > (${lastUse})`,
      ),
    )
    .orderBy(desc(version.number));
}
export async function history(db: Db, a: Access, name: string, agent = false) {
  return db.transaction(
    async (tx) => {
      const { id, level } = await skillPermission(tx, a, name, skill, agent);
      return versions(tx)
        .where(
          and(
            eq(version.skillId, id),
            agent || level !== "edit" ? released : undefined,
          ),
        )
        .orderBy(desc(version.number));
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}
export async function historyVersion(
  db: Db,
  skillId: string,
  reference: string | number,
  metadataOnly = false,
  published = true,
) {
  const value = String(reference).replace(/^v/, "");
  const sequence = /^\d+$/.test(value) ? Number(value) : undefined;
  if (sequence !== undefined && sequence > 2147483647)
    throw new SkillError(404, "Version not found.");
  const [row] = await db
    .select({ ...historyFields, id: version.id })
    .from(version)
    .leftJoin(user, eq(user.id, version.authorUserId))
    .where(
      and(
        eq(version.skillId, skillId),
        published ? released : undefined,
        sequence === undefined
          ? eq(version.version, value)
          : eq(version.number, sequence),
      ),
    );
  if (!row) throw new SkillError(404, "Version not found.");
  const { id, ...fields } = row;
  return {
    ...fields,
    files: metadataOnly ? [] : await versionFiles(db, id),
    attachments: metadataOnly ? [] : await versionAttachments(db, id),
  };
}
export async function publicSkill(db: Db, token: string) {
  return db.transaction(
    async (tx) => {
      const [row] = await tx
        .select({
          reason: skill.reason,
          state: skill.state,
          name: skill.name,
          description: publishedDescription,
          version: version.number,
          semver: version.version,
          createdAt: version.createdAt,
          id: version.id,
        })
        .from(skill)
        .innerJoin(version, and(eq(version.skillId, skill.id), released))
        .innerJoin(workspace, eq(workspace.id, skill.workspaceId))
        .where(
          and(
            sql`${skill.state} <> 'archived'`,
            eq(skill.kind, "skill"),
            eq(skill.link, token),
            eq(workspace.publicLinks, true),
          ),
        )
        .orderBy(desc(version.number))
        .limit(1);
      if (!row) throw new SkillError(404, "Skill not found.");
      const { id, state, reason, ...fields } = row;
      return {
        ...fields,
        ...(state === "deprecated" && { state, reason }),
        ...(await linkedFiles(tx, id)),
      };
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}
export async function linkedStack(tx: Db, token: string) {
  const [row] = await tx
    .select({
      id: stack.id,
      name: stack.name,
      description: stack.description,
      workspace: workspace.name,
      workspaceId: workspace.id,
      createdAt: stack.createdAt,
    })
    .from(stack)
    .innerJoin(workspace, eq(workspace.id, stack.workspaceId))
    .where(and(eq(stack.link, token), eq(workspace.publicLinks, true)));
  if (!row) throw new SkillError(404, "This link is not available.");
  const members = await tx
    .selectDistinctOn([stackSkill.position], {
      position: stackSkill.position,
      kind: skill.kind,
      reason: skill.reason,
      skillId: skill.id,
      replacementId: skill.replacementId,
      folder: stackSkill.folder,
      state: skill.state,
      id: version.id,
      name: skill.name,
      description: publishedDescription,
      version: version.number,
      semver: version.version,
      createdAt: version.createdAt,
    })
    .from(stackSkill)
    .innerJoin(skill, eq(skill.id, stackSkill.skillId))
    .innerJoin(version, and(eq(version.skillId, skill.id), released))
    .where(
      and(sql`${skill.state} <> 'archived'`, eq(stackSkill.stackId, row.id)),
    )
    .orderBy(stackSkill.position, desc(version.number));
  const names = new Map(members.map((m) => [m.skillId, m.name]));
  return {
    ...row,
    members: members.map(({ replacementId, ...member }) => ({
      ...member,
      replacement: replacementId ? (names.get(replacementId) ?? null) : null,
    })),
  };
}
export async function linkedFiles(
  tx: Db,
  id: string,
  kind: "skill" | "agent" | "mcp" = "skill",
) {
  const files = await versionFiles(tx, id);
  return {
    files,
    attachments: await versionAttachments(tx, id),
    instructions:
      files
        .find((f) => f.path === (kind === "agent" ? "AGENT.md" : "SKILL.md"))
        ?.content.replace(header, "") ?? "",
  };
}
export async function setPublicLink(
  db: Db,
  a: Access,
  name: string,
  enabled: boolean,
  resource: typeof skill | typeof stack = skill,
) {
  return db.transaction(async (tx) => {
    await lockWorkspace(tx, a.workspaceId);
    const p = await skillPermission(tx, a, name, resource);
    if (p.kind) requireSkill(name, p.kind);
    requireEdit(p.level, p);
    const [ws] = await tx
      .select()
      .from(workspace)
      .where(eq(workspace.id, a.workspaceId));
    if (enabled && !ws.publicLinks)
      throw new SkillError(403, "Public skill links are off.");
    if (enabled && resource === stack) {
      const policy = await access(tx, a);
      const members = await tx
        .select({
          name: skill.name,
          level: policy.fields.access,
          visible: sql<boolean>`${policy.scope}`,
        })
        .from(stackSkill)
        .innerJoin(skill, eq(skill.id, stackSkill.skillId))
        .where(eq(stackSkill.stackId, p.id))
        .orderBy(stackSkill.position);
      const blocked = members.find((m) => m.level !== "edit");
      if (blocked && !blocked.visible)
        throw new SkillError(404, "Skill not found.");
      if (blocked)
        throw new SkillError(403, "You cannot publish " + blocked.name + ".");
    }
    const [row] = await tx
      .update(resource)
      .set({
        link: enabled
          ? sql`coalesce(${resource.link},${randomBytes(32).toString("base64url")})`
          : null,
      })
      .where(eq(resource.id, p.id))
      .returning({ token: resource.link });
    return row;
  });
}
export async function checkGrantLevels(
  db: Db,
  resource: typeof skill | typeof stack,
  id: string,
  grantsEdit: boolean,
) {
  if (
    resource === stack &&
    grantsEdit &&
    (await db.select().from(stack).where(eq(stack.id, id)))[0]?.repoId
  )
    throw new SkillError(400, "Connected stacks grant can use access.");
}
export async function shareResource(
  db: Db,
  a: Access,
  name: string,
  target: string,
  level: "use" | "edit" | "none",
  resource: typeof skill | typeof stack,
) {
  return db.transaction(async (tx) => {
    await lockWorkspace(tx, a.workspaceId);
    const permission = await skillPermission(tx, a, name, resource);
    requireEdit(permission.level, permission);
    await checkGrantLevels(tx, resource, permission.id, level === "edit");
    let subjectId = a.workspaceId;
    let kind: "workspace" | "team" | "user" = "workspace";
    if (target !== "workspace") {
      const [person] = await tx
        .select({ id: user.id })
        .from(user)
        .innerJoin(membership, eq(user.id, membership.userId))
        .where(
          and(
            eq(membership.workspaceId, a.workspaceId),
            eq(user.email, target),
          ),
        );
      const [group] = await tx
        .select({ id: team.id })
        .from(team)
        .where(and(eq(team.workspaceId, a.workspaceId), eq(team.name, target)));
      const subject = person ?? group;
      if (!subject) throw new SkillError(404, "Member or team not found.");
      subjectId = subject.id;
      kind = person ? "user" : "team";
    }
    if (level === "none") {
      const grant = resource === skill ? skillGrant : stackGrant;
      const key =
        grant === skillGrant ? skillGrant.skillId : stackGrant.stackId;
      const removed = await tx
        .delete(grant)
        .where(
          and(
            eq(key, permission.id),
            eq(grant.kind, kind),
            eq(grant.subjectId, subjectId),
          ),
        )
        .returning({ id: key });
      if (!removed.length)
        throw new SkillError(404, target + " has no grant for " + name + ".");
    } else if (resource === skill) {
      await tx
        .insert(skillGrant)
        .values({ kind, subjectId, level, skillId: permission.id })
        .onConflictDoUpdate({
          target: [skillGrant.skillId, skillGrant.kind, skillGrant.subjectId],
          set: { level },
        });
    } else {
      await tx
        .insert(stackGrant)
        .values({
          kind,
          subjectId,
          level,
          stackId: permission.id,
          sharedBy: a.userId,
        })
        .onConflictDoUpdate({
          target: [stackGrant.stackId, stackGrant.kind, stackGrant.subjectId],
          set: { level },
        });
    }
    return permission.kind;
  });
}
function windowStart(days: number) {
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  today.setUTCDate(today.getUTCDate() - days + 1);
  return today.toISOString();
}
const count = sql<number>`count(*)::int`;
async function breakdown(
  db: Db,
  a: Access,
  admin: boolean,
  scope: ReturnType<typeof sql>,
) {
  const byAgent = await db
    .select({ name: skillUse.agent, uses: count })
    .from(skillUse)
    .innerJoin(skill, eq(skill.id, skillUse.skillId))
    .where(scope)
    .groupBy(skillUse.agent)
    .orderBy(desc(count), skillUse.agent);
  const byPerson = admin
    ? await db
        .select({
          name: sql<string>`coalesce(${user.name},'Former member')`,
          uses: count,
        })
        .from(skillUse)
        .innerJoin(skill, eq(skill.id, skillUse.skillId))
        .leftJoin(
          membership,
          and(
            eq(membership.workspaceId, a.workspaceId),
            eq(membership.userId, skillUse.userId),
          ),
        )
        .leftJoin(user, eq(user.id, membership.userId))
        .where(scope)
        .groupBy(skillUse.userId, user.name)
        .orderBy(desc(count), user.name, skillUse.userId)
    : undefined;
  return byPerson ? { byAgent, byPerson } : { byAgent };
}
export async function usageReport(db: Db, a: Access, days: number) {
  const p = await access(db, a),
    start = windowStart(days);
  const rows = (
    await skillSummaries(db, a, false, false, undefined, false, start)
  ).filter((row) => row.kind === "skill");
  const topSkills = rows
    .filter((row) => row.uses)
    .sort((a, b) => (b.uses ?? 0) - (a.uses ?? 0));
  const scope = and(
    p.scope,
    sql`${skill.state} <> 'archived'`,
    sql`${skillUse.createdAt} >= ${start}`,
  )!;
  const groups = await breakdown(db, a, p.admin, scope);
  const day = sql<string>`to_char(${skillUse.createdAt} at time zone 'UTC','YYYY-MM-DD')`;
  const buckets = await db
    .select({ day, uses: count })
    .from(skillUse)
    .innerJoin(skill, eq(skill.id, skillUse.skillId))
    .where(scope)
    .groupBy(day);
  return {
    total: topSkills.reduce((n, r) => n + r.uses!, 0),
    lastUsed: rows.reduce<string | null>(
      (latest, r) =>
        r.lastUsed && (!latest || Date.parse(r.lastUsed) > Date.parse(latest))
          ? r.lastUsed
          : latest,
      null,
    ),
    skillsUsed: topSkills.length,
    visibleSkills: rows.length,
    topSkills,
    unused: rows.filter((r) => !r.uses),
    ...groups,
    ...(groups.byPerson ? { people: groups.byPerson.length } : {}),
    days: Array.from({ length: days }, (_, i) => {
      const day = new Date(Date.parse(start) + i * 86400000)
        .toISOString()
        .slice(0, 10);
      return { day, uses: buckets.find((b) => b.day === day)?.uses ?? 0 };
    }),
  };
}
