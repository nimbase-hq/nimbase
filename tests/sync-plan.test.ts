import { expect, test } from "vitest";
import { planItem } from "../shared/sync/plan.js";
const copy = (path: string) => [{ path, content: path }];
const a = copy("a"),
  b = copy("b");
test.each([
  ["nothing", a, a, a, "write"],
  ["advance", [], a, a, "write"],
  ["advance", undefined, a, a, "read"],
  ["take", a, a, b, "read"],
  ["send", a, b, a, "write"],
  ["nothing", a, b, a, "read"],
  ["send", undefined, a, undefined, "write"],
  ["nothing", undefined, a, undefined, "read"],
  ["merge", undefined, a, b, "write"],
  ["conflict", [], a, [{ path: "a", content: "b" }], "read"],
] as const)("%s", (kind, base, team, remote, access) =>
  expect(
    planItem(base && [...base], team, remote && [...remote], access).kind,
  ).toBe(kind),
);
