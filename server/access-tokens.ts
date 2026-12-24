import { released, available } from "./release.js";
import { createHash, randomBytes } from "node:crypto";
import { and, desc, eq, sql } from "drizzle-orm";
import type { MiddlewareHandler } from "hono";
import { z } from "zod";
import { versionRef } from "../shared/skills.js";
import { blobStore } from "./blob-store.js";
import {
  automationToken as token,
  skill,
  skillGrant,
  skillVersion,
  stack,
  stackGrant,
  stackSkill,
  user,
} from "./db/schema.js";
import { memberContext } from "./people.js";
import {
  historyVersion,
  SkillError,
  skillPermission,
  stackCreatorCanEdit,
  type Db,
} from "./skills.js";

const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");
export const tokenInput = z
  .object({
    name: z
      .string()
      .regex(
        /^[^\p{Cc}\p{Bidi_Control}\u2028\u2029]*$/u,
        "Token names cannot contain control characters or line breaks.",
      )
      .trim()
      .min(1)
      .max(60),
    stack: z.string().min(1).nullable().default(null),
    expires: z.enum(["30", "90", "365", "never"]).default("90"),
  })
  .strict();

export async function listTokens(db: Db, uid: string) {
  const { workspaceId } = await memberContext(db, uid, true);
  return db
    .select({
      id: token.id,
      name: token.name,
      prefix: token.prefix,
      stack: sql<string | null>`coalesce(${stack.name},${token.stackName})`,
      creator: sql<string>`coalesce(${user.name},${token.creatorName})`,
      created: token.createdAt,
      lastUsed: token.lastUsedAt,
      expires: token.expiresAt,
    })
    .from(token)
    .leftJoin(stack, eq(stack.id, token.stackId))
    .leftJoin(user, eq(user.id, token.creatorId))
    .where(eq(token.workspaceId, workspaceId))
    .orderBy(desc(token.createdAt));
}
export async function createToken(
  db: Db,
  uid: string,
  input: z.infer<typeof tokenInput>,
) {
  const { workspaceId } = await memberContext(db, uid, true);
  const selected = input.stack
    ? await skillPermission(
        db,
        { workspaceId, userId: uid },
        input.stack,
        stack,
      )
    : null;
  const [creator] = await db
    .select({ name: user.name })
    .from(user)
    .where(eq(user.id, uid));
  const value = "nb_live_" + randomBytes(32).toString("base64url");
  const [row] = await db
    .insert(token)
    .values({
      workspaceId,
      name: input.name,
      prefix: value.slice(8, 14),
      digest: hash(value),
      creatorId: uid,
      creatorName: creator.name,
      stackId: selected?.id,
      stackName: selected?.name,
      expiresAt:
        input.expires === "never"
          ? null
          : new Date(Date.now() + Number(input.expires) * 86400000),
    })
    .returning({
      id: token.id,
      name: token.name,
      prefix: token.prefix,
      created: token.createdAt,
      lastUsed: token.lastUsedAt,
      expires: token.expiresAt,
      creator: token.creatorName,
      stack: token.stackName,
    });
  return { ...row, value };
}
export async function revokeToken(db: Db, uid: string, id: string) {
  const { workspaceId } = await memberContext(db, uid, true);
  const rows = await db
    .delete(token)
    .where(and(eq(token.workspaceId, workspaceId), eq(token.id, id)))
    .returning({ id: token.id });
  if (!rows.length) throw new SkillError(404, "Token not found.");
}
export function automationReads(db: Db): MiddlewareHandler {
  return async (c, next) => {
    const value = /^Bearer[ \t]+(.+)$/i.exec(
      c.req.header("authorization") ?? "",
    )?.[1];
    if (!value?.startsWith("nb_live_")) return next();
    const [t] = await db
      .select()
      .from(token)
      .where(eq(token.digest, hash(value)));
    if (!t || (t.expiresAt && t.expiresAt.getTime() <= Date.now()))
      return c.json({ message: "NIMBASE_TOKEN was rejected." }, 401);
    const path = c.req.path;
    const version = /^\/api\/skills\/([^/]+)\/versions\/([^/]+)$/.exec(path);
    const attachment =
      /^\/api\/skills\/([^/]+)\/attachments\/([a-f0-9]{64})$/.exec(path);
    const members = /^\/api\/stacks\/([^/]+)\/members$/.exec(path);
    if (
      c.req.method !== "GET" ||
      !(
        path === "/api/skills" ||
        version ||
        (attachment && c.req.query("version")) ||
        members
      )
    )
      return c.json(
        {
          message:
            "Access tokens can only read project skills and stack members.",
        },
        403,
      );
    const cutoff = new Date(Date.now() - 300000);
    if (!t.lastUsedAt || t.lastUsedAt < cutoff)
      await db
        .update(token)
        .set({ lastUsedAt: new Date() })
        .where(
          and(
            eq(token.id, t.id),
            sql`(${token.lastUsedAt} is null or ${token.lastUsedAt}<${cutoff.toISOString()})`,
          ),
        );
    const scope = and(
      eq(skill.workspaceId, t.workspaceId),
      eq(skill.kind, "skill"),
      t.stackName === null
        ? sql`exists(select 1 from ${skillGrant} where ${skillGrant.skillId}=${skill.id} and ${skillGrant.kind}='workspace')`
        : sql`exists(select 1 from ${stackSkill} join ${stack} on ${stack.id}=${stackSkill.stackId} where ${stackSkill.skillId}=${skill.id} and ${stackSkill.stackId}=${t.stackId} and ${stackCreatorCanEdit})`,
    );
    const readable = and(
      scope,
      c.req.query("locked") === "1"
        ? undefined
        : sql`${skill.state}<>'archived'`,
    );
    if (members) {
      const [s] = await db
        .select({ id: stack.id })
        .from(stack)
        .where(
          and(
            eq(stack.workspaceId, t.workspaceId),
            eq(stack.name, members[1]),
            t.stackName === null
              ? sql`exists(select 1 from ${stackGrant} where ${stackGrant.stackId}=${stack.id} and ${stackGrant.kind}='workspace')`
              : sql`${stack.id}=${t.stackId}`,
          ),
        );
      if (!s) throw new SkillError(404, "Stack not found.");
      const rows = await db
        .select({ name: skill.name, state: skill.state })
        .from(stackSkill)
        .leftJoin(
          skill,
          and(eq(skill.id, stackSkill.skillId), scope, available),
        )
        .where(eq(stackSkill.stackId, s.id))
        .orderBy(stackSkill.position);
      return c.json({
        names: rows
          .filter((r) => r.name !== null && r.state !== "archived")
          .map((r) => r.name),
        archived: rows.filter((r) => r.state === "archived").map((r) => r.name),
        skipped: rows.filter((r) => r.name === null).length,
      });
    }
    if (version || attachment) {
      const [s] = await db
        .select({ id: skill.id, state: skill.state })
        .from(skill)
        .where(and(readable, eq(skill.name, (version ?? attachment)![1])));
      if (!s) throw new SkillError(404, "Skill not found.");
      const data = await historyVersion(
        db,
        s.id,
        versionRef.parse(version?.[2] ?? c.req.query("version")),
      );
      if (attachment) {
        const file = data.attachments.find((f) => f.hash === attachment[2]);
        if (!file) throw new SkillError(404, "Attachment not found.");
        return blobStore(db).download(file.hash, file.path.split("/").pop()!);
      }
      return c.json({
        state: s.state,
        files: data.files,
        attachments: data.attachments,
      });
    }
    const rows = await db
      .selectDistinctOn([skill.name], {
        id: skill.id,
        replacementId: skill.replacementId,
        name: skill.name,
        state: skill.state,
        reason: skill.reason,
        semver: skillVersion.version,
      })
      .from(skill)
      .innerJoin(skillVersion, eq(skillVersion.skillId, skill.id))
      .where(and(readable, released))
      .orderBy(skill.name, desc(skillVersion.number));
    const names = new Map(rows.map((r) => [r.id, r.name]));
    return c.json(
      rows.map(({ name, state, reason, semver, replacementId }) => ({
        name,
        state,
        reason,
        semver,
        replacement: replacementId ? (names.get(replacementId) ?? null) : null,
      })),
    );
  };
}
