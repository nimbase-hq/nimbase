import { needs } from "../shared/skills.js";
import { matchesAgent } from "../shared/agents.js";
import { expect, test } from "vitest";
import { healthSchema } from "../shared/health.js";
test.each(["pglite", "postgres"])("accepts %s", (database) => {
  expect(healthSchema.safeParse({ ok: true, database }).success).toBe(true);
});
test("rejects an unknown database", () => {
  expect(healthSchema.safeParse({ ok: true, database: "other" }).success).toBe(
    false,
  );
});

test.each([
  ["Claude-Code", "Claude Code", true],
  ["Claude-Code", "Claude", false],
  ["Claude", "Claude", true],
  ["codex-cli", "Codex", true],
  ["cursor", "Cursor", true],
  ["GitHub Copilot", "VS Code", true],
  ["VS Code Insiders", "VS Code", true],
  ["ChatGPT", "ChatGPT", true],
  ["Codex", "Other agent", false],
  ["Unlisted", "Other agent", true],
] as const)("matches %s against %s", (name, agent, expected) => {
  expect(matchesAgent(name, agent)).toBe(expected);
});

test("trims need names and enforces tool field limits", () => {
  expect(needs.parse([{ name: " tool " }])).toEqual([{ name: "tool" }]);
  for (const need of [
    { name: " " },
    { name: "x".repeat(65) },
    { name: "x", cli: "two\nlines" },
    { name: "x", description: "two\rlines" },
    { name: "x", mcp: "x".repeat(301) },
    { name: "x", cli: "x".repeat(101) },
    { name: "x", description: "x".repeat(201) },
  ])
    expect(needs.safeParse([need]).success).toBe(false);
});
