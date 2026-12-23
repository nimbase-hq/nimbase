import { operationList } from "../operation-list.js";
import { posix } from "node:path";
import { tokens } from "./search.js";

type Summary = { name: string; description: string };
const stop = new Set(
  "the and for with use when this that from into your you are any all skill skills".split(
    " ",
  ),
);
function words(skill: Summary) {
  return new Set(
    tokens(skill.name + " " + skill.description).filter(
      (w) => w.length >= 3 && !stop.has(w),
    ),
  );
}
export function saveNotes(
  skill: Summary & {
    instructions: string;
    needs: readonly { name: string }[];
    files: readonly { path: string }[];
    attachments: readonly { path: string }[];
  },
  others: Summary[],
) {
  const notes: string[] = [];
  if ((skill.description.match(/\S+/gu) ?? []).length < 8)
    notes.push(
      "The description is short. Say what the skill does and when to use it, so agents pick it at the right time.",
    );
  const lines = skill.instructions.split(/\r\n|[\r\n]/u).length;
  if (lines > 500)
    notes.push(
      `The instructions run to ${lines} lines. Move detail into extra files and point to them, so the skill loads quickly.`,
    );
  if (!skill.needs.length && /mcp__|\bMCP\b/u.test(skill.instructions))
    notes.push(
      "The instructions mention MCP tools but the skill lists no needs. Add them with needs so agents can check before they start.",
    );
  const paths = new Set(
    [...skill.files, ...skill.attachments].map((file) => file.path),
  );
  const folders = new Set(
    [...paths]
      .filter((path) => path.includes("/"))
      .map((path) => path.split("/")[0]),
  );
  const missing = new Set<string>();
  let fence = "";
  const prose = skill.instructions
    .split(/\r\n|[\r\n]/u)
    .filter((line) => {
      const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/u.exec(line);
      if (fence) {
        if (marker && marker[1].startsWith(fence) && !marker[2].trim())
          fence = "";
        return false;
      }
      if (marker && !(marker[1][0] === "`" && marker[2].includes("`"))) {
        fence = marker[1];
        return false;
      }
      return true;
    })
    .join("\n");
  for (const match of prose.matchAll(
    /\[[^\]\n]*\]\(([^)\n]+)\)|`([^`\n]+)`/gu,
  )) {
    const target = (match[1] ?? match[2]).split("#")[0];
    if (
      !target ||
      (match[1] && !target.includes("/") && !posix.extname(target).slice(1)) ||
      /^(?:[a-z][a-z\d+.-]*:|[~$/])|[\s<>*{\\]/iu.test(target) ||
      target.split("/").includes("..")
    )
      continue;
    const path = posix.normalize(target);
    if (
      match[2] &&
      (!path.includes("/") ||
        !folders.has(path.split("/")[0]) ||
        !posix.extname(path))
    )
      continue;
    if (!paths.has(path)) missing.add(path);
  }
  if (missing.size) {
    const list =
      [...missing].slice(0, 3).join(", ") +
      (missing.size > 3 ? ` and ${missing.size - 3} more` : "");
    notes.push(
      `The instructions point to missing files: ${list}. Add the files or update the paths.`,
    );
  }
  const normalize = (name: string) =>
    name.toLowerCase().replace(/[^a-z0-9]/gu, "");
  const servers = new Set<string>(),
    tools = new Set<string>();
  for (const [, server, tool] of skill.instructions.matchAll(
    /\bmcp__([\w-]+?)__([\w-]+)/gu,
  )) {
    if (
      normalize(server) !== "nimbase" &&
      skill.needs.length &&
      !skill.needs.some(
        (need) =>
          normalize(need.name) &&
          normalize(server).includes(normalize(need.name)),
      )
    )
      servers.add(server);
    if (server === "nimbase" && !operationList().some((op) => op.name === tool))
      tools.add(tool);
  }
  if (servers.size)
    notes.push(
      `The instructions use unlisted MCP servers: ${[...servers].join(", ")}. Add them to needs or update the instructions.`,
    );
  if (tools.size)
    notes.push(
      `The instructions name unknown Nimbase tools: ${[...tools].join(", ")}. Update the tool names.`,
    );
  const own = words(skill);
  const matches = others
    .filter((other) => other.name !== skill.name)
    .map((other) => {
      const set = words(other);
      const common = [...set].filter((word) => own.has(word)).length;
      return {
        name: other.name,
        score: common / (own.size + set.size - common),
      };
    })
    .filter((row) => row.score >= 0.5)
    .sort((a, b) => b.score - a.score);
  for (const { name } of matches.slice(0, 2))
    notes.push(
      `Looks close to ${name}. If both do the same job, update that one instead or merge them.`,
    );
  return notes;
}
