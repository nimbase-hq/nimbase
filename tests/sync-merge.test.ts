import { expect, test } from "vitest";
import { mergeCopy, sameCopy, type Copy } from "../shared/sync/merge.js";
import { planItem } from "../shared/sync/plan.js";
const text = (content: string): Copy => [{ path: "guide", content }];
const binary = (hash: string): Copy => [{ path: "guide", hash, size: 1 }];
const a = text("first\nmiddle\nlast\n"),
  b = text("new\nmiddle\nlast\n"),
  c = text("first\nmiddle\nend\n");
const rows: [string, Copy, Copy, Copy, Copy, boolean][] = [
  ["team edit", a, b, a, b, false],
  ["remote edit", a, a, c, c, false],
  ["same edit", a, b, b, b, false],
  ["different lines", a, b, c, text("new\nmiddle\nend\n"), false],
  [
    "overlap",
    text("old"),
    text("two"),
    text("one"),
    text("<<<<<<< laptop\none\n=======\ntwo\n>>>>>>> team"),
    true,
  ],
  [
    "trailing newline",
    text("old"),
    text("old\n"),
    text("old"),
    text("old\n"),
    false,
  ],
  ["add", [], a, [], a, false],
  ["delete", a, a, [], [], false],
  ["binary edit", binary("a"), binary("b"), binary("a"), binary("b"), false],
  ["binary overlap", binary("a"), binary("b"), binary("c"), binary("b"), true],
  ["text to binary", a, a, binary("x"), binary("x"), false],
  ...([text, binary].flatMap((make) => [
    [make.name + " team deletes", make("a"), [], make("b"), make("b"), true],
    [make.name + " remote deletes", make("a"), make("b"), [], make("b"), true],
  ]) as typeof rows),
];
test.each(rows)("%s", (_, base, team, local, files, conflict) => {
  expect(
    mergeCopy(base, team, local, { remote: "laptop", nimbase: "team" }),
  ).toEqual({ files, conflict, paths: conflict ? ["guide"] : [] });
});
test("one trailing newline compares equal", () =>
  expect(sameCopy(text("old"), text("old\n"))).toBe(true));

test("mode-only edits combine with content edits and survive content conflicts", () => {
  const base = text("old");
  const enabled = [{ ...base[0], executable: true }];
  const labels = { remote: "repo", nimbase: "team" };
  expect(sameCopy(base, enabled)).toBe(false);
  expect(mergeCopy(base, text("new"), enabled, labels).files).toEqual([
    { ...text("new")[0], executable: true },
  ]);
  expect(
    mergeCopy(
      base,
      [{ ...text("left")[0], executable: true }],
      text("right"),
      labels,
    ),
  ).toMatchObject({ conflict: true, files: [{ executable: true }] });
});
test("deleting a legacy file wins over a newly discovered mode", () => {
  const base = text("old");
  expect(
    planItem(base, [], [{ ...base[0], executable: true }], "write"),
  ).toMatchObject({ kind: "merge", files: [] });
});
test("deleting a file conflicts with a chmod on the other side", () => {
  const base = [{ ...text("old")[0], executable: false }];
  const enabled = [{ ...base[0], executable: true }];
  expect(
    mergeCopy(base, enabled, [], { remote: "repo", nimbase: "team" }),
  ).toEqual({ files: enabled, conflict: true, paths: ["guide"] });
});
