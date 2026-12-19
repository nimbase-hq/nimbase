import { afterEach, expect, test, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Invite, sendInvites } from "../../web/components/invite";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("edits, validates and counts invite recipients", async () => {
  const user = userEvent.setup();
  render(<Invite close={vi.fn()} refresh={vi.fn()} />);
  const input = screen.getByRole("textbox", { name: "Emails" });
  const button = (name: string) =>
    screen.getByRole<HTMLButtonElement>("button", { name });
  expect(button("Send invites").disabled).toBe(true);
  await user.type(input, "a@example.com,A@example.com{Enter}");
  expect(button("Remove a@example.com")).toBeTruthy();
  expect(button("Send invite").disabled).toBe(false);
  await user.type(input, "b@example.com{Enter}");
  expect(button("Remove b@example.com")).toBeTruthy();
  expect(button("Send 2 invites").disabled).toBe(false);
  await user.keyboard("{Backspace}");
  expect(button("Send invite").disabled).toBe(false);
  await user.paste("bad; b@example.com, c@example.com\nA@example.com");
  expect(screen.getByRole("alert").textContent).toBe("bad isn't an email");
  expect(button("Send 3 invites").disabled).toBe(true);
  await user.click(button("Remove bad"));
  expect(button("Send 3 invites").disabled).toBe(false);
});

test("posts only valid email addresses", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValue(Response.json({ email: true, invites: [], unsent: [] }));
  vi.stubGlobal("fetch", fetch);
  await sendInvites(["a@example.com", "invalid"]);
  expect(fetch).toHaveBeenCalledWith(
    "/api/invites",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ emails: ["a@example.com"] }),
    }),
  );
});
