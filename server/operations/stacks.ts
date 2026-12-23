import { changeTeam, directory, memberContext } from "../people.js";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { operation } from "./define.js";
import { stack, skill, githubRepo } from "../db/schema.js";
import {
  kindNames,
  kindCount,
  heldNotice,
  skillName,
  description,
  named,
} from "../../shared/skills.js";
import {
  access,
  requireWritable,
  lockWorkspace,
  skillPermission,
  SkillError,
} from "../skills.js";
import {
  createStack,
  setStackOn,
  stackDetail,
  listStacks,
  editableStack,
  stackMembers,
  appendSkill,
  replaceStack,
  writeStackMembers,
  localStack,
  deleteResource,
} from "../stacks.js";
import { sharing, skillLine, needLines } from "./display.js";
const name = skillName.describe("The stack's name.");
const names = z.array(skillName).optional();
export const stackOperations = [
  operation({
    name: "list_stacks",
    title: "List stacks",
    effect: "read",
    description: "List the stacks you can see and which ones are on for you.",
    input: z.object({}),
    run: async ({ db, access }) =>
      (await listStacks(db, access, true))
        .map((s) =>
          [
            s.name,
            s.on ? "on" : "off",
            s.agentCount || s.mcpCount
              ? [
                  kindCount(
                    "skill",
                    s.skillCount - (s.agentCount ?? 0) - (s.mcpCount ?? 0),
                  ),
                  kindCount("agent", s.agentCount ?? 0),
                  kindCount("mcp", s.mcpCount ?? 0),
                ]
                  .filter((c) => !c.startsWith("0 "))
                  .join(" · ")
              : kindCount("skill", s.skillCount),
            "you can " + s.level,
            s.description,
            ...(s.isNew ? ["new"] : []),
            ...(s.runs ? ["Runs code: " + s.runs + "."] : []),
            ...(s.held ? [s.held] : []),
            ...(s.connected ? ["from GitHub"] : []),
          ].join(" · "),
        )
        .join("\n") || "No stacks yet.",
  }),
  operation({
    name: "get_stack",
    title: "Read a stack",
    effect: "read",
    description: "Inspect a stack and its skills in order.",
    input: z.object({ name }),
    run: ({ db, access: a }, { name }) =>
      db.transaction(async (tx) => {
        const p = await skillPermission(tx, a, name, stack),
          s = await stackDetail(tx, a, p);
        const lines = [
          name +
            " · " +
            (s.on ? "on" : "off") +
            " for you · you can " +
            s.level,
          "Description: " + s.description,
          ...(await sharing(tx, stack, p.id, p.level)),
        ];
        if (s.connection) {
          const [repo] = await tx
            .select({
              name: githubRepo.fullName,
              writeBack: githubRepo.writeBack,
            })
            .from(githubRepo)
            .where(eq(githubRepo.id, s.connection.id));
          lines.push(
            "Source: GitHub repo " +
              repo.name +
              (repo.writeBack
                ? ", stack edited in GitHub; skill edits here go to GitHub by pull request"
                : ", edited in GitHub"),
          );
        } else if (s.origin)
          lines.push(
            "Source: Imported from " +
              s.origin.url +
              " at " +
              s.origin.sha?.slice(0, 7),
          );
        const mixed = s.skills.some((v) => v.kind && v.kind !== "skill");
        lines.push(
          ...(s.skills.length
            ? [
                mixed ? "Items, in order:" : "Skills, in order:",
                ...s.skills.map(
                  (v, i) =>
                    i +
                    1 +
                    ". " +
                    skillLine(v) +
                    (v.kind === "agent"
                      ? " · Subagent"
                      : v.kind === "mcp"
                        ? " · MCP server"
                        : mixed
                          ? " · skill"
                          : ""),
                ),
              ]
            : ["No skills yet."]),
        );
        const f = s.pluginFiles;
        if (f.paths.length)
          lines.push(
            `Plugin files: ${f.hooks} hook configs, ${f.agents} subagents, ${f.commands} commands, ${f.rules} rules, ${f.other} other.`,
            f.paths.join(", "),
          );
        if (f.running.description)
          lines.push("Runs code: " + f.running.description + ".");
        if (s.held)
          lines.push(
            heldNotice("groups" in s.held ? s.held.groups : undefined),
          );
        if (s.needs.length)
          lines.push("Needs across these skills:", ...needLines(s.needs));
        return lines.join("\n");
      }),
  }),
  operation({
    name: "save_stack",
    title: "Save a stack",
    effect: "replace",
    description:
      "Create a stack or change its description, skills or order. Fields you leave out are kept. Read get_guide topic building-a-stack first.",
    input: z.object({
      name,
      description: description
        .optional()
        .describe("What the stack is for. Required for a new stack."),
      add_skills: names.describe("Skills to append."),
      remove_skills: names.describe("Skills to remove."),
      order: names.describe("Skills to put first, in order."),
    }),
    run: (
      { db, access: a, origin },
      { name, description, add_skills = [], remove_skills = [], order = [] },
    ) =>
      db.transaction(async (tx) => {
        await lockWorkspace(tx, a.workspaceId);
        const { id } = await editableStack(tx, a, name).catch(async (e) => {
          if (!(e instanceof SkillError) || e.status !== 404) throw e;
          if (!description)
            throw new SkillError(400, "Give a description to create a stack.");
          return createStack(tx, a, { name, description });
        });
        await replaceStack(tx, a, id, description);
        const added = [];
        for (const n of add_skills)
          if (await appendSkill(tx, a, id, n)) added.push(n);
        const previous = await stackMembers(tx, id);
        const missing = (n: string) =>
          new SkillError(
            400,
            n + " is not in " + name + ". Choose a skill in the stack.",
          );
        const policy = await access(tx, a);
        const visible = new Map(
          (await stackMembers(tx, id, false, policy.scope)).map((m) => [
            m.name,
            m,
          ]),
        );
        for (const n of [...remove_skills, ...order]) {
          const member = visible.get(n);
          if (!member) throw missing(n);
          requireWritable(member);
        }
        const members = new Map(previous.map((m) => [m.name, m.skillId]));
        for (const n of remove_skills) {
          if (!members.delete(n)) throw missing(n);
          visible.delete(n);
        }
        for (const n of order) if (!members.has(n)) throw missing(n);
        const sorted = [...new Set([...order, ...members.keys()])];
        if (remove_skills.length || order.length)
          await writeStackMembers(
            tx,
            id,
            sorted.map((n) => members.get(n)!),
            previous,
          );
        return (
          "Saved " +
          name +
          " with " +
          visible.size +
          (visible.size === 1 ? " skill" : " skills") +
          " at " +
          origin +
          "/stacks/" +
          name +
          "." +
          (added.length ? " Added: " + added.join(", ") + "." : "") +
          (remove_skills.length
            ? " Removed: " + remove_skills.join(", ") + "."
            : "")
        );
      }),
  }),
  operation({
    name: "set_stack_on",
    title: "Switch a stack on or off",
    effect: "write",
    description: "Turn a stack on or off for your own agents.",
    input: z.object({
      name,
      on: z
        .boolean()
        .describe("True to turn the stack on, false to turn it off."),
    }),
    run: async ({ db, access }, { name, on }) => {
      await setStackOn(db, access, name, on);
      return (
        name +
        " is now " +
        (on ? "on" : "off") +
        " for you. If the person did not ask for this, tell them."
      );
    },
  }),
  operation({
    name: "delete",
    title: "Delete a skill, stack or team",
    effect: "replace",
    description:
      "Delete a skill, stack or team when the person asks. Use kind skill for a named skill, subagent or MCP server. This cannot be undone.",
    input: z.object({
      kind: z
        .enum(["skill", "stack", "team"])
        .describe("The kind of item to delete."),
      name: named.shape.name.describe("The name of the item to delete."),
    }),
    run: ({ db, access: a }, { name, kind }) =>
      db.transaction(async (tx) => {
        if (kind === "team") {
          const m = await memberContext(tx, a.userId, true);
          const t = (await directory(tx, m.workspaceId)).teams.find(
            (t) => t.name === name,
          );
          if (!t)
            throw new SkillError(
              404,
              "Team not found. Call get_workspace to see your teams.",
            );
          await changeTeam(tx, m.workspaceId, t.id, null);
          return (
            "Deleted the team " + name + ". Its members stay in the workspace."
          );
        }
        const valid = skillName.safeParse(name);
        if (!valid.success)
          throw new SkillError(400, valid.error.issues[0].message);
        await lockWorkspace(tx, a.workspaceId);
        const resource = kind === "stack" ? stack : skill;
        const p = await skillPermission(tx, a, name, resource);
        if (resource === stack) await localStack(tx, p.id);
        await deleteResource(tx, resource, p);
        return (
          "Deleted the " +
          (p.kind ? kindNames[p.kind] : kind) +
          " " +
          name +
          "." +
          (kind === "stack" ? " Its skills were kept." : "")
        );
      }),
  }),
];
