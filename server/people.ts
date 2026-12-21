import {
  billingEnabled,
  manualOrganization,
  billingRecord,
  memberCount,
  syncSeats,
} from "./billing.js";
import { and, eq, inArray, sql, max, desc, gt, lte } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { inviteMessage, type Sender } from "./email.js";
import * as api from "../shared/skills.js";
import { SkillError, lockWorkspace, type Db } from "./skills.js";
import {
  automationToken,
  agentConnection,
  oauthAccessToken,
  oauthRefreshToken,
  oauthConsent,
  user,
  team,
  teamMember,
  stack,
  stackGrant,
  skillGrant,
  skill,
  workspace,
  membership,
  invite,
  pendingShare,
} from "./db/schema.js";
export async function checkWorkspaceCapacity(
  tx: Db,
  workspaceId: string,
  joiningEmail?: string,
) {
  if (!billingEnabled() || manualOrganization(workspaceId)) return;
  if ((await billingRecord(tx, workspaceId))?.method) return;
  const members = await memberCount(tx, workspaceId);
  const additional = joiningEmail
    ? 1
    : await tx.$count(
        invite,
        and(
          eq(invite.workspaceId, workspaceId),
          gt(invite.expiresAt, new Date()),
        ),
      );
  if (members + additional > 3)
    throw new SkillError(
      409,
      "Free includes 3 people. An admin can set up Organization for US$10 per joined member per month in Settings.",
    );
}
export async function disconnect(tx: Db, uid: string, name?: string) {
  const clients = await tx
    .delete(agentConnection)
    .where(
      and(
        eq(agentConnection.userId, uid),
        name === undefined ? undefined : eq(agentConnection.name, name),
      ),
    )
    .returning();
  for (const table of [oauthAccessToken, oauthRefreshToken, oauthConsent])
    await tx.delete(table).where(
      and(
        eq(table.userId, uid),
        name === undefined
          ? undefined
          : inArray(
              table.clientId,
              clients.map((c) => c.clientId),
            ),
      ),
    );
}
export async function memberContext(tx: Db, uid: string, admin = false) {
  const [initial] = await tx
    .select()
    .from(membership)
    .where(eq(membership.userId, uid));
  if (!initial) throw new SkillError(403, "Join a workspace first.");
  await lockWorkspace(tx, initial.workspaceId);
  const [row] = await tx
    .select()
    .from(membership)
    .where(
      and(
        eq(membership.userId, uid),
        eq(membership.workspaceId, initial.workspaceId),
      ),
    );
  if (!row || (admin && row.role !== "admin"))
    throw new SkillError(403, "Admin access required.");
  return row;
}
export async function directory(tx: Db, id: string) {
  const people = await tx
    .select({
      id: user.id,
      name: user.name,
      email: user.email,
      role: membership.role,
    })
    .from(membership)
    .innerJoin(user, eq(user.id, membership.userId))
    .where(eq(membership.workspaceId, id))
    .orderBy(user.name, user.email);
  const groups = await tx
    .select()
    .from(team)
    .where(eq(team.workspaceId, id))
    .orderBy(team.name);
  const links = await tx
    .select({ teamId: teamMember.teamId, userId: teamMember.userId })
    .from(teamMember)
    .innerJoin(team, eq(team.id, teamMember.teamId))
    .where(eq(team.workspaceId, id));
  return {
    people: people.map((p) => ({
      ...p,
      teams: groups
        .filter((t) =>
          links.some((l) => l.teamId === t.id && l.userId === p.id),
        )
        .map((t) => t.name),
    })),
    teams: groups.map((t) => ({
      id: t.id,
      name: t.name,
      members: people
        .filter((p) =>
          links.some((l) => l.userId === p.id && l.teamId === t.id),
        )
        .map(({ id, name }) => ({ id, name })),
    })),
  };
}
export async function inviteList(
  tx: Db,
  workspaceId: string,
  sender: Sender | null,
) {
  const rows = await tx
    .select({
      id: invite.id,
      email: invite.email,
      token: invite.token,
      expiresAt: invite.expiresAt,
    })
    .from(invite)
    .where(eq(invite.workspaceId, workspaceId))
    .orderBy(invite.createdAt, invite.email);
  return api.invites.parse({
    email: !!sender,
    invites: rows.map((row) => ({
      ...row,
      expiresAt: row.expiresAt.toISOString(),
    })),
  });
}
export async function agents(db: Db, uid: string) {
  const rows = await db
    .select({
      name: agentConnection.name,
      lastUsedAt: max(agentConnection.lastUsedAt),
    })
    .from(agentConnection)
    .where(eq(agentConnection.userId, uid))
    .groupBy(agentConnection.name)
    .orderBy(desc(max(agentConnection.lastUsedAt)));
  return api.agents.parse(
    rows.map((r) => ({ ...r, lastUsedAt: r.lastUsedAt!.toISOString() })),
  );
}
export async function detachTokenCreator(tx: Db, uid: string) {
  await tx
    .update(automationToken)
    .set({
      creatorName: sql`(select ${user.name} from ${user} where ${user.id}=${uid})`,
      creatorId: null,
    })
    .where(eq(automationToken.creatorId, uid));
}
export async function changeMember(
  tx: Db,
  workspaceId: string,
  uid: string,
  getRole: () => Promise<"admin" | "member" | null>,
) {
  const members = await tx
    .select()
    .from(membership)
    .where(eq(membership.workspaceId, workspaceId));
  const target = members.find((m) => m.userId === uid);
  if (!target) throw new SkillError(404, "Member not found.");
  const role = await getRole();
  if (
    target.role === "admin" &&
    role !== "admin" &&
    members.filter((m) => m.role === "admin").length === 1
  )
    throw new SkillError(409, "The workspace needs an admin.");
  if (role)
    await tx.update(membership).set({ role }).where(eq(membership.userId, uid));
  else {
    await disconnect(tx, uid);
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
              .where(eq(skill.workspaceId, workspaceId)),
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
              .where(eq(stack.workspaceId, workspaceId)),
          ),
        ),
      );
    await detachTokenCreator(tx, uid);
    await tx.delete(membership).where(eq(membership.userId, uid));
    await syncSeats(tx, workspaceId);
  }
}
export const email = z.string().trim().toLowerCase().pipe(z.email());
export const inviteInput = z.object({
  emails: z.array(email).min(1).max(20).describe("Email addresses to invite."),
});
export async function deliver(
  db: Db,
  sender: Sender | null,
  uid: string,
  input: () => Promise<{ emails: string[] }>,
  id?: string,
  share?: (tx: Db, inviteId: string, workspaceId: string) => Promise<void>,
) {
  const { list, messages } = await db.transaction(async (tx) => {
    const { workspaceId } = await memberContext(tx, uid, true);
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 7 * 86400000);
    await tx.delete(pendingShare).where(
      inArray(
        pendingShare.inviteId,
        tx
          .select({ id: invite.id })
          .from(invite)
          .where(
            and(
              eq(invite.workspaceId, workspaceId),
              lte(invite.expiresAt, now),
            ),
          ),
      ),
    );
    let recipients;
    if (id) {
      recipients = await tx
        .update(invite)
        .set({ expiresAt })
        .where(and(eq(invite.workspaceId, workspaceId), eq(invite.id, id)))
        .returning();
      if (!recipients.length) throw new SkillError(404, "Invite not found.");
    } else {
      const emails = [...new Set((await input()).emails)];
      const [existing] = await tx
        .select({ email: user.email })
        .from(user)
        .innerJoin(membership, eq(membership.userId, user.id))
        .where(
          and(
            eq(membership.workspaceId, workspaceId),
            inArray(sql`lower(${user.email})`, emails),
          ),
        )
        .limit(1);
      if (existing)
        throw new SkillError(
          409,
          existing.email.toLowerCase() + " is already in this workspace.",
        );
      recipients = [];
      for (const email of emails) {
        if (share) {
          const [existing] = await tx
            .select()
            .from(invite)
            .where(
              and(
                eq(invite.workspaceId, workspaceId),
                eq(invite.email, email),
                gt(invite.expiresAt, now),
              ),
            );
          if (existing) {
            await share(tx, existing.id, workspaceId);
            continue;
          }
        }
        const values = {
          expiresAt,
          invitedBy: uid,
          token: randomBytes(32).toString("base64url"),
        };
        const [row] = await tx
          .insert(invite)
          .values({ workspaceId, email, ...values })
          .onConflictDoUpdate({
            target: [invite.workspaceId, invite.email],
            set: values,
          })
          .returning();
        if (share) await share(tx, row.id, workspaceId);
        recipients.push(row);
      }
    }
    const pending = await tx.$count(
      invite,
      and(eq(invite.workspaceId, workspaceId), gt(invite.expiresAt, now)),
    );
    await checkWorkspaceCapacity(tx, workspaceId);
    if (pending > 100)
      throw new SkillError(400, "Use at most 100 pending invites.");
    const [by] = await tx
      .select({ name: user.name })
      .from(user)
      .where(eq(user.id, uid));
    const [dest] = await tx
      .select({ name: workspace.name })
      .from(workspace)
      .where(eq(workspace.id, workspaceId));
    return {
      list: await inviteList(tx, workspaceId, sender),
      messages: recipients.map((row) =>
        inviteMessage(row.email, by.name, dest.name, row.token),
      ),
    };
  });
  const results = await Promise.allSettled(
    messages.map(async (message) => sender && (await sender(message))),
  );
  return api.inviteResult.parse({
    ...list,
    unsent: messages.flatMap((message, i) =>
      !sender || results[i].status === "rejected" ? message.to : [],
    ),
  });
}
export async function cancelInvite(tx: Db, workspaceId: string, id: string) {
  const [row] = await tx
    .delete(invite)
    .where(and(eq(invite.workspaceId, workspaceId), eq(invite.id, id)))
    .returning({ id: invite.id });
  if (!row) throw new SkillError(404, "Invite not found.");
}
export async function createTeam(tx: Db, workspaceId: string, name: string) {
  const [row] = await tx
    .insert(team)
    .values({ workspaceId, name })
    .onConflictDoNothing()
    .returning();
  if (!row) throw new SkillError(409, "Choose another team name.");
  return { id: row.id, name, members: [] };
}
export async function changeTeam(
  tx: Db,
  workspaceId: string,
  id: string,
  input: (() => Promise<z.infer<typeof api.changeTeam>>) | null,
) {
  const { teams, people } = await directory(tx, workspaceId);
  if (!teams.some((t) => t.id === id))
    throw new SkillError(404, "Team not found.");
  if (!input) {
    await tx
      .delete(skillGrant)
      .where(and(eq(skillGrant.kind, "team"), eq(skillGrant.subjectId, id)));
    await tx
      .delete(stackGrant)
      .where(and(eq(stackGrant.kind, "team"), eq(stackGrant.subjectId, id)));
    await tx.delete(team).where(eq(team.id, id));
    return null;
  }
  const { name, memberIds } = await input();
  if (name) {
    if (teams.some((t) => t.id !== id && t.name === name))
      throw new SkillError(409, "Choose another team name.");
    await tx.update(team).set({ name }).where(eq(team.id, id));
  }
  if (memberIds) {
    if (memberIds.some((uid) => !people.some((p) => p.id === uid)))
      throw new SkillError(400, "Choose workspace members.");
    await tx.delete(teamMember).where(eq(teamMember.teamId, id));
    if (memberIds.length)
      await tx
        .insert(teamMember)
        .values(
          [...new Set(memberIds)].map((userId) => ({ teamId: id, userId })),
        );
  }
  return (await directory(tx, workspaceId)).teams.find((t) => t.id === id)!;
}
export async function changeWorkspace(
  tx: Db,
  uid: string,
  settings: { name?: string; publicLinks?: boolean; joinDomain?: string },
) {
  const m = await memberContext(tx, uid, true);
  if (settings.joinDomain) {
    const [person] = await tx.select().from(user).where(eq(user.id, m.userId));
    const refused =
      "gmail.com googlemail.com outlook.com hotmail.com live.com yahoo.com icloud.com me.com proton.me protonmail.com aol.com gmx.com mail.com zoho.com yandex.com qq.com 163.com".split(
        " ",
      );
    if (
      !person.emailVerified ||
      person.email.split("@")[1]?.toLowerCase() !== settings.joinDomain ||
      refused.includes(settings.joinDomain)
    )
      throw new SkillError(400, "Use your verified work email domain.");
  }
  try {
    const [row] = await tx
      .update(workspace)
      .set({
        ...settings,
        joinDomain: settings.joinDomain === "" ? null : settings.joinDomain,
      })
      .where(eq(workspace.id, m.workspaceId))
      .returning();
    return api.workspace.parse({ ...row, role: m.role });
  } catch (error) {
    if (
      error instanceof Error &&
      (error.cause as { code?: string })?.code === "23505"
    )
      throw new SkillError(409, "Domain already in use.");
    throw error;
  }
}
