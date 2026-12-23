import { expect, test } from "vitest";
import { saveNotes } from "../server/operations/notes.js";

const clean = {
  name: "outline",
  description: "the and for with use when this that",
  instructions: "",
  needs: [],
  files: [],
  attachments: [],
};
test("checks description, instruction length and missing tools at their boundaries", () => {
  const notes = (
    description: string,
    instructions: string,
    needs: { name: string }[] = [],
  ) => saveNotes({ ...clean, description, instructions, needs }, []);
  expect(notes(clean.description, Array(500).fill("AMCP").join("\n"))).toEqual(
    [],
  );
  expect(
    notes(
      "one two three four five six seven",
      Array(501).fill("MCP").join("\n"),
    ),
  ).toEqual([
    expect.stringContaining("description is short"),
    expect.stringContaining("501 lines"),
    expect.stringContaining("lists no needs"),
  ]);
  expect(notes(clean.description, "mcp__calendar")).toHaveLength(1);
  expect(notes(clean.description, "MCP", [{ name: "calendar" }])).toEqual([]);
});
test("ranks up to two other skills including a half-overlap", () => {
  const notes = saveNotes(clean, [
    clean,
    { name: "draft", description: "outline" },
    { name: "outline-outline", description: "" },
    { name: "draft-outline", description: "" },
    { name: "revise", description: "outline draft" },
  ]);
  expect(notes).toEqual([
    expect.stringContaining("close to outline-outline."),
    expect.stringContaining("close to draft."),
  ]);
  expect(
    saveNotes(clean, [{ name: "revise", description: "outline draft" }]),
  ).toEqual([]);
});

test("checks relative links and paths against the saved version", () => {
  const instructions = [
    "[one](./one.md#part)",
    "`assets/two.png`",
    "`scripts/three.sh`",
    "`custom/four.txt`",
    "[again](one.md)",
    "`custom/exists.txt`",
    "[binary](photo.png)",
    "`unknown/no.txt`",
    "`references/noextension`",
    ...[
      "https://host/file",
      "#here",
      "/root",
      "~/file",
      "$dir/file",
      "../up",
      "assets/../file",
      "a b",
      "<file>",
      "x>y",
      "*.txt",
      "{file}",
    ].map((path) => `[ignore](${path})`),
  ].join(" ");
  expect(
    saveNotes(
      {
        ...clean,
        instructions,
        files: [
          "custom/exists.txt",
          "assets/exists.png",
          "scripts/exists.sh",
        ].map((path) => ({ path })),
        attachments: [{ path: "photo.png" }],
      },
      [],
    ),
  ).toEqual([
    "The instructions point to missing files: one.md, assets/two.png, scripts/three.sh and 1 more. Add the files or update the paths.",
  ]);
});
test("checks tool names and matches declared server names without case", () => {
  expect(
    saveNotes(
      {
        ...clean,
        needs: [{ name: "Field Notes" }],
        instructions:
          "mcp__chat_ai_Field-Notes__read mcp__nimbase__find_skills mcp__nimbase__missing mcp__calendar__read mcp__calendar__write",
      },
      [],
    ),
  ).toEqual([
    "The instructions use unlisted MCP servers: calendar. Add them to needs or update the instructions.",
    "The instructions name unknown Nimbase tools: missing. Update the tool names.",
  ]);
});

test.each(["```", "~~~"])("ignores paths inside %s fences", (fence) => {
  expect(
    saveNotes(
      {
        ...clean,
        instructions: [fence + "text", "[missing](file.txt)", fence].join("\n"),
      },
      [],
    ),
  ).toEqual([]);
});
test.each([
  "[Title](url)",
  "`references/file.md`",
  "`assets/file.txt`",
  "`scripts/run.sh`",
])("ignores %s without a skill path", (instructions) => {
  expect(saveNotes({ ...clean, instructions }, [])).toEqual([]);
});
