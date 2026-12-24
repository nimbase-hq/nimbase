import { afterEach, expect, test, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Security } from "../../web/components/security";
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
test("reviews the pinned file as plain text and approves its immutable id", async () => {
  const user = userEvent.setup();
  const state = {
    eligible: true,
    policy: "review",
    pending: [
      {
        id: "snapshot",
        name: "weekly",
        version: "0.2.0",
        author: "Pine",
        findings: [
          {
            rule: "override",
            path: "SKILL.md",
            line: 5,
            message: "Review instructions.",
          },
        ],
      },
    ],
    events: [],
  };
  const send = vi
    .fn()
    .mockResolvedValueOnce(Response.json(state))
    .mockResolvedValueOnce(
      Response.json({
        files: [{ path: "SKILL.md", content: "<b>Untrusted text</b>" }],
      }),
    )
    .mockResolvedValueOnce(Response.json({ ...state, pending: [] }));
  vi.stubGlobal("fetch", send);
  render(<Security />);
  await user.click(await screen.findByRole("button", { name: "Review" }));
  expect(send.mock.calls[1][0]).toBe("/api/skills/weekly/versions/0.2.0");
  await user.click(
    await screen.findByText("SKILL.md", { selector: "summary bdi" }),
  );
  expect(screen.getByText("<b>Untrusted text</b>")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Approve v0.2.0" }));
  expect(JSON.parse(send.mock.calls[2][1].body)).toEqual({
    id: "snapshot",
    decision: "approved",
  });
  expect(screen.queryByText(/Awaiting review/)).toBeNull();
});
