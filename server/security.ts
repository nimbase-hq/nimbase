import { env } from "./env.js";
import { scanPackage } from "./scanner.js";
import { and, desc, eq, sql } from "drizzle-orm";
import { scanFiles } from "../shared/scan.js";
import type { securityDecision, securityPolicy } from "../shared/security.js";
import type { z } from "zod";
import {
  billingEnabled,
  billingRecord,
  manualOrganization,
} from "./billing.js";
import {
  skillVersion as version,
  skill,
  workspace,
  user,
  securityEvent,
  marketplace,
  githubRepo,
} from "./db/schema.js";
import { SkillError, type Db, type Access } from "./skills.js";

async function eligible(tx: Db, id: string) {
  return (
    !billingEnabled() ||
    manualOrganization(id) ||
    !!(await billingRecord(tx, id))?.subscription
  );
}
async function record(
  tx: Db,
  a: Access,
  action: string,
  name?: string,
  semver?: string,
) {
  const [actor] = await tx
    .select({ name: user.name })
    .from(user)
    .where(eq(user.id, a.userId));
  await tx.insert(securityEvent).values({
    workspaceId: a.workspaceId,
    actor: actor?.name,
    action,
    name,
    version: semver,
  });
}
export async function scanVersion(
  tx: Db,
  a: Access,
  name: string,
  saved: typeof version.$inferSelect,
  files: { path: string; content: string }[],
  attachments: { path: string }[],
) {
  const packageFindings = await scanPackage(files);
  const findings = [...scanFiles(files, attachments), ...packageFindings];
  const [row] = await tx
    .select({ enforce: workspace.reviewSkills, description: skill.description })
    .from(skill)
    .innerJoin(workspace, eq(workspace.id, skill.workspaceId))
    .where(eq(skill.id, saved.skillId));
  const review = findings.length ? (row.enforce ? "pending" : "warning") : null;
  await tx
    .update(version)
    .set({
      description: row.description,
      review,
      findings: findings.length ? findings : null,
    })
    .where(eq(version.id, saved.id));
  if (review) {
    const action = packageFindings.length
      ? review +
        (packageFindings[0].rule === "incomplete" ? "-incomplete" : "-package")
      : review;
    await record(tx, a, action, name, saved.version);
  }
}
export async function securityOverview(tx: Db, a: Access) {
  const [row] = await tx
    .select()
    .from(workspace)
    .where(eq(workspace.id, a.workspaceId));
  const pending = await tx
    .select({
      id: version.id,
      name: skill.name,
      version: version.version,
      author: sql<
        string | null
      >`coalesce(${version.commitAuthor},${user.name})`,
      findings: version.findings,
    })
    .from(version)
    .innerJoin(skill, eq(skill.id, version.skillId))
    .leftJoin(user, eq(user.id, version.authorUserId))
    .where(
      and(eq(skill.workspaceId, a.workspaceId), eq(version.review, "pending")),
    )
    .orderBy(desc(version.createdAt));
  const events = await tx
    .select()
    .from(securityEvent)
    .where(eq(securityEvent.workspaceId, a.workspaceId))
    .orderBy(desc(securityEvent.createdAt), desc(securityEvent.id))
    .limit(100);
  return {
    policy: row.reviewSkills ? "review" : "warn",
    eligible: await eligible(tx, a.workspaceId),
    packageScanning: !!env.NIMBASE_SCANNER_SOCKET,
    pending,
    events,
  };
}
export async function setPolicy(
  tx: Db,
  a: Access,
  policy: z.infer<typeof securityPolicy>,
) {
  if (policy === "review" && !(await eligible(tx, a.workspaceId)))
    throw new SkillError(403, "Review requires Organization.");
  const changed = await tx
    .update(workspace)
    .set({ reviewSkills: policy === "review" })
    .where(
      and(
        eq(workspace.id, a.workspaceId),
        eq(workspace.reviewSkills, policy !== "review"),
      ),
    )
    .returning();
  if (changed.length) await record(tx, a, policy);
}
export async function decide(
  tx: Db,
  a: Access,
  input: z.infer<typeof securityDecision>,
) {
  const [row] = await tx
    .select({ name: skill.name, repoId: skill.repoId, semver: version.version })
    .from(version)
    .innerJoin(skill, eq(skill.id, version.skillId))
    .where(
      and(
        eq(version.id, input.id),
        eq(skill.workspaceId, a.workspaceId),
        eq(version.review, "pending"),
      ),
    )
    .for("update");
  if (!row)
    throw new SkillError(409, "This version is no longer awaiting review.");
  await tx
    .update(version)
    .set({ review: input.decision })
    .where(eq(version.id, input.id));
  await record(tx, a, input.decision, row.name, row.semver);
  if (input.decision === "approved") {
    await tx
      .update(marketplace)
      .set({ dirty: true })
      .where(eq(marketplace.workspaceId, a.workspaceId));
    if (row.repoId)
      await tx
        .update(githubRepo)
        .set({ dirty: true })
        .where(
          and(eq(githubRepo.id, row.repoId), eq(githubRepo.writeBack, true)),
        );
  }
}
