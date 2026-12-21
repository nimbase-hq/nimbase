import { marketplaceState } from "../marketplace.js";
import { importNudge } from "./import-nudge.js";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { operation } from "./define.js";
import {
  agents,
  memberContext,
  directory,
  inviteList,
  inviteInput,
  deliver,
  email,
  changeMember,
  cancelInvite,
  createTeam,
  changeTeam,
  changeWorkspace,
} from "../people.js";
import { workspace, githubRepo } from "../db/schema.js";
import { env } from "../env.js";
import { usageReport, requireSkill, readSkill, SkillError } from "../skills.js";
import * as api from "../../shared/skills.js";

const uses = (n: number) => n + (n === 1 ? " use" : " uses");
const countMembers = (n: number) => n + (n === 1 ? " member" : " members");
const block = (label: string, items: string[]) => [
  label + ":",
  ...(items.length ? items.map((v) => "- " + v) : ["None."]),
];
const group = (items: { name: string; uses: number }[]) =>
  items.map((v) => v.name + " · " + uses(v.uses));
export const workspaceOperations = [
  operation({
    name: "get_workspace",
    title: "Read the workspace",
    effect: "read",
    description: "See workspace settings, people, teams and connections.",
    input: z.object({}),
    run: ({ db, access, origin, sender }) =>
      db.transaction(async (tx) => {
        const m = await memberContext(tx, access.userId);
        const [ws] = await tx
          .select()
          .from(workspace)
          .where(eq(workspace.id, m.workspaceId));
        const { people, teams } = await directory(tx, ws.id);
        const me = people.find((p) => p.id === m.userId)!;
        const market =
          m.role === "admin" ? await marketplaceState(tx, ws.id) : null;
        const lines = [
          `Workspace: ${ws.name} · you are ${me.name} (${me.role}) · public links ${ws.publicLinks ? "allowed" : "blocked"}`,
          ...(market
            ? [
                [
                  "Marketplace",
                  market.fullName,
                  market.error ?? market.status,
                  market.prUrl,
                ]
                  .filter(Boolean)
                  .join(" · "),
              ]
            : []),
          ...block(
            "People",
            people.map((p) =>
              [
                p.name,
                p.email,
                p.role,
                ...(p.teams.length ? ["teams: " + p.teams.join(", ")] : []),
              ].join(" · "),
            ),
          ),
          ...(teams.length
            ? block(
                "Teams",
                teams.map(
                  (t) =>
                    t.name +
                    " · " +
                    countMembers(t.members.length) +
                    (t.members.length
                      ? ": " + t.members.map((p) => p.name).join(", ")
                      : ""),
                ),
              )
            : ["No teams yet."]),
        ];
        if (m.role === "admin") {
          const { invites } = await inviteList(tx, ws.id, sender);
          if (invites.length)
            lines.push(
              ...block(
                "Pending invites",
                invites.map(
                  (i) => i.email + " · expires " + i.expiresAt.slice(0, 10),
                ),
              ),
            );
        }
        if (env.GITHUB_APP_ID) {
          const repos = await tx
            .select()
            .from(githubRepo)
            .where(eq(githubRepo.workspaceId, ws.id))
            .orderBy(githubRepo.fullName);
          if (repos.length)
            lines.push(
              ...block(
                "Connected GitHub repos",
                repos.map(
                  (r) =>
                    r.fullName +
                    " · " +
                    (r.syncedAt
                      ? "last synced " + r.syncedAt.toISOString().slice(0, 10)
                      : "never synced"),
                ),
              ),
            );
        }
        lines.push(
          ...block(
            "Your connected agents",
            (await agents(tx, m.userId)).map(
              (a) => a.name + " · last used " + a.lastUsedAt.slice(0, 10),
            ),
          ),
          "In the web app only: connecting a GitHub repo, exporting or deleting the workspace, deleting your account, disconnecting an agent. Open " +
            origin +
            "/settings.",
        );
        lines.push(...(await importNudge(tx, access)));
        return lines.join("\n");
      }),
  }),
  operation({
    name: "get_usage",
    title: "Read usage",
    effect: "read",
    description: "See skill use in the workspace or for one skill.",
    input: z.object({
      days: z
        .literal([7, 30, 90])
        .optional()
        .describe("Window in days. Defaults to 30."),
      skill: api.skillName.optional().describe("A skill name to inspect."),
    }),
    run: async ({ db, access }, { days = 30, skill }) => {
      const window = days + " days";
      const breakdown = (r: {
        byAgent: { name: string; uses: number }[];
        byPerson?: { name: string; uses: number }[];
      }) => [
        ...block("By agent", group(r.byAgent)),
        ...(r.byPerson ? block("By person", group(r.byPerson)) : []),
      ];
      if (skill) {
        const detail = await readSkill(db, access, skill, false, days);
        requireSkill(skill, detail.kind);
        const r = api.skillDetail.parse(detail).usage!;
        return [
          skill +
            " · " +
            uses(r.total) +
            " in " +
            window +
            " · " +
            (r.lastUsed
              ? "last used " + r.lastUsed.slice(0, 10)
              : "never used in this window"),
          ...breakdown(r),
        ].join("\n");
      }
      const r = await db.transaction((tx) => usageReport(tx, access, days), {
        isolationLevel: "repeatable read",
        accessMode: "read only",
      });
      return [
        uses(r.total) +
          " in " +
          window +
          " · " +
          r.skillsUsed +
          " of " +
          r.visibleSkills +
          " skills used",
        ...block(
          "Most used",
          r.topSkills
            .slice(0, 10)
            .map(
              (s) =>
                s.name +
                " · " +
                uses(s.uses!) +
                " · last used " +
                s.lastUsed!.slice(0, 10),
            ),
        ),
        "Not used in this window:",
        r.unused.map((s) => s.name).join(", ") || "None.",
        ...breakdown(r),
      ].join("\n");
    },
  }),
  operation({
    name: "invite",
    admin: true,
    title: "Invite people",
    effect: "write",
    description:
      "Invite people by email. Assign teams after they join with save_team.",
    input: inviteInput,
    run: async ({ db, access, sender, origin }, { emails }) => {
      const r = await deliver(db, sender, access.userId, async () => ({
        emails,
      }));
      return [
        "Invited " +
          [...new Set(emails)].join(", ") +
          ". Each invite lasts 7 days.",
        ...r.unsent.map(
          (e) =>
            "Send " +
            e +
            " this link: " +
            origin +
            "/join/" +
            r.invites.find((i) => i.email === e)!.token,
        ),
      ].join("\n");
    },
  }),
  operation({
    name: "update_member",
    admin: true,
    title: "Update a member",
    effect: "replace",
    description:
      "Change a role, cancel an invite or remove a member. Removal cannot be undone and takes away access to every skill and stack here.",
    input: z.object({
      email: email.describe("The person's email."),
      role: api.workspace.shape.role
        .optional()
        .describe("The member's new role."),
      remove: z
        .boolean()
        .optional()
        .describe("True to remove the member or cancel the invite."),
    }),
    run: ({ db, access, sender }, { email, role, remove }) =>
      db.transaction(async (tx) => {
        const { workspaceId } = await memberContext(tx, access.userId, true);
        if (role ? remove !== undefined : remove !== true)
          throw new SkillError(
            400,
            "Give exactly one of role or remove: true.",
          );
        const { people } = await directory(tx, workspaceId);
        const p = people.find((p) => p.email.toLowerCase() === email);
        if (p) {
          await changeMember(tx, workspaceId, p.id, async () => role ?? null);
          return role
            ? p.name +
                " is now " +
                (role === "admin" ? "an admin." : "a member.")
            : "Removed " + p.name + " from the workspace.";
        }
        const i = (await inviteList(tx, workspaceId, sender)).invites.find(
          (i) => i.email === email,
        );
        if (i && remove) {
          await cancelInvite(tx, workspaceId, i.id);
          return "Cancelled the invite for " + email + ".";
        }
        if (i)
          throw new SkillError(400, "Change the role after this person joins.");
        throw new SkillError(
          404,
          "No member or invite with that email. Call get_workspace to see who is here.",
        );
      }),
  }),
  operation({
    name: "save_team",
    admin: true,
    title: "Save a team",
    effect: "replace",
    description: "Create or rename a team and add or remove members by email.",
    input: z.object({
      name: api.named.shape.name.describe("The team's name."),
      new_name: api.named.shape.name.optional().describe("A new team name."),
      add_members: z.array(email).optional().describe("Emails to add."),
      remove_members: z.array(email).optional().describe("Emails to remove."),
    }),
    run: (
      { db, access },
      { name, new_name, add_members = [], remove_members = [] },
    ) =>
      db.transaction(async (tx) => {
        const { workspaceId } = await memberContext(tx, access.userId, true);
        const { teams, people } = await directory(tx, workspaceId);
        const t =
          teams.find((t) => t.name === name) ??
          (await createTeam(tx, workspaceId, name));
        const ids = new Set(t.members.map((p) => p.id));
        const resolve = (e: string) => {
          const p = people.find((p) => p.email.toLowerCase() === e);
          if (!p)
            throw new SkillError(
              400,
              e +
                " is not a workspace member. Call get_workspace to see who is here.",
            );
          return p.id;
        };
        const added = [];
        for (const e of add_members) {
          const id = resolve(e);
          if (!ids.has(id)) {
            ids.add(id);
            added.push(e);
          }
        }
        for (const e of remove_members) {
          const id = resolve(e);
          if (!t.members.some((m) => m.id === id) || !ids.delete(id))
            throw new SkillError(
              400,
              e + " is not on " + name + ". Choose a team member.",
            );
        }
        await changeTeam(tx, workspaceId, t.id, async () => ({
          name: new_name,
          memberIds:
            added.length || remove_members.length ? [...ids] : undefined,
        }));
        return (
          "Saved " +
          (new_name ?? name) +
          " with " +
          countMembers(ids.size) +
          "." +
          (added.length ? " Added: " + added.join(", ") + "." : "") +
          (remove_members.length
            ? " Removed: " + remove_members.join(", ") + "."
            : "") +
          (new_name && new_name !== name ? " Renamed from " + name + "." : "")
        );
      }),
  }),
  operation({
    name: "update_workspace",
    admin: true,
    title: "Update workspace settings",
    effect: "replace",
    description: "Rename the workspace or allow or block public links.",
    input: z.object({
      name: api.createWorkspace.shape.name
        .optional()
        .describe("The new workspace name."),
      public_links: z
        .boolean()
        .optional()
        .describe("Whether to allow public links."),
    }),
    run: ({ db, access }, { name, public_links }) =>
      db.transaction(async (tx) => {
        if (!name && public_links === undefined)
          throw new SkillError(400, "Give a name or public_links setting.");
        await changeWorkspace(tx, access.userId, {
          name,
          publicLinks: public_links,
        });
        return [
          name ? "Renamed the workspace to " + name + "." : "",
          public_links === undefined
            ? ""
            : "Public links are now " +
              (public_links ? "allowed." : "blocked."),
        ]
          .filter(Boolean)
          .join(" ");
      }),
  }),
];
