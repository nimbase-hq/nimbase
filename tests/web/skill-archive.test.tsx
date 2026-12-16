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

test.each(["", "bundle/"])(
  "imports declared plugin skills and their inherited needs at %s",
  async (prefix) => {
    const files = {
      ".codex-plugin/plugin.json": strToU8(
        JSON.stringify({ skills: "pack", mcpServers: "./config/tools.json" }),
      ),
      ".mcp.json": strToU8("{"),
      "config/tools.json": strToU8(
        JSON.stringify({
          mcpServers: {
            ledger: {
              command: "ledger",
              args: ["serve"],
              env: { TOKEN: "private" },
            },
          },
        }),
      ),
      "pack/notes/SKILL.md": doc("notes"),
      "pack/notes/own/SKILL.md": doc("own"),
      "pack/notes/own/nimbase.json": strToU8('{"needs":[]}'),
      "pack/review/SKILL.md": doc("review"),
      "pack/review/agents/openai.yaml": strToU8(
        "dependencies: {tools: [{type: mcp, value: tracker}]}",
      ),
      "outside/SKILL.md": doc("outside"),
    };
    const rows = await archive(
      Object.fromEntries(
        Object.entries(files).map(([path, data]) => [prefix + path, data]),
      ),
    );
    expect(rows.map((r) => [r.name, r.status])).toEqual([
      ["notes", "New"],
      ["own", "New"],
      ["review", "New"],
    ]);
    const config = rows.map(
      (row) => row.files.find((f) => f.path === "nimbase.json")?.content,
    );
    expect(JSON.parse(config[0]!)).toEqual({
      needs: [{ name: "ledger", mcp: "ledger serve" }],
    });
    expect(config.slice(1)).toEqual(['{"needs":[]}', undefined]);
  },
);

test("marketplace ZIP skills inherit servers from their own plugin", async () => {
  const files: Record<string, Uint8Array> = {
    "marketplace.json": strToU8(
      JSON.stringify({
        plugins: ["one", "two"].map((name) => ({ name, source: "./" + name })),
      }),
    ),
  };
  for (const name of ["one", "two", "unlisted"]) {
    files[name + "/plugin.json"] = strToU8("{}");
    files[name + "/mcp.json"] = strToU8(
      JSON.stringify({ mcpServers: { tracker: { command: name } } }),
    );
    files[name + "/skills/" + name + "/SKILL.md"] = doc(name);
  }
  const rows = await archive(files);
  expect(
    rows.map((row) => [
      row.name,
      JSON.parse(row.files.find((f) => f.path === "nimbase.json")!.content)
        .needs,
    ]),
  ).toEqual([
    ["one", [{ name: "tracker", mcp: "one" }]],
    ["two", [{ name: "tracker", mcp: "two" }]],
  ]);
});

test("imports only skills declared by root marketplace entries in a ZIP", async () => {
  const rows = await archive({
    "marketplace.json": strToU8(
      JSON.stringify({
        plugins: ["one", "two"].map((name) => ({
          name,
          source: "./",
          skills: ["./packs/" + name],
        })),
      }),
    ),
    "packs/one/SKILL.md": doc("one"),
    "packs/two/SKILL.md": doc("two"),
    "packs/extra/SKILL.md": doc("extra"),
  });
  expect(rows.map((row) => row.name)).toEqual(["one", "two"]);
});
