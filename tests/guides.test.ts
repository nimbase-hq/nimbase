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
