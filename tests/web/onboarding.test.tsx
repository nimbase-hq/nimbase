import { afterEach, expect, test, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { importPrompt } from "../../web/lib/agent-setup";
import { Welcome } from "../../web/pages/welcome";
import { PromptCopy } from "../../web/components/prompt-copy";
import { AgentChooser } from "../../web/components/connect-dialog";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test("failed clipboard access exposes the full prompt for manual copying", async () => {
  const user = userEvent.setup();
  vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(
    new Error("Denied"),
  );
  render(<PromptCopy prompt="Use the team's release checklist." />);
  await user.click(screen.getByRole("button", { name: "Copy prompt" }));
  expect(await screen.findByRole("alert")).toBeTruthy();
  const prompt = screen.getByRole<HTMLTextAreaElement>("textbox", {
    name: "Prompt to copy manually",
  });
  expect(prompt.value).toBe("Use the team's release checklist.");
  await user.click(prompt);
  expect(prompt.selectionEnd).toBe(prompt.value.length);
  expect(screen.queryByText(/Copied —/)).toBeNull();
});

test("agent tabs work from the keyboard", async () => {
  const user = userEvent.setup();
  render(<AgentChooser />);
  screen.getByRole("tab", { name: "Coding agents" }).focus();
  await user.keyboard("{ArrowRight}");
  expect(
    screen.getByRole("tab", { name: "AI chat" }).getAttribute("aria-selected"),
  ).toBe("true");
  expect(screen.getByRole("button", { name: /^ChatGPT/ })).toBeTruthy();
  expect(screen.queryByRole("button", { name: /^Codex/ })).toBeNull();
});

test("welcome recovers from failed activity checks without losing import progress", async () => {
  const user = userEvent.setup();
  let failing = false;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      failing
        ? Response.json({ message: "Unavailable" }, { status: 503 })
        : Response.json({ import: null, connected: true, agents: ["Codex"] }),
    ),
  );
  render(
    <MemoryRouter>
      <Welcome />
    </MemoryRouter>,
  );
  await screen.findByText("Finding your skills");
  failing = true;
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
  });
  expect(await screen.findByRole("alert")).toBeTruthy();
  failing = false;
  await user.click(screen.getByRole("button", { name: "Retry" }));
  await act(async () => {});
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByText("Finding your skills")).toBeTruthy();
});

const found = {
  found: 24,
  total: 24,
  imported: 0,
  skipped: 0,
  current: null,
  folders: ["~/.claude/skills", "~/.agents/skills"],
  done: false,
  updatedAt: "2026-01-01T00:00:00Z",
};
function mount(agents: string[], run: unknown = null) {
  vi.stubGlobal("fetch", async () =>
    Response.json({ connected: true, agents, import: run }),
  );
  render(
    <MemoryRouter>
      <Welcome />
    </MemoryRouter>,
  );
}
test.each([
  ["Claude Code", "Answer Claude Code when it asks."],
  ["Codex", "Answer Codex when it asks."],
  ["Cursor", "Paste the prompt into Cursor to start."],
  ["VS Code", "Paste the prompt into VS Code to start."],
])("shows the next action for %s", async (agent, hint) => {
  const user = userEvent.setup();
  mount(["ChatGPT", agent, "Claude Code"]);
  await screen.findByRole("heading", { name: "Bring in your skills" });
  expect(screen.getByText(agent + " connected")).toBeTruthy();
  expect(screen.getByText(hint)).toBeTruthy();
  expect(screen.getByText("Finding your skills")).toBeTruthy();
  expect(screen.getByText("Import as private skills")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Invite your team" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Copy prompt" }));
  expect(await navigator.clipboard.readText()).toBe(importPrompt);
});
test("reports found skills and their folders before confirmation", async () => {
  mount(["Codex"], { ...found, found: 1 });
  await screen.findByText("1 skill found");
  expect(screen.getByText("Answer Codex to import them.")).toBeTruthy();
  expect(screen.getByText("~/.claude/skills").parentElement?.textContent).toBe(
    "In ~/.claude/skills and ~/.agents/skills",
  );
  expect(screen.queryByRole("button", { name: "Copy prompt" })).toBeNull();
});
test("reports live import progress", async () => {
  mount(["Codex"], { ...found, imported: 9, current: "bug-triage" });
  const progress = await screen.findByRole("progressbar");
  expect(
    ["aria-valuemin", "aria-valuenow", "aria-valuemax"].map((attr) =>
      progress.getAttribute(attr),
    ),
  ).toEqual(["0", "9", "24"]);
  for (const label of [
    "Keep Codex open until it finishes.",
    "24 skills found",
    "Importing as private skills",
    "9 of 24",
    "bug-triage",
  ])
    expect(screen.getByText(label)).toBeTruthy();
});
test.each([
  {
    agent: "Codex",
    run: { ...found, done: true, imported: 22, skipped: 2 },
    labels: ["22 imported", "2 skipped"],
  },
  {
    agent: "Cursor",
    run: { ...found, found: 0 },
    labels: ["No skills found on this laptop", "0 imported"],
  },
  { agent: "ChatGPT", run: null, labels: ["ChatGPT connected"] },
])("finishes onboarding for $agent", async ({ agent, run, labels }) => {
  mount([agent], run);
  await screen.findByRole("heading", { name: "You're set up" });
  for (const label of labels) expect(screen.getByText(label)).toBeTruthy();
  expect(screen.getAllByRole("listitem")).toHaveLength(run ? 3 : 1);
  expect(screen.getByRole("button", { name: "View your skills" })).toBeTruthy();
  expect(
    screen.queryByRole("button", { name: /Explore Nimbase|Copy prompt/ }),
  ).toBeNull();
});
