import { expect, test } from "vitest";
import { saveNotes } from "../server/operations/notes.js";

const clean = {
  name: "outline",
  description: "the and for with use when this that",
  instructions: "",
  needs: [],
};
test("checks description, instruction length and missing tools at their boundaries", () => {
  const notes = (
    description: string,
    instructions: string,
    needs: unknown[] = [],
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
