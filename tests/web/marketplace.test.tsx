import { afterEach, expect, test, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import type { z } from "zod";
import type { marketplaceState } from "../../web/pages/marketplace";
import { App } from "../../web/app";
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const fullName = "brackenmoor/agent-plugins";
const chosen: z.infer<typeof marketplaceState> = {
  fullName,
  status: "pull request open",
  prUrl: "https://github.com/" + fullName + "/pull/14",
  stacks: [{ id: "delivery", name: "eng-starter" }],
  reviews: [],
  connections: [
    {
      platform: "Sample CLI",
      audience: "person",
      docs: "https://example.org/docs",
      instruction: "sample add " + fullName,
    },
  ],
};
const empty: typeof chosen = {
  ...chosen,
  status: "not set up",
  fullName: null,
  prUrl: null,
  stacks: [],
  connections: [],
};
function open({
  patch = "@@ -1 +1 @@\n-old\n+new",
  state = chosen,
  role = "admin",
  githubEnabled = true,
  connected = true,
  writable = true,
  published = false,
  path = "/integrations",
}: {
  patch?: string;
  state?: Partial<typeof chosen>;
  role?: string;
  githubEnabled?: boolean;
  connected?: boolean;
  writable?: boolean;
  published?: boolean;
  path?: string;
} = {}) {
  const writes: unknown[] = [];
  const responses: Record<string, unknown> = {
    session: {
      githubEnabled,
      workspace: { id: "team", name: "Brackenmoor", role },
      user: { id: "user", name: "Sample User", email: "user@example.org" },
      legal: null,
      emailLink: "log",
      devSignIn: false,
      providers: [],
    },
    stacks: [{ name: "eng-starter" }],
    agents: [],
    "stacks/eng-starter": {
      name: "eng-starter",
      description: "Workspace tools",
      skills: [],
      needs: [],
      canDelete: false,
      level: "use",
      published,
    },
    "stacks/eng-starter/access": {
      level: "use",
      canChangeAccess: false,
      canDelete: false,
      grants: [
        {
          kind: "workspace",
          name: "Brackenmoor",
          id: "team",
          level: "use",
          detail: "",
        },
      ],
    },
    "stacks/eng-starter/repos": { repos: [] },
    "stacks/eng-starter/repos/delivery": {
      id: "delivery",
      folder: "plugins/eng-starter",
      fullName,
      pr: null,
      status: "current",
      skills: [
        {
          name: "run-tests",
          latest: 2,
          latestSemver: "0.1.1",
          base: 1,
          baseSemver: "0.1.0",
          status: "edited",
          patch,
        },
      ],
    },
    "github/repos": connected
      ? [
          {
            installationId: "1",
            account: "brackenmoor",
            repos: [
              {
                id: null,
                repoId: "1",
                fullName,
                problems: [],
                syncedAt: null,
                skillCount: 0,
              },
            ],
          },
        ]
      : [],
    "marketplace/available": {
      repos:
        connected && writable
          ? [
              { fullName: "brackenmoor/tools", public: false },
              { fullName, public: true },
            ]
          : [],
    },
    marketplace: { ...chosen, ...state },
  };
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (init.method === "PUT") {
      const data = JSON.parse(String(init.body));
      writes.push(data);
      return Response.json(data.fullName ? chosen : empty);
    }
    if (
      init.method === "POST" &&
      url === "/api/stacks/eng-starter/repos/delivery/skills/run-tests/reset"
    ) {
      writes.push(url);
      return Response.json({
        id: "delivery",
        folder: "plugins/eng-starter",
        fullName,
        pr: null,
        status: "current",
        skills: [
          {
            name: "run-tests",
            latest: 2,
            latestSemver: "0.1.1",
            base: 2,
            baseSemver: "0.1.1",
            status: "current",
          },
        ],
      });
    }
    return Response.json(responses[url.slice(5)] ?? []);
  });
  render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );
  return writes;
}
test("publish to a public repository, copy an app command and confirm before turning off", async () => {
  const user = userEvent.setup();
  const writes = open({ state: empty });
  await user.click(await screen.findByText("Choose repo"));
  await user.click(screen.getByRole("button", { name: /agent-plugins/ }));
  await user.click(screen.getByText("Open pull request"));
  expect((await screen.findByText("Pull request #14")).closest("a")?.href).toBe(
    chosen.prUrl,
  );
  expect(writes).toEqual([{ fullName }]);
  expect(
    within(screen.getByText("Marketplace").closest("tr")!).queryByText(
      "Connect",
    ),
  ).toBeNull();
  await user.click(screen.getByText("Connect apps"));
  const app = await screen.findByText("Sample CLI");
  expect(app.closest("a")?.href).toBe("https://example.org/docs");
  await user.click(within(app.closest("a")!.parentElement!).getByText("Copy"));
  expect(await navigator.clipboard.readText()).toBe("sample add " + fullName);
  await user.keyboard("{Escape}");
  await user.click(screen.getByText("Change"));
  expect(await screen.findByText("Choose marketplace repo")).toBeTruthy();
  await user.click(screen.getByText("Cancel"));
  await user.click(screen.getByText("Turn off"));
  expect(await screen.findByText("The plugins stay in the repo.")).toBeTruthy();
  expect(writes.length).toBe(1);
  await user.click(within(screen.getByRole("dialog")).getByText("Turn off"));
  await screen.findByText("Choose repo");
  expect(writes).toEqual([{ fullName }, { fullName: null }]);
});
test("up to date with no shared stacks", async () => {
  open({ state: { status: "up to date", stacks: [], prUrl: null } });
  await screen.findByText("Up to date");
  expect(
    screen.getByText(
      "None yet. Share a stack with the workspace to publish it.",
    ),
  ).toBeTruthy();
});
test("returns to integrations for a published marketplace without reviews", async () => {
  open({ path: "/integrations/marketplace" });
  await screen.findByText("Connect apps");
});
test.each(["@@ -1 +1 @@\n-old\n+new", ""])(
  "reviews a marketplace edit with SKILL.md patch %j",
  async (patch) => {
    const user = userEvent.setup();
    const writes = open({
      patch,
      state: {
        ...chosen,
        status: "needs review",
        reviews: [
          { stack: "eng-starter", repoId: "delivery", skill: "run-tests" },
        ],
      },
    });
    await screen.findByText("Needs a look");
    await user.click(screen.getByText("Review"));
    await screen.findByText("Edited here", { selector: "h2" });
    expect(
      screen.getByRole("button", { name: "eng-starter/run-tests" }),
    ).toBeTruthy();
    expect(screen.getByText("Plugin marketplace")).toBeTruthy();
    await user.click(screen.getByText("Use shared version"));
    await screen.findByText("Needs a look");
    expect(writes).toEqual([
      "/api/stacks/eng-starter/repos/delivery/skills/run-tests/reset",
    ]);
  },
);
test.each([
  { githubEnabled: false, marker: "Page not found" },
  { role: "member", marker: "Page not found" },
  { connected: false, marker: "Connect GitHub" },
  { writable: false, marker: "Not connected" },
])("hides marketplace for %o", async (opts) => {
  open({ ...opts, state: empty });
  await screen.findByText(opts.marker);
  expect(screen.queryByText("Plugin marketplace")).toBeNull();
});
test("configured marketplace stays available without selectable repos", async () => {
  open({ connected: false, writable: false });
  expect(await screen.findByText("Turn off")).toBeTruthy();
});
test.each([true, false])("stack publication %s", async (published) => {
  open({
    published,
    path: "/stacks/eng-starter" + (published ? "?tab=repos" : ""),
  });
  await screen.findByText("Shared with");
  expect(!!screen.queryByText("Plugin marketplace")).toBe(published);
});
