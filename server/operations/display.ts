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
import type { Db, readNeeds, skillAccessRoutes } from "../skills.js";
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

export function accessLine(
  owner: boolean,
  { grants, stacks }: Awaited<ReturnType<typeof skillAccessRoutes>>,
) {
  const routes = [
    ...(owner ? ["made by you"] : []),
    ...(grants.some((g) => g.kind === "user")
      ? ["shared with you directly"]
      : []),
    ...grants
      .filter((g) => g.kind === "team")
      .map((g) => "shared with the " + g.team?.replace(/\s+/gu, " ") + " team"),
    ...(grants.some((g) => g.kind === "workspace")
      ? ["shared with the workspace"]
      : []),
    ...stacks.map((s) => s.name + " stack" + (s.on ? "" : " (off for you)")),
  ];
  return "Access: " + (routes.join("; ") || "visible because you are an admin");
}

export function commandLineNotice(names: string[], limit = Infinity) {
  const prefix = `${names.length} ${names.length === 1 ? "skill needs" : "skills need"} a command line`;
  const suffix =
    ". If you cannot run commands, tell the person they need a coding agent such as Claude Code or Codex.";
  const shown: string[] = [];
  let length = prefix.length + suffix.length + 3;
  for (const name of names) {
    length += name.length + (shown.length ? 2 : 0);
    if (length > limit) break;
    shown.push(name);
  }
  return prefix + (shown.length ? " (" + shown.join(", ") + ")" : "") + suffix;
}
