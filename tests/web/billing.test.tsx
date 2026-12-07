import { afterEach, expect, test, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Billing } from "../../web/components/billing";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("estimating a larger or smaller team preserves the actual plan and seats", async () => {
  const fetch = vi.fn(async () =>
    Response.json({
      enabled: true,
      members: 2,
      organization: false,
      ready: false,
      portal: true,
    }),
  );
  vi.stubGlobal("fetch", fetch);
  render(<Billing workspaceId="example" />);
  const user = userEvent.setup();
  const cost = await screen.findByLabelText("Estimated monthly cost");
  const less = screen.getByRole("button", { name: "Fewer people" });
  const more = screen.getByRole("button", { name: "More people" });
  expect(cost.textContent).toContain("US$40");
  await user.click(less);
  expect(cost.textContent).toContain("US$0");
  await user.click(more);
  await user.click(more);
  expect(cost.textContent).toContain("US$50");
  for (let n = 5; n > 1; n--) await user.click(less);
  expect(less.hasAttribute("disabled")).toBe(true);
  expect(screen.getByText(/2 of 3 people/)).toBeTruthy();
  expect(fetch).toHaveBeenCalledTimes(1);
  await user.click(screen.getByRole("button", { name: "Contact sales" }));
  expect(
    screen.getByRole("textbox", { name: "What does your team need?" }),
  ).toBeTruthy();
});
