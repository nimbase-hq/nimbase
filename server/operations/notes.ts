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
  skill: Summary & { instructions: string; needs: readonly unknown[] },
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
