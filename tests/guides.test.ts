import { z } from "zod";
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { guides } from "../server/mcp/guide.js";
import { operations } from "../server/operations.js";

test("guide and plugin references belong to the connector", () => {
  const names = new Set(
    operations.flatMap((op) => [op.name, ...Object.keys(op.input.shape)]),
  );
  const plugin = readFileSync(
    "plugins/nimbase/skills/team-skills/SKILL.md",
    "utf8",
  );
  for (const op of operations)
    for (const field of Object.values(op.input.shape))
      if (field instanceof z.ZodEnum)
        for (const option of field.options) names.add(String(option));
  for (const text of [...Object.values(guides), plugin])
    for (const [word] of text.matchAll(/\b[a-z]+(?:_[a-z]+)+\b/g))
      expect(names.has(word), word).toBe(true);
});

test("laptop imports are offered once and require consent", () => {
  expect(guides.onboarding).toContain("npx -y nimbase@latest import --dry-run");
  expect(guides.onboarding).toContain(
    "ask the person to allow it or run it themselves",
  );
  expect(guides.onboarding).toContain(
    "Do not search skill folders by hand or upload skills one at a time unless they ask you to",
  );
  expect(guides.onboarding).toContain("Only on a yes");
  expect(guides.onboarding).toContain("without asking again this session");
  expect(guides.onboarding).toContain("Skills page only if they ask");
  expect(guides.onboarding).toContain("wait for them to approve sign-in");
  expect(guides["local-files"]).toContain(
    "if they asked to keep their skill files up to date",
  );
  for (const guide of [guides.onboarding, guides["local-files"]]) {
    expect(guide).toContain("approve running that command outside the sandbox");
    expect(guide).toContain("npx -y nimbase@latest auto-sync");
  }
  expect(guides.onboarding).toContain("including any Codex review step");
  expect(guides["local-files"]).toContain("auto-sync --off");
  expect(guides.importing).toContain("nimbase import");
  expect(guides["local-files"]).toContain("nimbase import --dry-run");
  expect(guides["local-files"]).toContain(
    "npx -y nimbase@latest sync --yes when they agree",
  );
});

test("connected skill edits depend on the repo setting", () => {
  expect(guides.importing).toContain("When an admin turns on two-way sync");
  expect(guides.importing).toContain("one pull request");
});
