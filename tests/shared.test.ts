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
