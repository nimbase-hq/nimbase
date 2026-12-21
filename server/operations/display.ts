import { retirementNote } from "../../shared/skills.js";
import { eq, and } from "drizzle-orm";
import {
  skill,
  stack,
  skillGrant,
  stackGrant,
  workspace,
  team,
  user,
} from "../db/schema.js";
import type { Db, readNeeds } from "../skills.js";
export function needLines(
  needs: (ReturnType<typeof readNeeds>[number] & { usedBy?: string[] })[],
) {
  return needs.map(({ name, description, mcp, cli, usedBy }) => {
    const options = [
      mcp && "MCP server: " + mcp,
      cli && "the " + cli + " command",
    ]
      .filter(Boolean)
      .join(", or ");
    return (
      "- " +
      name +
      (options ? ": " + options : "") +
      (description ? ". " + description : "") +
      (usedBy ? ". Used by " + usedBy.join(", ") : "")
    ).replace(/[\r\n\u2028\u2029]+/gu, " ");
  });
}
export async function sharing(
  db: Db,
  resource: typeof skill | typeof stack,
  id: string,
  level: string,
) {
  if (level !== "edit") return [];
  const grant = resource === skill ? skillGrant : stackGrant;
  const key = grant === skillGrant ? skillGrant.skillId : stackGrant.stackId;
  const grants = await db
    .select({
      kind: grant.kind,
      level: grant.level,
      team: team.name,
      email: user.email,
    })
    .from(grant)
    .leftJoin(team, and(eq(grant.kind, "team"), eq(team.id, grant.subjectId)))
    .leftJoin(user, and(eq(grant.kind, "user"), eq(user.id, grant.subjectId)))
    .where(eq(key, id))
    .orderBy(grant.kind, team.name, user.email);
  const [row] = await db
    .select({ link: resource.link, enabled: workspace.publicLinks })
    .from(resource)
    .innerJoin(workspace, eq(workspace.id, resource.workspaceId))
    .where(eq(resource.id, id));
  return [
    "Shared with: " +
      (grants
        .sort(
          (a, b) =>
            ["workspace", "team", "user"].indexOf(a.kind) -
            ["workspace", "team", "user"].indexOf(b.kind),
        )
        .map((g) => (g.team ?? g.email ?? "Workspace") + " (" + g.level + ")")
        .join(" · ") || "No one"),
    "Public link: " + (row.enabled && row.link ? "on" : "off"),
  ];
}
export function skillDescription(
  s: Parameters<typeof retirementNote>[0] & { description: string },
) {
  const note = retirementNote(s);
  const short = (text: string, limit: number) =>
    [...text.replace(/\s+/gu, " ")].slice(0, limit).join("");
  return note
    ? short(s.description, 80) + " · " + short(note, 120)
    : short(s.description, 120);
}
export function skillLine(s: {
  name: string;
  state?: string;
  replacement?: string | null;
  reason?: string | null;
  description: string;
  semver: string;
}) {
  return s.name + " · " + skillDescription(s) + " · v" + s.semver;
}
