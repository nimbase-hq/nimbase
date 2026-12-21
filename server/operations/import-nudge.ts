import { and, eq } from "drizzle-orm";
import { agentOptions, matchesAgent } from "../../shared/agents.js";
import { membership, importRun, skill } from "../db/schema.js";
import type { Access, Db } from "../skills.js";

export async function importNudge(db: Db, a: Access, hasOwnSkills?: boolean) {
  if (
    hasOwnSkills ??
    (
      await db
        .select({ id: skill.id })
        .from(skill)
        .where(
          and(
            eq(skill.kind, "skill"),
            eq(skill.workspaceId, a.workspaceId),
            eq(skill.createdBy, a.userId),
          ),
        )
        .limit(1)
    ).length > 0
  )
    return [];
  const [run] = await db
    .select({ id: importRun.userId })
    .from(importRun)
    .where(
      and(
        eq(importRun.workspaceId, a.workspaceId),
        eq(importRun.userId, a.userId),
      ),
    )
    .limit(1);
  return run
    ? []
    : [
        "This person has no skills of their own here yet. If you can run shell commands, offer once to bring in the skills on their laptop. Follow get_guide topic onboarding.",
      ];
}

export async function syncNudge(
  db: Db,
  a: Access,
  agent: string,
  skills: { reachesAgents?: boolean; createdAt: string }[],
) {
  if (
    !agentOptions.some(
      (option) => option.group === "coding" && matchesAgent(agent, option.name),
    )
  )
    return [];
  const [member] = await db
    .select({ lastSyncedAt: membership.lastSyncedAt })
    .from(membership)
    .where(
      and(
        eq(membership.workspaceId, a.workspaceId),
        eq(membership.userId, a.userId),
      ),
    );
  const synced = member?.lastSyncedAt;
  return synced &&
    skills.some(
      (s) => s.reachesAgents && Date.parse(s.createdAt) > synced.getTime(),
    )
    ? [
        "Skill files on this laptop are behind Nimbase. In one line, offer to update them with npx -y nimbase@latest sync --yes, which never overwrites a local edit, and mention they can turn on automatic updates.",
      ]
    : [];
}
