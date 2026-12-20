import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";
import { PluginFiles } from "../../web/components/plugin-files";
import { Files } from "../../web/pages/skill";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const empty = {
  hooks: 0,
  agents: 0,
  commands: 0,
  other: 0,
  rules: 0,
  paths: [],
  hasHooks: false,
};
test.each([
  [{ agents: 3, commands: 4 }, "Also includes 3 subagents and 4 commands."],
  [
    { hooks: 2, agents: 3, commands: 4, rules: 1, other: 1 },
    "Also includes 2 hooks, 3 subagents, 4 commands and 2 other files.",
  ],
  [{ rules: 1 }, "Also includes 1 other file."],
] as const)("summarises stack files %j", (counts, line) => {
  const hasHooks = "hooks" in counts;
  render(
    <PluginFiles
      source="stacks/kit"
      summary={{ ...empty, ...counts, paths: ["file"], hasHooks }}
    />,
  );
  expect(screen.getByText(line)).toBeTruthy();
  expect(screen.getByRole("button", { name: "View files" })).toBeTruthy();
  expect(!!screen.queryByText(/Hooks run commands/)).toBe(hasHooks);
});
test("empty stack has no plugin controls", () => {
  const { container } = render(
    <PluginFiles source="stacks/kit" summary={empty} />,
  );
  expect(container.childElementCount).toBe(0);
});
test("opens plugin files and displays the selected content", async () => {
  const user = userEvent.setup();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) =>
      Response.json({
        content: url.endsWith("two.md") ? "Second file" : "First file",
      }),
    ),
  );
  render(
    <PluginFiles
      source="public/stacks/link"
      summary={{
        ...empty,
        agents: 2,
        paths: ["agents/one.md", "agents/two.md"],
      }}
    />,
  );
  await user.click(screen.getByText("View files"));
  const dialog = within(screen.getByRole("dialog", { name: "Plugin files" }));
  expect(await dialog.findByText("First file")).toBeTruthy();
  await user.click(dialog.getByText("two.md"));
  expect(await dialog.findByText("Second file")).toBeTruthy();
});
test("binary skill rows offer a download and keep the text viewer open", () => {
  render(
    <Files
      source="skills/art"
      data={{
        instructions: "Sample instructions",
        files: [{ path: "SKILL.md", content: "Sample instructions" }],
        attachments: [
          { path: "fonts/type.woff", size: 184 * 1024, hash: "a".repeat(64) },
        ],
      }}
    />,
  );
  expect(screen.getByText("184 KB")).toBeTruthy();
  expect(
    screen.getByRole("link", { name: "Download" }).getAttribute("href"),
  ).toBe("/api/skills/art/attachments/" + "a".repeat(64));
  expect(screen.queryByRole("button", { name: "type.woff" })).toBeNull();
  expect(screen.getByText("Sample instructions")).toBeTruthy();
});
