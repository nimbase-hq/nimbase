import {
  importFromGithub,
  updateSkillFromSource,
  updateStackFromSource,
} from "../imports.js";
import { z } from "zod";
import { kindNames, heldNotice, skillName } from "../../shared/skills.js";
import { skill, stack } from "../db/schema.js";
import { setPublicLink, shareResource, SkillError } from "../skills.js";
import { operation } from "./define.js";
const kind = z
  .enum(["skill", "stack"])
  .describe("Whether to change a skill or a stack.");
const name = skillName.describe("The skill or stack name.");
const editedPreview =
  "edited by your team. Update it too: your team's version stays in its history, and the result says how to merge the edits back.";
function teamEdit(name: string, version: string) {
  return (
    name +
    " had edits from your team. They are in version v" +
    version +
    ". Read it and the new version with get_skill, then call save_skill with a version that keeps both the upstream change and your team's edit."
  );
}
export const sharingOperations = [
  operation({
    name: "share",
    title: "Share a skill or stack",
    effect: "replace",
    description:
      "Change one recipient's access. If the person has not said who should get it, ask. Read get_guide topic sharing first.",
    input: z.object({
      kind,
      name,
      with: z
        .string()
        .min(1)
        .describe(
          "workspace for everyone, a member's email, or a team's name.",
        ),
      level: z
        .enum(["use", "edit", "none"])
        .describe("Use or edit access, or none to remove the grant."),
    }),
    run: async ({ db, access }, { kind, name, with: target, level }) => {
      const itemKind = await shareResource(
        db,
        access,
        name,
        target,
        level,
        kind === "skill" ? skill : stack,
      );
      if (itemKind && itemKind !== "skill")
        name = "the " + kindNames[itemKind] + " " + name;
      return level === "none"
        ? target + " no longer has access to " + name + "."
        : target + " can now " + level + " " + name + ".";
    },
  }),
  operation({
    name: "set_public_link",
    title: "Set a public link",
    effect: "replace",
    description:
      "The link works for people outside the workspace, so only create one when the person asks. Read get_guide topic sharing first.",
    input: z.object({
      kind,
      name,
      on: z.boolean().describe("Turn the public link on or off."),
    }),
    run: async ({ db, access, origin }, { kind, name, on }) => {
      try {
        const { token } = await setPublicLink(
          db,
          access,
          name,
          on,
          kind === "skill" ? skill : stack,
        );
        return on
          ? "Anyone with this link can view and download " +
              name +
              ": " +
              origin +
              (kind === "skill" ? "/s/" : "/k/") +
              token
          : "The public link for " + name + " is off.";
      } catch (error) {
        if (
          error instanceof SkillError &&
          error.message === "Public skill links are off."
        )
          throw new SkillError(
            403,
            "Public links are off, and an admin can allow them in the workspace settings.",
          );
        throw error;
      }
    },
  }),
  operation({
    name: "import_from_github",
    effect: "replace",
    title: "Import from GitHub",
    description:
      "Import from a public GitHub link. When the person asks to import a link, import it and report what came in, what was skipped and what was left out. Use dry_run when they ask what a link contains, or when you must choose among its skills. Read get_guide topic importing first.",
    input: z.object({
      url: z.string().describe("Public GitHub link to import."),
      names: z
        .array(skillName)
        .optional()
        .describe("Import only these skills or subagents."),
      stack: skillName.optional().describe("Create a stack with this name."),
      allow_code: z
        .string()
        .optional()
        .describe(
          "Confirmation code from the latest refusal, after the person approves the listed files.",
        ),
      dry_run: z
        .boolean()
        .optional()
        .describe("List what the link contains without importing anything."),
    }),
    run: async (
      { db, access, origin, fetcher = fetch },
      { url, names, stack, dry_run, allow_code },
    ) => {
      const result = await importFromGithub(
        db,
        access,
        { url, names, allow_code, stack: stack ? { name: stack } : undefined },
        !!dry_run,
        fetcher,
        true,
      );
      if (result.kind === "Marketplace")
        return [
          "Marketplace of plugins",
          ...result.web.plugins.map((p) =>
            [p.name, p.url || p.reason].join(" · "),
          ),
          "Call import_from_github again with one plugin's link.",
        ].join("\n");
      const value = result.web;
      const left = Object.entries(result.leftOut ?? {})
        .filter(([, count]) => count)
        .map(([part, count]) => "Left out · " + part + " · " + count);
      if (result.runsAsStack)
        left.push("As a stack, runs code: " + result.runsAsStack + ".");
      if (result.carried?.running.description)
        left.push("Runs code: " + result.carried.running.description + ".");
      if (result.carried)
        for (const part of ["hooks", "agents", "commands", "rules"] as const)
          if (result.carried[part])
            left.push("Carried · " + part + " · " + result.carried[part]);
      const agents =
        value.subagents ??
        value.skills
          ?.filter(
            (s) =>
              s.kind === "agent" &&
              !s.reason &&
              (!names || names.includes(s.name)),
          )
          .map((s) => s.name) ??
        [];
      const agentLine = agents.length
        ? ["Subagents: " + agents.join(", ")]
        : [];
      if (value.skills)
        return [
          result.kind,
          ...value.skills
            .filter((s) => !names || names.includes(s.name))
            .map((s) =>
              [
                s.name,
                s.description,
                stack && s.reusable
                  ? "Add existing " +
                    (s.kind === "agent" ? "subagent" : "skill") +
                    " to stack"
                  : s.reason,
                ...s.skipped,
                ...s.notes,
              ]
                .filter(Boolean)
                .join(" · "),
            ),
          ...agentLine,
          ...(stack ? ["Create stack · " + stack] : []),
          ...(names ?? [])
            .filter((n) => !value.skills.some((s) => s.name === n))
            .map((n) => n + " · Skill not found."),
          ...left,
        ].join("\n");
      return [
        ...(agents.length && value.imported.length === agents.length
          ? []
          : [
              "Imported " +
                (value.imported.length - agents.length) +
                (value.imported.length - agents.length === 1
                  ? " skill."
                  : " skills."),
            ]),
        ...agentLine,
        ...value.imported
          .filter((name) => !agents.includes(name))
          .map((name) => name + " · " + origin + "/skills/" + name),
        ...(value.stack
          ? ["Stack · " + origin + "/stacks/" + value.stack]
          : []),
        ...value.skipped,
        ...value.notes.map((s) => [s.name, ...s.notes].join(" · ")),
        ...left,
      ].join("\n");
    },
  }),
  operation({
    name: "update_from_source",
    effect: "replace",
    title: "Update from source",
    description:
      "Pull changes from the original GitHub link. Run it with dry_run to see what changed. Updating a skill your team edited is safe: the team's version stays in history and the result says how to merge it back. Read get_guide topic importing first.",
    input: z.object({
      kind,
      name,
      allow_code: z
        .string()
        .optional()
        .describe(
          "Confirmation code from the latest refusal, after the person approves the listed files.",
        ),
      dry_run: z.boolean().optional().describe("Preview upstream changes."),
      add: z.array(skillName).optional().describe("Stack skills to add."),
      update: z.array(skillName).optional().describe("Stack skills to update."),
      decline: z
        .array(skillName)
        .optional()
        .describe(
          "Keep carried files and decline their subagent conversion offers.",
        ),
      remove: z.array(skillName).optional().describe("Stack skills to remove."),
    }),
    run: async (
      { db, access, origin, fetcher = fetch },
      { kind, name, dry_run, ...choices },
    ) => {
      if (kind === "skill") {
        if (choices.add || choices.update || choices.remove || choices.decline)
          throw new SkillError(
            400,
            "Use add, update and remove only with a stack.",
          );
        const result = await updateSkillFromSource(
          db,
          access,
          name,
          fetcher,
          !!dry_run,
          true,
        );
        if (dry_run) {
          if (!result.edited) return result.message;
          return result.message === "Changed upstream."
            ? "Changed upstream · " + editedPreview
            : result.message + " · edited by your team";
        }
        if (result.message === "Already up to date.") return result.message;
        return [
          result.message + " " + origin + "/skills/" + name,
          ...(result.edited ? [teamEdit(name, result.semver)] : []),
        ].join("\n");
      }
      const { web, applied, edits, remaining } = await updateStackFromSource(
        db,
        access,
        name,
        choices,
        !!dry_run,
        fetcher,
        true,
      );
      if ("added" in web) {
        const skills = web.differs
          ? [
              ...web.added.map((s) => ["Added", s] as const),
              ...web.changed.map((s) => ["Changed", s] as const),
              ...web.removed.map((s) => ["Removed", s] as const),
            ]
              .map(([action, s]) =>
                action === "Changed" && s.edited && !s.reason
                  ? [s.name, "changed upstream", editedPreview].join(" · ")
                  : [
                      action,
                      s.name,
                      "conversion" in s && s.conversion
                        ? "Becomes a subagent"
                        : "",
                      s.edited ? "edited by your team" : "",
                      s.reason,
                    ]
                      .filter(Boolean)
                      .join(" · "),
              )
              .join("\n")
          : "Already up to date.";
        return [
          skills,
          ...(web.codeChanges?.length
            ? [heldNotice(web.groups), web.listing, ...web.codeChanges]
            : []),
          web.pluginFilesChanged ? "Plugin files changed upstream." : "",
        ]
          .filter(Boolean)
          .join("\n");
      }
      return [
        applied.length
          ? "Updated " + name + " · " + origin + "/stacks/" + name
          : remaining || web.skipped.length
            ? "No changes applied."
            : "Already up to date.",
        ...applied,
        ...web.skipped,
        ...edits.map((e) => teamEdit(e.name, e.semver)),
      ].join("\n");
    },
  }),
];
