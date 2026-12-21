import { needs, nextVersion, versionRef } from "../shared/skills.js";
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

test("edits only owned metadata and derives a missing description from the body", async () => {
  const { editDocument, importDocument } =
    await import("../shared/skill-document.js");
  const file = {
    path: "SKILL.md",
    content:
      "---\nlicense: 'Sample' # retained\nname: sample\nmetadata: {revision: 3}\n---\n# Prepare notes",
  };
  expect(importDocument([file])).toEqual({
    name: "sample",
    description: "Prepare notes",
    notes: ["Added a description"],
  });
  expect(editDocument(file.content, "sample", "Edited", "New body")).toBe(
    "---\nlicense: 'Sample' # retained\nname: sample\nmetadata: { revision: 3 }\ndescription: Edited\n---\nNew body",
  );
});

test("keeps the original file when only the registry description is shortened", async () => {
  const { importDocument } = await import("../shared/skill-document.js");
  const content =
    "---\r\nname: brief\r\ndescription: '" +
    "long ".repeat(240).trim() +
    "'\r\n---\r\nBody\r\n";
  const files = [{ path: "SKILL.md", content }];
  expect(importDocument(files)).toEqual({
    name: "brief",
    description: "long ".repeat(205).trim(),
    notes: ["Shortened the description"],
  });
  expect(files[0].content).toBe(content);
});

test.each(["", "\n"])(
  "preserves the imported front matter separator %j on edit",
  async (separator) => {
    const { editDocument, importDocument } =
      await import("../shared/skill-document.js");
    const original =
      "---\nname: fern\ndescription: Notes\n---\n" + separator + "Body";
    const file = { path: "SKILL.md", content: original };
    importDocument([file]);
    expect(file.content).toBe(original);
    expect(editDocument(original, "leaf", "Updated", "Changed")).toBe(
      "---\nname: leaf\ndescription: Updated\n---\n" + separator + "Changed",
    );
    expect(editDocument("", "leaf", "Updated", "Changed")).toContain(
      "---\n\nChanged",
    );
  },
);

test("keeps the CRLF separator after front matter on edit", async () => {
  const { editDocument } = await import("../shared/skill-document.js");
  expect(
    editDocument(
      "---\r\nname: fern\r\ndescription: Notes\r\n---\r\n\r\nBody",
      "fern",
      "Notes",
      "Changed",
    ),
  ).toMatch(/---\r?\n\r\nChanged$/);
});

test.each(["children", "self and child", "self"])(
  "classifies a listed folder with catalog entries for %s",
  async (layout) => {
    const { repoShape } = await import("../shared/repo-shape.js");
    const folder = "vendor/team-a";
    const sources =
      layout === "children"
        ? ["plugins/x", "plugins/y"]
        : layout === "self"
          ? ["."]
          : [".", "plugins/y"];
    const catalog = (sources: string[]) =>
      JSON.stringify({
        plugins: sources.map((source) => ({
          name: source === "." ? "team-a" : source.split("/").at(-1),
          source: "./" + source,
        })),
      });
    const files = [
      { path: "marketplace.json", content: catalog([folder]) },
      { path: folder + "/marketplace.json", content: catalog(sources) },
      ...(layout === "children"
        ? []
        : [{ path: folder + "/plugin.json", content: '{"name":"team-a"}' }]),
      ...sources.map((source) => ({
        path: [folder, source === "." ? "" : source, "skills/leaf/SKILL.md"]
          .filter(Boolean)
          .join("/"),
        content: "Leaf",
      })),
    ];
    const shape = await repoShape(
      files,
      folder,
      (p) => p,
      (f) => Buffer.from(f.content),
    );
    if (layout === "self") expect(shape.kind).toBe("Plugin");
    else
      expect(shape).toMatchObject({
        kind: "Marketplace",
        plugins: sources.map((source) => ({
          name: source === "." ? "team-a" : source.split("/").at(-1),
        })),
      });
  },
);

test("starts at 0.1.0 and bumps one component, resetting lower components", () => {
  expect(nextVersion(undefined, "major")).toBe("0.1.0");
  expect(nextVersion("0.3.9")).toBe("0.3.10");
  expect(nextVersion("0.3.9", "minor")).toBe("0.4.0");
  expect(nextVersion("0.3.9", "major")).toBe("1.0.0");
});

test.each([3, "3", "v3", "0.1.0", "v0.1.0"])(
  "accepts version reference %s",
  (reference) => {
    expect(versionRef.parse(reference)).toBe(String(reference));
  },
);
