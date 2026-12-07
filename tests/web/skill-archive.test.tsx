import { expect, test } from "vitest";
import { zipSync, strToU8 } from "fflate";
import { readArchive } from "../../web/lib/skill-archive";

function doc(name: string) {
  return strToU8(
    "---\nname: " + name + "\ndescription: Prepare notes\n---\nNotes",
  );
}
function archive(files: Record<string, Uint8Array>, visible: string[] = []) {
  return readArchive(
    new File([new Uint8Array(zipSync(files))], "skills.zip"),
    visible,
  );
}
test.each(["", "nested/notes/"])(
  "reads a single skill in %s",
  async (prefix) => {
    expect(
      await archive({ [prefix + "SKILL.md"]: doc("notes") }),
    ).toMatchObject([{ name: "notes", status: "New" }]);
  },
);
test("groups outer folders, ignores resource files and validates each skill", async () => {
  const rows = await archive(
    {
      "one/deep/notes/SKILL.md": doc("notes"),
      "one/deep/notes/sub/SKILL.md": doc("sub"),
      "one/deep/notes/.DS_Store": new Uint8Array([0]),
      "one/deep/notes/._doc": new Uint8Array([0]),
      ".git/SKILL.md": doc("git"),
      "__MACOSX/old/SKILL.md": doc("old"),
      "review/SKILL.md": doc("review"),
      "bad/SKILL.md": strToU8("bad"),
      "wrong/SKILL.md": doc("other"),
    },
    ["review"],
  );
  expect(rows.map((r) => [r.name, r.status, r.checked])).toEqual([
    ["bad", "Invalid", false],
    ["notes", "New", true],
    ["review", "Name taken", false],
    ["wrong", "Invalid", false],
  ]);
  expect(rows[1].files.map((f) => f.path)).toEqual([
    "SKILL.md",
    "sub/SKILL.md",
  ]);
});
test.each([
  [
    "200 files",
    Object.fromEntries(
      Array.from({ length: 200 }, (_, i) => [String(i), new Uint8Array()]),
    ),
  ],
  ["1 MB", { big: new Uint8Array(1048577).fill(32) }],
  [
    "4 MB",
    Object.fromEntries(
      Array.from({ length: 4 }, (_, i) => [
        String(i),
        new Uint8Array(1048576).fill(32),
      ]),
    ),
  ],
  ["UTF-8", { binary: new Uint8Array([255]) }],
] as const)("rejects a skill exceeding %s", async (reason, extra) => {
  const rows = await archive({
    "bad/SKILL.md": doc("bad"),
    "good/SKILL.md": doc("good"),
    ...Object.fromEntries(
      Object.entries(extra).map(([p, b]) => ["bad/" + p, b]),
    ),
  });
  expect(rows[0].reason).toContain(reason);
  expect(rows[1].checked).toBe(true);
});
test("bounds archive expansion", async () => {
  await expect(
    archive({ huge: new Uint8Array(16 * 1048576 + 1) }),
  ).rejects.toThrow("16 MB");
});
