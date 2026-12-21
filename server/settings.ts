import { detachTokenCreator } from "./people.js";
import { syncSeats, cancelWorkspaceBilling } from "./billing.js";
import { and, eq, inArray, sql } from "drizzle-orm";
import {
  blob,
  pendingUpload,
  skillVersionFile,
  skillVersion,
  skill,
  workspace,
  membership,
  stack,
  user,
  stackSkill,
  stackPluginFile,
  stackGrant,
  skillGrant,
  githubRepo,
  githubInstallation,
} from "./db/schema.js";
import { SkillError, stackCreatorCanEdit, type Db } from "./skills.js";
export async function workspaceFiles(
  tx: Db,
  workspaceId: string,
  creator?: string,
) {
  return tx
    .selectDistinct({ hash: skillVersionFile.blobHash })
    .from(skillVersionFile)
    .innerJoin(skillVersion, eq(skillVersion.id, skillVersionFile.versionId))
    .innerJoin(skill, eq(skill.id, skillVersion.skillId))
    .where(
      and(
        eq(skill.workspaceId, workspaceId),
        creator ? eq(skill.createdBy, creator) : undefined,
      ),
    )
    .union(
      tx
        .select({ hash: stackPluginFile.blobHash })
        .from(stackPluginFile)
        .innerJoin(stack, eq(stackPluginFile.stackId, stack.id))
        .where(
          and(
            eq(stack.workspaceId, workspaceId),
            creator ? eq(stack.createdBy, creator) : undefined,
          ),
        ),
    );
}
export async function discardUnused(tx: Db, files: { hash: string }[]) {
  for (let i = 0; i < files.length; i += 1000)
    await tx.delete(blob).where(
      and(
        inArray(
          blob.hash,
          files.slice(i, i + 1000).map((f) => f.hash),
        ),
        sql`not exists(select 1 from ${pendingUpload} where ${pendingUpload.hash}=${blob.hash} and ${pendingUpload.verified})`,
        sql`not exists(select 1 from ${stackPluginFile} where ${stackPluginFile.blobHash}=${blob.hash})`,
        sql`not exists(select 1 from ${skillVersionFile} where ${skillVersionFile.blobHash}=${blob.hash})`,
      ),
    );
}

export async function deleteAccount(tx: Db, uid: string) {
  await tx
    .select({ id: user.id })
    .from(user)
    .where(eq(user.id, uid))
    .for("update");
  const affected = tx
    .select({ id: membership.workspaceId })
    .from(membership)
    .where(eq(membership.userId, uid))
    .union(
      tx
        .select({ id: skill.workspaceId })
        .from(skill)
        .where(eq(skill.createdBy, uid)),
    )
    .union(
      tx
        .select({ id: stack.workspaceId })
        .from(stack)
        .where(eq(stack.createdBy, uid)),
    )
    .union(
      tx
        .select({ id: githubRepo.workspaceId })
        .from(githubRepo)
        .where(eq(githubRepo.connectedBy, uid)),
    )
    .union(
      tx
        .select({ id: githubInstallation.workspaceId })
        .from(githubInstallation)
        .where(eq(githubInstallation.connectedBy, uid)),
    );
  const spaces = await tx
    .select({ id: workspace.id })
    .from(workspace)
    .where(inArray(workspace.id, affected))
    .orderBy(workspace.id)
    .for("update");
  const [current] = await tx
    .select()
    .from(membership)
    .where(eq(membership.userId, uid));
  if (!current) throw new SkillError(403, "Join a workspace first.");
  await tx
    .update(skillVersion)
    .set({
      commitAuthor: sql`coalesce(${skillVersion.commitAuthor},(select ${user.name} from ${user} where ${user.id}=${uid}))`,
    })
    .where(eq(skillVersion.authorUserId, uid));

  for (const { id } of spaces) {
    const others = await tx
      .select()
      .from(membership)
      .where(
        and(eq(membership.workspaceId, id), sql`${membership.userId}<>${uid}`),
      )
      .orderBy(membership.userId);
    const successor = others.find((p) => p.role === "admin");
    const alone = id === current.workspaceId && !others.length;
    if (!alone && !successor)
      throw new SkillError(409, "Make someone else an admin first");
    const hashes = await workspaceFiles(tx, id, alone ? undefined : uid);
    if (alone) {
      await cancelWorkspaceBilling(tx, id);
      await tx.delete(workspace).where(eq(workspace.id, id));
    } else if (successor) {
      await tx.execute(
        sql`delete from ${stackSkill} using ${stack},${skill} where ${stackSkill.stackId}=${stack.id} and ${stackSkill.skillId}=${skill.id} and ${stack.workspaceId}=${id} and ${stack.createdBy}=${uid} and not (${stackCreatorCanEdit})`,
      );
      await tx
        .delete(skillGrant)
        .where(
          and(
            eq(skillGrant.kind, "user"),
            eq(skillGrant.subjectId, uid),
            inArray(
              skillGrant.skillId,
              tx
                .select({ id: skill.id })
                .from(skill)
                .where(eq(skill.workspaceId, id)),
            ),
          ),
        );
      await tx
        .delete(stackGrant)
        .where(
          and(
            eq(stackGrant.kind, "user"),
            eq(stackGrant.subjectId, uid),
            inArray(
              stackGrant.stackId,
              tx
                .select({ id: stack.id })
                .from(stack)
                .where(eq(stack.workspaceId, id)),
            ),
          ),
        );
      await tx
        .delete(stack)
        .where(
          and(
            eq(stack.workspaceId, id),
            eq(stack.createdBy, uid),
            sql`not exists(select 1 from ${stackGrant} where ${stackGrant.stackId}=${stack.id})`,
          ),
        );
      await tx
        .delete(skill)
        .where(
          and(
            eq(skill.workspaceId, id),
            eq(skill.createdBy, uid),
            sql`not exists(select 1 from ${skillGrant} where ${skillGrant.skillId}=${skill.id}) and not exists(select 1 from ${stackSkill} join ${stack} on ${stack.id}=${stackSkill.stackId} join ${stackGrant} on ${stackGrant.stackId}=${stack.id} where ${stackSkill.skillId}=${skill.id} and ${stackCreatorCanEdit})`,
          ),
        );
      await tx
        .update(stack)
        .set({ createdBy: successor.userId })
        .where(and(eq(stack.workspaceId, id), eq(stack.createdBy, uid)));

      for (const repo of [githubRepo, githubInstallation])
        await tx
          .update(repo)
          .set({ connectedBy: successor.userId })
          .where(and(eq(repo.connectedBy, uid), eq(repo.workspaceId, id)));
    }
    await discardUnused(tx, hashes);
  }
  await detachTokenCreator(tx, uid);
  await tx.delete(user).where(eq(user.id, uid));
  await syncSeats(tx, current.workspaceId);
}
