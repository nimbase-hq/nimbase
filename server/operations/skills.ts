import { isChatApp } from "../../shared/agents.js";
import { retirementNote } from "../../shared/skills.js";
import { importNudge, syncNudge } from "./import-nudge.js";
import { searchSkills } from "./search.js";
import { commandOnlySkills, editableStack, saveIntoStack } from "../stacks.js";
import { skill, stack as stackTable, skillUse } from "../db/schema.js";
import { eq } from "drizzle-orm";
import {
  accessLine,
  commandLineNotice,
  sharing,
  skillLine,
  needLines,
} from "./display.js";
import { operation } from "./define.js";
import { uploadToken, downloadToken } from "../uploads.js";
import { z } from "zod";
import { versionRef, agentSave, skillName } from "../../shared/skills.js";
import {
  changesSinceUse,
  historyVersion,
  header,
  needsPath,
  readNeeds,
  importedMetadata,
  skillAccessRoutes,
  skillPermission,
  stackStatus,
  skillSummaries,
  history,
  listSkills,
  readSkill,
  saveSkill,
  SkillError,
} from "../skills.js";
import { saveNotes } from "./notes.js";
function historyLine(v: Awaited<ReturnType<typeof history>>[number]) {
  return `v${v.semver} · ${v.message} · ${v.authorName}${v.authorAgent ? " (" + v.authorAgent + ")" : ""}`.replace(
    /\s+/gu,
    " ",
  );
}
const name = skillName.describe("The skill's name, as find_skills lists it.");
export const skillOperations = [
  operation({
    name: "find_skills",
    effect: "read",
    title: "Find skills",
    description:
      "List the team's skills with their descriptions. Call it before starting a task to see whether the team has a skill for it.",
    input: z.object({
      stack: skillName.optional().describe("List the skills in this stack."),
      query: z
        .string()
        .optional()
        .describe(
          "Words about the task. Skills matching more of them come first. Leave out to list every skill.",
        ),
    }),

    run: async ({ access: a, db, agent }, { query, stack }) => {
      let off = false;
      if (stack) {
        const p = await skillPermission(db, a, stack, stackTable).catch((e) => {
          if (e instanceof SkillError && e.status === 404)
            throw new SkillError(
              404,
              "Stack not found. Call list_stacks to see your stacks.",
            );
          throw e;
        });
        const [state] = await db
          .select({ on: stackStatus(a).on })
          .from(stackTable)
          .where(eq(stackTable.id, p.id));
        off = !state.on;
      }
      const skills = await listSkills(db, a, false, false, "catalog");
      const all = skills.filter((s) =>
        stack ? s.stacks?.includes(stack) : s.reachesAgents || s.offStack,
      );
      const matches = query?.trim() ? searchSkills(all, query) : all;
      const fallback = matches.length === 0 && all.length > 0;
      const rows = fallback ? all : matches;
      const listed = rows.filter((s) => stack || s.reachesAgents);
      const commands = isChatApp(agent)
        ? await commandOnlySkills(db, a, listed)
        : new Set<string>();
      const lines = listed.map(skillLine);
      if (fallback)
        lines.unshift(
          `No skill matches "${query}". All ${lines.length} skills:`,
        );
      if (off)
        lines.unshift(
          stack +
            " is off for you, so your agents do not get these skills. Turn it on with set_stack_on only if the person agrees, or tell them you did.",
        );
      const hidden = rows.filter((s) => s.offStack);
      if (!stack && hidden.length) {
        if (lines.length) lines.push("");
        lines.push(
          "Not listed: " +
            hidden.length +
            (hidden.length === 1
              ? " skill in a stack that is off for you ("
              : " skills in stacks that are off for you (") +
            [...new Set(hidden.flatMap((s) => s.stacks ?? []))]
              .sort()
              .join(", ") +
            "). " +
            (hidden.length === 1
              ? "If it may fit, tell the person which stack it is in. Turn the stack on with set_stack_on"
              : "If one may fit, tell the person which stack it is in. Turn a stack on with set_stack_on") +
            " only if they agree, or tell them you did.",
        );
      }
      if (commands.size)
        lines.push(
          commandLineNotice(
            listed.filter((s) => commands.has(s.name)).map((s) => s.name),
          ),
        );
      return [
        lines.join("\n") || "No skills found.",
        ...(await importNudge(
          db,
          a,
          skills.some((s) => s.createdByMe),
        )),
        ...(await syncNudge(db, a, agent, skills)),
      ].join("\n\n");
    },
  }),
  operation({
    name: "use_skill",
    effect: "read",
    title: "Use a skill",
    description:
      "Load a skill's current name, version, instructions and the paths of its other files. Briefly name the skill and version when applying it. Pass file to read one of those files.",
    input: z.object({
      name: skillName.describe("The skill's name, as find_skills lists it."),
      file: z
        .string()
        .optional()
        .describe("Path of one of the skill's other files to read."),
    }),

    run: async ({ access: a, db, agent, origin, secret }, { name, file }) => {
      const skill = await readSkill(db, a, name, "connector");
      const note = retirementNote(skill, true);
      const prefix = note ? note + "\n" : "";
      const binary = skill.attachments.find((f) => f.path === file);
      if (binary)
        return (
          prefix +
          binaryNote(
            binary,
            origin,
            downloadToken(secret, {
              ...a,
              name,
              skillId: skill.skillId,
              hash: binary.hash,
              version: skill.version,
            }),
          )
        );
      const found =
        file === undefined
          ? undefined
          : skill.files.find((f) => f.path === file);
      if (file !== undefined && !found)
        throw new SkillError(404, "File not found.");
      let timeout: ReturnType<typeof setTimeout> | undefined;
      const changes = await Promise.race([
        (async () => {
          const rows = found
            ? []
            : await changesSinceUse(
                db,
                skill.skillId,
                skill.version,
                a.userId,
                agent,
              ).catch(() => []);
          await db
            .insert(skillUse)
            .values({ skillId: skill.skillId, userId: a.userId, agent })
            .execute()
            .catch(() => undefined);
          return rows;
        })(),
        new Promise<void>((resolve) => {
          timeout = setTimeout(resolve, 1000);
        }),
      ]).catch(() => undefined);
      clearTimeout(timeout);
      if (!found) {
        const instructions =
          "Nimbase skill: " +
          skill.name +
          " · v" +
          skill.semver +
          "\n\n" +
          (changes?.length
            ? [
                "Changed since you last used it:",
                ...changes.slice(0, 3).map((v) => "- " + historyLine(v)),
                ...(changes.length > 3
                  ? [
                      `And ${changes.length - 3} earlier change${changes.length === 4 ? "" : "s"}. See skill_history.`,
                    ]
                  : []),
                "",
                "",
              ].join("\n")
            : "") +
          (skill.needs.length
            ? [
                "Needs, check before you start:",
                ...needLines(skill.needs),
                "If one is missing, tell the person what to add before you begin. A need with two options is met by either.",
                "",
                "",
              ].join("\n")
            : "") +
          skill.instructions;
        const others = skill.files
          .map((f) => f.path)
          .filter((p) => p !== "SKILL.md" && p !== needsPath)
          .concat(skill.attachments.map(binaryLabel));
        return (
          prefix +
          (others.length
            ? instructions.trimEnd() +
              "\n\nOther files, read with use_skill and file:\n" +
              others.map((p) => "- " + p).join("\n")
            : instructions)
        );
      }
      return prefix + found.content;
    },
  }),
  operation({
    name: "get_skill",
    title: "Read a skill",
    effect: "read",
    description:
      "Inspect a skill before editing it. Read its instructions or one file without recording a use.",
    input: z.object({
      name,
      version: versionRef.optional().describe("The version to inspect."),
      file: z.string().optional().describe("Path of a file to read."),
    }),
    run: ({ db, access: a, origin, secret }, { name, version, file }) =>
      db.transaction(
        async (tx) => {
          const current = await readSkill(tx, a, name, "inspect");
          const note = retirementNote(current, true);
          const selected = version
            ? await historyVersion(tx, current.skillId, version)
            : current;
          const { files, attachments } = selected;
          if (file !== undefined) {
            const binary = attachments.find((f) => f.path === file);
            if (binary)
              return (
                (note ? note + "\n" : "") +
                binaryNote(
                  binary,
                  origin,
                  downloadToken(secret, {
                    ...a,
                    name,
                    skillId: current.skillId,
                    hash: binary.hash,
                    version:
                      "number" in selected ? selected.number : current.version,
                  }),
                )
              );
            const entry = files.find((f) => f.path === file);
            if (!entry) throw new SkillError(404, "File not found.");
            return (note ? note + "\n" : "") + entry.content;
          }
          const [summaryRow] = await skillSummaries(
            tx,
            a,
            false,
            false,
            [name],
            false,
            undefined,
            "show",
          );
          const stacks = summaryRow.stacks;
          const lines = [
            ...(note ? [note] : []),
            name +
              " · v" +
              (version
                ? selected.semver + " of v" + current.semver
                : current.semver) +
              " · you can " +
              current.access,
            "Description: " + importedMetadata(files).description,
          ];
          lines.push(
            accessLine(
              current.createdByMe,
              await skillAccessRoutes(tx, a, current.skillId),
            ),
          );
          if (stacks?.length) lines.push("Stacks: " + stacks.join(", "));
          lines.push(
            ...(await sharing(tx, skill, current.skillId, current.access)),
          );
          const source = summaryRow.source;
          if (source)
            lines.push(
              "Source: GitHub repo " +
                source.fullName +
                (source.writeBack
                  ? ", edits here go to GitHub by pull request"
                  : ", edited in GitHub"),
            );
          else if (current.origin)
            lines.push(
              "Source: Imported from " +
                current.origin.url +
                " at " +
                current.origin.sha,
            );
          if (source?.needsReview)
            lines.push(
              "Needs review" + (source.prUrl ? ": " + source.prUrl : ""),
            );
          if (current.offStack)
            lines.push(
              "Agents do not get this skill because the " +
                current.offStack +
                " stack is off for this person. Turn it on with set_stack_on only if they agree, or tell them you did.",
            );
          const needs = readNeeds(files);
          if (needs.length) lines.push("Needs:", ...needLines(needs));
          const others = files.filter((f) => f.path !== "SKILL.md");
          const instructions = files
            .find((f) => f.path === "SKILL.md")!
            .content.replace(header, "");
          lines.push("", others.length ? instructions.trimEnd() : instructions);
          if (others.length)
            lines.push(
              "",
              "Other files, read with get_skill and file:",
              ...others.map((f) => "- " + f.path),
            );
          lines.push(...attachments.map(binaryLabel));
          return lines.join("\n");
        },
        { isolationLevel: "repeatable read", accessMode: "read only" },
      ),
  }),
  operation({
    name: "save_skill",
    effect: "replace",
    title: "Save a skill",
    description:
      "Create a skill, or save a new version of an existing one. The save is live at once for everyone who can use the skill. For folders on disk, use upload_link. Read get_guide topic writing-skills first.",
    input: agentSave.extend({
      stack: skillName.optional().describe("The stack to add this skill to."),
      name: agentSave.shape.name.describe(
        "Lowercase letters, digits and single hyphens. Use an existing name to update that skill.",
      ),
      description: agentSave.shape.description.describe(
        "One or two sentences on what the skill does and when to use it.",
      ),
      instructions: agentSave.shape.instructions.describe(
        "The skill's instructions in Markdown, without front matter.",
      ),
      files: agentSave.shape.files.describe(
        "Extra text files to add or replace. Files not listed are kept.",
      ),
      needs: agentSave.shape.needs.describe(
        "Tools this skill relies on, such as an MCP server or a command-line tool. Replaces the current list. Leave out to keep it.",
      ),
      delete_files: agentSave.shape.delete_files.describe(
        "Paths of extra files to remove.",
      ),
      message: agentSave.shape.message.describe(
        "One line saying what changed.",
      ),
    }),
    run: async ({ access: a, db, agent, origin }, input) => {
      const { saved, added } = await saveIntoStack(
        db,
        a,
        input.name,
        input.stack,
        (tx) => saveSkill(tx, a, input.name, { kind: "agent", input }, agent),
      );
      if (saved.scan?.status === "pending")
        return (
          "Saved v" +
          saved.semver +
          " for admin review. Agents cannot use it yet."
        );
      const notes = saveNotes(
        saved,
        await listSkills(db, a, false, false, "catalog").catch(() => []),
      );
      return (
        "Saved v" +
        saved.semver +
        " at " +
        origin +
        "/skills/" +
        saved.name +
        (added ? " and added to " + input.stack + "." : "") +
        (notes.length ? "\n\nNotes:\n- " + notes.join("\n- ") : "")
      );
    },
  }),
  operation({
    name: "upload_link",
    effect: "replace",
    title: "Get an upload link",
    description: "Get a link to upload skill folders from disk.",
    input: z.object({
      stack: skillName
        .optional()
        .describe("The stack to receive each uploaded folder."),
    }),
    run: async ({ db, access: a, agent, origin, secret }, { stack }) => {
      if (stack) await editableStack(db, a, stack);
      const token = uploadToken(secret, a, agent, stack);
      return `Run this once for each skill folder (the folder that holds SKILL.md):\n\ntar -czf - -C <folder> . | curl -sS --data-binary @- -H 'X-Folder: <folder basename>' -H 'X-Message: <what changed, one line>' '${origin}/api/uploads/${token}'\n\nThe link works for 10 minutes. Each run prints what was saved. Use the CLI for archives over 4 MB.`;
    },
  }),
  operation({
    name: "skill_history",
    effect: "read",
    title: "Skill history",
    description:
      "List a skill's versions, newest first, with each change and its author.",
    input: z.object({ name }),

    run: async ({ access: a, db }, { name }) =>
      (await history(db, a, name, true))
        .map((v) => historyLine(v) + " · " + v.createdAt.toISOString())
        .join("\n"),
  }),
  operation({
    name: "restore_skill",
    effect: "replace",
    title: "Restore a skill",
    description:
      "Bring an earlier version of a skill back as the live version.",
    input: z.object({
      name,
      version: versionRef.describe(
        "Version from skill_history to restore, such as v0.1.0.",
      ),
    }),
    run: async ({ access: a, db, agent, origin }, { name, version }) => {
      const saved = await saveSkill(
        db,
        a,
        name,
        { kind: "restore", version },
        agent,
      );
      if (saved.scan?.status === "pending")
        return (
          "Saved v" +
          saved.semver +
          " for admin review. Agents cannot use it yet."
        );
      return "Saved v" + saved.semver + " at " + origin + "/skills/" + name;
    },
  }),
];

function binaryLabel(f: { path: string; size: number }) {
  return f.path + " (binary, " + f.size + " bytes)";
}
function binaryNote(
  f: { path: string; size: number },
  origin: string,
  token: string,
) {
  return (
    binaryLabel(f) +
    " · Download within 10 minutes: " +
    origin +
    "/api/downloads/" +
    token
  );
}
