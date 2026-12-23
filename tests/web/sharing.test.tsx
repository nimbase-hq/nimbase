import { repoList, repoDetail, repoChoices } from "../../web/dev/fixtures";
import { afterEach, test, expect, vi } from "vitest";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { App } from "../../web/app";
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const person = {
  id: "a",
  name: "Fern Vale",
  email: "fern@vale.example",
  role: "admin",
  teams: ["Design"],
};
const colleague = {
  id: "b",
  name: "Ash Vale",
  email: "ash@vale.example",
  role: "member",
  teams: [],
};
const team = { id: "t", name: "Design", members: [person] };
const workspace = { id: "w", name: "Vale", role: "admin" };
const session = {
  user: person,
  workspace,
  providers: ["github"],
  emailLink: "log",
  legal: null,
  devSignIn: false,
};
const detail = {
  needs: [],
  createdByMe: true,
  name: "review",
  description: "Review changes",
  version: 1,
  semver: "0.1.0",
  authorName: "Fern Vale",
  authorAgent: null,
  createdAt: "2026-01-01T00:00:00Z",
  instructions: "Review",
  message: "Create",
  files: [],
};
const permission = {
  level: "edit",
  canDelete: true,
  canChangeAccess: true,
  grants: [],
};
function open(path: string, data: Record<string, unknown> = {}) {
  const routes: Record<string, unknown> = {
    invites: { email: true, invites: [] },
    session: session,
    people: [person, colleague],
    teams: [team],
    skills: [],
    "skills/review": detail,
    "skills/review/access": permission,
    "invites/token": { workspace: "Vale" },
    ...data,
  };
  const fetch = vi.fn(async (url: string, options: RequestInit) => {
    const key = url.slice(5);
    const value = routes[options.method + " " + key] ?? routes[key];
    if (value === undefined) throw Error("Unexpected request " + url);
    return value instanceof Response ? value.clone() : Response.json(value);
  });
  vi.stubGlobal("fetch", fetch);
  render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );
  return { user: userEvent.setup(), fetch, routes };
}
const button = (name: string | RegExp) => screen.findByRole("button", { name });
test("admin changes a role and sees the last admin refusal", async () => {
  const { user, fetch, routes } = open("/people", {
    "PATCH people/b": {},
    "PATCH people/a": Response.json(
      { message: "Keep one admin." },
      { status: 409 },
    ),
  });
  const row = await screen.findByRole("row", { name: /Ash Vale/ });
  await user.click(within(row).getByRole("button"));
  routes.people = [person, { ...colleague, role: "admin" }];
  await user.click(
    await screen.findByRole("menuitemcheckbox", { name: "Admin" }),
  );
  expect(fetch).toHaveBeenCalledWith(
    "/api/people/b",
    expect.objectContaining({ method: "PATCH", body: '{"role":"admin"}' }),
  );
  await user.click(
    within(await screen.findByRole("row", { name: /Fern Vale/ })).getByRole(
      "button",
    ),
  );
  expect(screen.getByText("Leave workspace")).toBeTruthy();
  await user.click(screen.getByRole("menuitemcheckbox", { name: "Member" }));
  expect((await screen.findByRole("alert")).textContent).toBe(
    "Keep one admin.",
  );
});
test("members see plain roles and team membership", async () => {
  const { fetch } = open("/people", {
    session: { ...session, workspace: { ...workspace, role: "member" } },
  });
  const row = await screen.findByRole("row", { name: /Fern Vale/ });
  expect(within(row).getByText("Design")).toBeTruthy();
  expect(within(row).getByText("Admin")).toBeTruthy();
  expect(within(row).queryByRole("button")).toBeNull();
  expect(screen.queryByRole("button", { name: "Invite" })).toBeNull();
  expect(fetch.mock.calls.some(([url]) => url === "/api/invites")).toBe(false);
});
test("sends invites and manages pending links", async () => {
  const email = "fern@brackenmoor.example";
  const list = {
    email: true,
    invites: [
      { id: "one", email, token: "link", expiresAt: "2020-01-01T00:00:00Z" },
    ],
  };
  const { user, routes, fetch } = open("/people", {
    "POST invites": { ...list, unsent: [email] },
    "POST invites/one/send": { ...list, unsent: [] },
    "DELETE invites/one": {},
  });
  await user.click(await button("Invite"));
  await user.type(await screen.findByLabelText("Emails"), email);
  routes.invites = list;
  await user.click(await button("Send invite"));
  expect(
    await screen.findByText(
      "Couldn't email " + email + ". Copy their link from the list.",
    ),
  ).toBeTruthy();
  routes["POST invites"] = { ...list, unsent: [] };
  await user.click(await button("Send invite"));
  expect(await button("Sent")).toBeTruthy();
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull(), {
    timeout: 3000,
  });
  await user.click(await button("Expired"));
  await user.click(await screen.findByText("Copy link"));
  expect(await navigator.clipboard.readText()).toBe(
    location.origin + "/join/link",
  );
  await user.click(await button("Expired"));
  await user.click(await screen.findByText("Resend invite"));
  expect(fetch).toHaveBeenCalledWith(
    "/api/invites/one/send",
    expect.objectContaining({ method: "POST" }),
  );
  await user.click(await button("Expired"));
  routes.invites = { email: true, invites: [] };
  await user.click(await screen.findByText("Cancel invite"));
  await waitFor(() => expect(screen.queryByText(email)).toBeNull());
});
test("creates a team with members and edits its name and membership", async () => {
  const { user, fetch, routes } = open("/people", {
    teams: [],
    "POST teams": team,
    "PATCH teams/t": team,
  });
  await user.click(await screen.findByRole("tab", { name: "Teams" }));
  expect(await screen.findByText("No teams yet.")).toBeTruthy();
  const newTeam = await button("New team");
  expect(newTeam.classList.contains("mb-4")).toBe(true);
  await user.click(newTeam);
  await user.type(screen.getByLabelText("Name"), "Design");
  await user.click(screen.getByLabelText("Fern Vale"));
  routes.teams = [team];
  await user.click(await button("Create"));
  expect(fetch).toHaveBeenCalledWith(
    "/api/teams/t",
    expect.objectContaining({
      body: JSON.stringify({ name: "Design", memberIds: ["a"] }),
    }),
  );
  expect(screen.getByRole("columnheader", { name: "Members" })).toBeTruthy();
  await user.click(await button("Design"));
  await user.clear(screen.getByLabelText("Name"));
  await user.type(screen.getByLabelText("Name"), "Studio");
  await user.click(screen.getByLabelText("Ash Vale"));
  await user.click(await button("Save"));
  expect(fetch).toHaveBeenCalledWith(
    "/api/teams/t",
    expect.objectContaining({
      body: JSON.stringify({ name: "Studio", memberIds: ["a", "b"] }),
    }),
  );
});
test("join offers configured sign-ins and preserves the return address", async () => {
  const { user, fetch } = open("/join/token", {
    session: { ...session, user: null, workspace: null, devSignIn: true },
    "POST auth/sign-in/social": Response.json(
      { message: "Unavailable" },
      { status: 503 },
    ),
  });
  expect(
    await screen.findByRole("heading", { name: "Join Vale" }),
  ).toBeTruthy();
  expect(await button("Continue as sample user")).toBeTruthy();
  await user.click(await button("Continue with GitHub"));
  expect(fetch).toHaveBeenCalledWith(
    "/api/auth/sign-in/social",
    expect.objectContaining({
      body: JSON.stringify({ provider: "github", callbackURL: "/join/token" }),
    }),
  );
});
test("joins a workspace", async () => {
  const { user } = open("/join/token", {
    "POST invites/token/accept": workspace,
  });
  await user.click(await button("Join"));
  expect(
    await screen.findByRole("heading", { name: "Connect your agent" }),
  ).toBeTruthy();
});
test("join displays a workspace conflict", async () => {
  const { user } = open("/join/token", {
    "POST invites/token/accept": Response.json(
      { message: "You already belong to Ridge." },
      { status: 409 },
    ),
  });
  await user.click(await button("Join"));
  expect((await screen.findByRole("alert")).textContent).toBe(
    "You already belong to Ridge.",
  );
});
test("invalid invite", async () => {
  open("/join/token", {
    "invites/token": Response.json(
      { message: "Invite not found." },
      { status: 404 },
    ),
  });
  expect(
    await screen.findByText("This invite link is no longer valid."),
  ).toBeTruthy();
  expect(
    screen.getByRole("link", { name: "Go to Nimbase" }).getAttribute("href"),
  ).toBe("/");
});
test("invites an unmatched email and shows its pending share in both access lists", async () => {
  const email = "reed@vale.example";
  const existing = {
    id: colleague.id,
    kind: "user",
    name: colleague.name,
    detail: colleague.email,
    level: "edit",
  };
  const { user, routes } = open("/skills/review", {
    "skills/review/access": { ...permission, grants: [existing] },
    "POST skills/review/invite-share": { unsent: [] },
  });
  await user.click(await button("Share"));
  const search = screen.getByLabelText("Add people, teams or emails");
  await user.type(search, colleague.email.toUpperCase());
  await screen.findByText("No people or teams found.");
  await user.clear(search);
  await user.type(search, email);
  routes["skills/review/access"] = {
    ...permission,
    grants: [
      existing,
      {
        id: "invite",
        kind: "user",
        pending: true,
        name: email,
        level: "use",
        detail: "Invite sent. Gets access when they join.",
      },
    ],
  };
  await screen.findByText("Not in Vale yet");
  await user.click(await button(/Invite reed@vale.example/));
  await within(screen.getByRole("dialog")).findByText(
    "Invited, hasn't joined yet",
  );
  await user.click(await button("Done"));
  await screen.findByText("Pending");
  await screen.findByText("Invite sent. Gets access when they join.");
});
test("workspace members who can share cannot invite from the picker", async () => {
  const { user } = open("/skills/review", {
    session: { ...session, workspace: { ...workspace, role: "member" } },
  });
  await user.click(await button("Share"));
  await user.type(
    screen.getByLabelText("Add people or teams"),
    "reed@vale.example",
  );
  await screen.findByText("No people or teams found.");
  expect(screen.queryByText(/^Invite reed/)).toBeNull();
});
test("places your explicit grant first with its permission picker", async () => {
  const grants = [colleague, person].map(({ id, name, email }) => ({
    kind: "user",
    id,
    name,
    detail: email,
    level: "use",
  }));
  const { user } = open("/skills/review", {
    "skills/review/access": { ...permission, grants },
  });
  await user.click(await button("Share"));
  const dialog = within(await screen.findByRole("dialog"));
  const own = dialog.getByText("Fern Vale (you)");
  expect(
    own.compareDocumentPosition(dialog.getByText(colleague.name)) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  await user.click(dialog.getAllByRole("button", { name: "Can use" })[0]);
  expect(
    await screen.findByRole("menuitem", { name: "Remove access" }),
  ).toBeTruthy();
});
test("shares with each subject, changes a level and removes access", async () => {
  const { user, fetch, routes } = open("/skills/review");
  await user.click(await button("Share"));
  const search = screen.getByLabelText("Add people, teams or emails");
  expect(screen.getByText("Fern Vale (you)")).toBeTruthy();
  await user.type(search, "unmatched");
  await screen.findByText("No people or teams found.");
  await user.clear(search);
  const grants: {
    id: string;
    kind: string;
    name: string;
    detail: string;
    level: string;
  }[] = [];
  for (const [id, kind, name, label] of [
    ["b", "user", "Ash Vale", "Ash Vale"],
    ["t", "team", "Design", "Design"],
    ["w", "workspace", "Vale", "Everyone at Vale"],
  ]) {
    await user.type(
      screen.getByLabelText("Add people, teams or emails"),
      label,
    );
    grants.push({ id, kind, name, detail: kind, level: "use" });
    routes["PUT skills/review/access"] = { ...permission, grants };
    await user.click(await button(label));
    expect(fetch).toHaveBeenLastCalledWith(
      "/api/skills/review/access",
      expect.objectContaining({
        body: JSON.stringify({
          grants: grants.map(({ kind, id, level }) => ({ kind, id, level })),
        }),
      }),
    );
  }
  await user.click(screen.getAllByRole("button", { name: "Can use" })[2]);
  grants[0].level = "edit";
  await user.click(
    await screen.findByRole("menuitemcheckbox", { name: "Can edit" }),
  );
  await user.click(await button("Can edit"));
  grants.shift();
  await user.click(
    await screen.findByRole("menuitem", { name: "Remove access" }),
  );
  await user.click(await button("Done"));
  expect(screen.queryByText("Ash Vale")).toBeNull();
  expect(screen.getByText("Everyone at Vale")).toBeTruthy();
});
test.each(["use", "edit"])("skill actions for %s access", async (level) => {
  const { user } = open("/skills/review", {
    "skills/review/access": {
      ...permission,
      level,
      canChangeAccess: level === "edit",
      canDelete: false,
    },
  });
  await screen.findByText("Only you");
  expect(!!screen.queryByRole("button", { name: "Edit" })).toBe(
    level === "edit",
  );
  expect(!!screen.queryByRole("button", { name: "Share" })).toBe(
    level === "edit",
  );
  await user.click(await button("More"));
  expect(
    (await screen.findByRole("menuitem", { name: "Download" })).getAttribute(
      "href",
    ),
  ).toBe("/api/skills/review/download");
  expect(
    screen.getByRole("menuitem", { name: "Download" }).hasAttribute("download"),
  ).toBe(true);
  expect(screen.queryByText("Delete skill")).toBeNull();
});
test("confirms before deleting a skill", async () => {
  const { user, fetch } = open("/skills/review", {
    "DELETE skills/review": {},
  });
  await user.click(await button("More"));
  await user.click(
    await screen.findByRole("menuitem", { name: "Delete skill" }),
  );
  expect(
    await screen.findByRole("dialog", { name: "Delete review?" }),
  ).toBeTruthy();
  expect(
    await screen.findByText("This removes the skill and its history."),
  ).toBeTruthy();
  await user.click(await button("Delete"));
  expect(await screen.findByText("No skills yet")).toBeTruthy();
  expect(fetch).toHaveBeenCalledWith(
    "/api/skills/review",
    expect.objectContaining({ method: "DELETE" }),
  );
});
test("shared list summarizes each audience", async () => {
  open("/", {
    skills: [
      {
        ...detail,
        name: "private",
        createdByMe: false,
        sharedWith: { link: false, workspace: false, teams: 0, people: 0 },
      },
      {
        ...detail,
        name: "linked",
        sharedWith: { link: true, workspace: false, teams: 0, people: 0 },
      },
      {
        ...detail,
        sharedWith: { link: false, workspace: false, teams: 0, people: 0 },
      },
      {
        ...detail,
        name: "notes",
        sharedWith: { link: false, workspace: true, teams: 1, people: 2 },
      },
      {
        ...detail,
        name: "plan",
        sharedWith: { link: true, workspace: false, teams: 1, people: 2 },
      },
    ],
  });
  await screen.findByRole("columnheader", { name: "Shared with" });
  for (const text of [
    "Only you",
    "Everyone",
    "1 team, 2 people, link",
    "Not shared",
    "Anyone with the link",
  ])
    expect(screen.getByRole("cell", { name: text })).toBeTruthy();
  expect(screen.getByRole("button", { name: "New skill" })).toBeTruthy();
});
test("empty shared list", async () => {
  open("/shared", { skills: [] });
  expect(await screen.findByText("No skills yet")).toBeTruthy();
});
test("compares versions, undoes the live version and restores a selection", async () => {
  const first = {
    ...detail,
    number: 1,
    files: [{ path: "guide.md", content: "Keep\nBefore\n" }],
  };
  const second = {
    ...first,
    number: 2,
    semver: "0.1.1",
    message: "Revise",
    authorAgent: "agent",
    files: [{ path: "guide.md", content: "Keep\nAfter\n" }],
  };
  const path = "skills/review/versions";
  const { user, routes, fetch } = open("/skills/review", {
    [path]: [second, first],
    [path + "/1"]: first,
    [path + "/2"]: second,
    "POST skills/review/restore": detail,
  });
  await user.click(await screen.findByRole("tab", { name: "History" }));
  expect(await screen.findByText("1 line changed")).toBeTruthy();
  const versionButton = await button("v0.1.1 · Revise");
  expect(versionButton.classList.contains("text-left")).toBe(true);
  const historyLayout = versionButton.closest("section")!.parentElement!;
  expect(historyLayout.classList.contains("flex-col")).toBe(true);
  expect(historyLayout.classList.contains("lg:flex-row")).toBe(true);
  expect(screen.getByText("Live")).toBeTruthy();
  expect(screen.getByText(/Fern's agent/)).toBeTruthy();
  expect(screen.getByText("Before").parentElement?.textContent).toBe("−Before");
  expect(screen.getByText("After").parentElement?.textContent).toBe("+After");
  const third = {
    ...first,
    number: 3,
    semver: "0.1.2",
    message: "Restore v0.1.0",
  };
  routes[path] = [third, second, first];
  routes[path + "/3"] = third;
  await user.click(await button("Undo"));
  await screen.findByText("v0.1.2 compared with v0.1.1");
  await user.click(await button("v0.1.0 · Create"));
  expect(await screen.findByText("2 lines added")).toBeTruthy();
  await user.click(await button("Restore"));
  await screen.findByText("v0.1.2 compared with v0.1.1");
  expect(
    fetch.mock.calls.filter(
      ([url, opts]) =>
        url.endsWith("/restore") &&
        opts.body === JSON.stringify({ version: 1 }),
    ),
  ).toHaveLength(2);
});
test("enables, copies and disables the public link", async () => {
  const { user, routes } = open("/skills/review", {
    "PUT skills/review/link": { token: "sample" },
  });
  await user.click(await button("Share"));
  await user.click(await button("Restricted"));
  await user.click(
    await screen.findByRole("menuitemcheckbox", {
      name: "Anyone with the link",
    }),
  );
  await user.click(await button("Copy link"));
  await button("Copied");
  expect(await navigator.clipboard.readText()).toBe(
    location.origin + "/s/sample",
  );
  routes["PUT skills/review/link"] = { token: null };
  await user.click(await button("Anyone with the link"));
  await user.click(
    await screen.findByRole("menuitemcheckbox", { name: "Restricted" }),
  );
  await button("Restricted");
  await user.click(await button("Copy link"));
  expect(await navigator.clipboard.readText()).toBe(
    location.origin + "/skills/review",
  );
});
test("opens public files and the public download without a session", async () => {
  const { user, fetch } = open("/s/sample", {
    "public/skills/sample": {
      ...detail,
      files: [
        { path: "SKILL.md", content: "Review" },
        { path: "example.txt", content: "Example file" },
      ],
    },
  });
  await user.click(await button("example.txt"));
  expect(screen.getByText("Example file")).toBeTruthy();
  expect(
    screen.getByRole("link", { name: "Download" }).getAttribute("href"),
  ).toBe("/api/public/skills/sample/download");
  expect(
    screen.getByRole("link", { name: "Download" }).hasAttribute("download"),
  ).toBe(true);
  expect(fetch.mock.calls.map(([path]) => path)).toEqual([
    "/api/public/skills/sample",
  ]);
});
test("shows an expired public link", async () => {
  open("/s/expired", {
    "public/skills/expired": Response.json({}, { status: 404 }),
  });
  expect(await screen.findByText("This link is no longer valid.")).toBeTruthy();
  expect(
    screen.getByRole("link", { name: "Go to Nimbase" }).getAttribute("href"),
  ).toBe("/");
});
const bundle = {
  needs: [],
  name: "bundle",
  description: "Group of skills",
  level: "edit",
  skills: [],
  canDelete: true,
};
test("shows the skills using a stack need in the rail", async () => {
  open("/stacks/bundle", {
    "stacks/bundle": {
      ...bundle,
      skills: [detail],
      needs: [{ name: "github", usedBy: ["review"] }],
    },
    "stacks/bundle/access": permission,
  });
  const heading = await screen.findByRole("heading", { name: "Needs" });
  const rail = within(heading.closest("aside")!);
  const chip = rail.getByRole("button", { name: "github, used by 1 skill" });
  expect(within(chip).getByText("1")).toBeTruthy();
  await userEvent.click(chip);
  expect(rail.getByText("Used by")).toBeTruthy();
  expect(rail.getByRole("link", { name: "review" }).getAttribute("href")).toBe(
    "/skills/review",
  );
});
test("omits needs for a skill without any", async () => {
  open("/skills/review");
  await screen.findByRole("heading", { name: "Shared with" });
  expect(screen.queryByRole("heading", { name: "Needs" })).toBeNull();
});
test("creates a stack, adds skills, shares it and deletes it", async () => {
  const { user, fetch, routes } = open("/", {
    stacks: [],
    "POST stacks": bundle,
    "stacks/bundle": bundle,
    "stacks/bundle/access": permission,
    skills: [{ ...detail, access: "edit" }],
    "PUT stacks/bundle": { ...bundle, skills: [detail] },
    "DELETE stacks/bundle": {},
  });
  await user.click(await screen.findByRole("link", { name: "All stacks" }));
  await user.click(await button("New stack"));
  await user.type(screen.getByLabelText("Name"), "bundle");
  await user.type(screen.getByLabelText("Description"), bundle.description);
  routes.stacks = [bundle];
  await user.click(await button("Create"));
  const empty = await screen.findByText("No skills in this stack yet.");
  expect(empty.closest("section")!.querySelector("aside")).toBeNull();
  expect(
    screen.getByRole("link", { name: "bundle", current: "page" }),
  ).toBeTruthy();
  await user.click(await button("Add"));
  await user.click(await screen.findByRole("checkbox", { name: /review/ }));
  await user.click(await button("Add 1"));
  await screen.findByRole("row", { name: /review/ });
  expect(fetch).toHaveBeenCalledWith(
    "/api/stacks/bundle",
    expect.objectContaining({
      method: "PUT",
      body: JSON.stringify({ skills: ["review"] }),
    }),
  );
  await user.click(await button("Share"));
  await screen.findByRole("dialog", { name: "Share bundle" });
  routes["PUT stacks/bundle/link"] = { token: "sample" };
  await user.click(await button("Restricted"));
  await user.click(
    await screen.findByRole("menuitemcheckbox", {
      name: "Anyone with the link",
    }),
  );
  await user.click(await button("Copy link"));
  expect(await navigator.clipboard.readText()).toBe(
    location.origin + "/k/sample",
  );
  await user.click(await button("Done"));
  await user.click(await button("More"));
  await user.click(
    await screen.findByRole("menuitem", { name: "Delete stack" }),
  );
  await screen.findByText("This removes the stack. Its skills stay.");
  routes.stacks = [];
  await user.click(await button("Delete"));
  await screen.findByRole("heading", { name: "Skills" });
  expect(fetch).toHaveBeenCalledWith(
    "/api/stacks/bundle",
    expect.objectContaining({ method: "DELETE" }),
  );
});
test("filters additions and preserves stack and checklist order", async () => {
  const skills = ["alpha", "beta", "gamma", "delta"].map((name) => ({
    ...detail,
    name,
    description: name === "delta" ? "Find this entry" : "Example skill",
    access: "edit",
  }));
  const initial = { ...bundle, skills: [skills[2], skills[0]] };
  const { user, fetch, routes } = open("/stacks/bundle", {
    skills,
    "stacks/bundle": initial,
    "stacks/bundle/access": permission,
    "PUT stacks/bundle": { ...bundle, skills },
  });
  await user.click(await button("Add"));
  const dialog = within(await screen.findByRole("dialog"));
  const existing = await dialog.findByRole<HTMLInputElement>("checkbox", {
    name: /gamma/,
  });
  expect(existing.disabled).toBe(true);
  expect(existing.checked).toBe(false);
  expect(
    dialog.getByRole<HTMLButtonElement>("button", { name: "Add" }).disabled,
  ).toBe(true);
  const search = dialog.getByRole("textbox");
  await user.type(search, "FIND");
  expect(dialog.getAllByRole("checkbox")).toHaveLength(1);
  await user.click(dialog.getByRole("checkbox", { name: /delta/ }));
  await user.clear(search);
  await user.click(dialog.getByRole("checkbox", { name: /beta/ }));
  await user.click(dialog.getByRole("button", { name: "Add 2" }));
  expect(fetch).toHaveBeenCalledWith(
    "/api/stacks/bundle",
    expect.objectContaining({
      method: "PUT",
      body: JSON.stringify({ skills: ["gamma", "alpha", "beta", "delta"] }),
    }),
  );
  routes["PUT stacks/bundle"] = {
    ...bundle,
    skills: skills.filter((s) => s.name !== "beta"),
  };
  await user.click(await button("Actions for beta"));
  await user.click(
    await screen.findByRole("menuitem", { name: "Remove from stack" }),
  );
  expect(fetch).toHaveBeenCalledWith(
    "/api/stacks/bundle",
    expect.objectContaining({
      method: "PUT",
      body: JSON.stringify({ skills: ["alpha", "gamma", "delta"] }),
    }),
  );
  expect(screen.queryByRole("row", { name: /beta/ })).toBeNull();
});
test("opens a use-only stack from the sidebar", async () => {
  const { user } = open("/", {
    stacks: [bundle],
    "stacks/bundle": {
      ...bundle,
      level: "use",
      canDelete: false,
      skills: [detail],
    },
    "stacks/bundle/access": {
      ...permission,
      level: "use",
      canDelete: false,
      canChangeAccess: false,
    },
  });
  await user.click(await screen.findByRole("link", { name: "bundle" }));
  await screen.findByRole("row", { name: /review/ });
  for (const name of ["Add", "Share", "More"])
    expect(screen.queryByRole("button", { name })).toBeNull();
});

test.each([
  [null, 0, null, "No uses yet"],
  ["Review", 0, "2026-01-01", "No uses in 30 days"],
  [null, 1, "2026-01-01", "1 use in 30 days"],
] as const)(
  "shows skill metadata for stack %s and %s uses",
  async (offStack, total, lastUsed, label) => {
    open("/skills/review", {
      "skills/review": {
        ...detail,
        offStack,
        usage: { total, lastUsed, byAgent: [] },
      },
      "skills/review/access": permission,
    });
    const header = within(
      (await screen.findByRole("heading", { name: "review" })).closest(
        "header",
      )!,
    );
    expect(header.getByText(label, { exact: false })).toBeTruthy();
    const tag = header.queryByText("Off for your agents");
    if (offStack) expect(tag?.title).toBe(offStack + " is off");
    else expect(tag).toBeNull();
  },
);

test.each([
  [true, null, false, "Only you"],
  [false, null, false, "Not shared"],
  [false, true, false, "Anyone with the link"],
  [true, "token", true, "Anyone with the link"],
] as const)(
  "shows the skill audience for owner=%s link=%s grant=%s",
  async (createdByMe, link, granted, label) => {
    open("/skills/review", {
      "skills/review": { ...detail, createdByMe },
      "skills/review/access": {
        ...permission,
        link,
        grants: granted
          ? [
              {
                id: "t",
                kind: "team",
                name: "Design",
                detail: "Team",
                level: "edit",
              },
            ]
          : [],
      },
    });
    const panel = within(
      (await screen.findByText("Shared with")).closest("aside")!,
    );
    expect(await panel.findByText(label)).toBeTruthy();
    if (!link) expect(panel.queryByText("Can view")).toBeNull();
    if (link) {
      expect(panel.getByText("Can view")).toBeTruthy();
      expect(panel.queryByText("Only you")).toBeNull();
      expect(panel.queryByText("Not shared")).toBeNull();
    }
    if (granted) expect(panel.getByText("Design")).toBeTruthy();
  },
);

test("links the stack breadcrumb to the index", async () => {
  open("/stacks/bundle", {
    stacks: [{ ...bundle, skillCount: 2 }],
    "stacks/bundle": bundle,
    "stacks/bundle/access": permission,
  });
  expect(
    (await screen.findByRole("link", { name: "Stacks" })).getAttribute("href"),
  ).toBe("/stacks");
});
test("lists accessible stacks with their descriptions and counts", async () => {
  open("/stacks", { stacks: [{ ...bundle, skillCount: 2 }] });
  const row = await screen.findByRole("row", { name: /bundle/ });
  expect(
    within(row).getByRole("link", { name: "bundle" }).getAttribute("href"),
  ).toBe("/stacks/bundle");
  expect(
    within(row).getByRole("cell", { name: "Group of skills" }),
  ).toBeTruthy();
  expect(within(row).getByRole("cell", { name: "2" })).toBeTruthy();
});
test("opens the creation dialog from the empty stacks index", async () => {
  const { user } = open("/stacks", { stacks: [] });
  await screen.findByText("No stacks yet.");
  await user.click(
    within(screen.getByRole("main")).getByRole("button", { name: "New stack" }),
  );
  expect(await screen.findByRole("dialog", { name: "New stack" })).toBeTruthy();
});

test("only deletes a team after confirmation", async () => {
  const { user, fetch, routes } = open("/people", { "DELETE teams/t": {} });
  await user.click(await screen.findByRole("tab", { name: "Teams" }));
  await user.click(await button("Design"));
  await user.click(await button("Delete team"));
  await screen.findByRole("dialog", { name: "Delete Design?" });
  await screen.findByText("This removes the team and what was shared with it.");
  await user.click(await button("Cancel"));
  expect(fetch).not.toHaveBeenCalledWith(
    "/api/teams/t",
    expect.objectContaining({ method: "DELETE" }),
  );
  await user.click(await button("Delete team"));
  routes.teams = [];
  await user.click(await button("Delete"));
  await screen.findByText("No teams yet.");
  expect(fetch).toHaveBeenCalledWith(
    "/api/teams/t",
    expect.objectContaining({ method: "DELETE" }),
  );
});

test.each([
  ["New", "Name", "Add a name."],
  [
    "New",
    "Name",
    "Use lowercase letters, digits and single hyphens in the name.",
  ],
  ["New", "Description", "Add a description."],
  ["Edit", "Description", "Add a description."],
])("focuses the invalid %s field %s for %s", async (dialog, field, message) => {
  const editing = dialog === "Edit";
  const { user } = open(editing ? "/skills/review" : "/", {
    [editing ? "PUT skills/review" : "POST skills"]: Response.json(
      { message },
      { status: 400 },
    ),
  });
  await user.click(await button(editing ? "Edit" : "New skill"));
  if (!editing)
    await user.click(screen.getByRole("menuitem", { name: "Write a skill" }));
  const input = screen.getByLabelText(field);
  expect(input.getAttribute("aria-required")).toBe("true");
  await user.click(await button(editing ? "Save" : "Create"));
  expect((await screen.findByRole("alert")).textContent).toBe(message);
  expect(document.activeElement).toBe(input);
  expect(input.getAttribute("aria-invalid")).toBe("true");
});

test("places the scrollable file list before the card and sharing panel", async () => {
  open("/skills/review");
  const files = await screen.findByRole("navigation", { name: "Files" });
  const layout = files.parentElement!;
  expect(layout.classList.contains("flex-col")).toBe(true);
  expect(layout.classList.contains("lg:flex-row")).toBe(true);
  expect(files.classList.contains("flex-wrap")).toBe(true);
  expect(files.nextElementSibling?.nextElementSibling?.tagName).toBe("ASIDE");
});

test.each([
  ["/", "email"],
  ["/join/token", "log"],
  ["/login?client_id=fern&sig=a%2Bb", "email"],
])("requests a sign-in link from %s", async (path, emailLink) => {
  const { user, fetch } = open(path, {
    session: {
      ...session,
      user: null,
      workspace: null,
      providers: [],
      emailLink,
    },
    "POST auth/sign-in/magic-link": { status: true },
  });
  const email = await screen.findByLabelText("Email");
  expect(screen.queryByText("or")).toBeNull();
  expect(screen.queryByText("Continue as sample user")).toBeNull();
  await user.type(email, person.email);
  await user.click(await button("Continue with email"));
  expect(
    await screen.findByRole("heading", {
      name: emailLink === "log" ? "Check the server log" : "Check your inbox",
    }),
  ).toBeTruthy();
  expect(fetch).toHaveBeenCalledWith(
    "/api/auth/sign-in/magic-link",
    expect.objectContaining({
      body: JSON.stringify({
        email: person.email,
        callbackURL: path,
        errorCallbackURL: "/",
      }),
    }),
  );
  expect(screen.getByRole("status").textContent).toBe(
    emailLink === "log"
      ? "Email is not set up on this server. The sign-in link is in the server log."
      : `We sent a sign-in link to ${person.email}. It expires in 10 minutes.`,
  );
  await user.click(await button("Use another email"));
  expect(screen.getByLabelText("Email")).toBeTruthy();
});

test("reports invalid links and preserves the address on delivery failure", async () => {
  const { user } = open("/?error=INVALID_TOKEN", {
    session: {
      ...session,
      user: null,
      workspace: null,
      providers: ["github", "google"],
    },
    "POST auth/sign-in/magic-link": Response.json({}, { status: 429 }),
  });
  expect((await screen.findByRole("alert")).textContent).toBe(
    "That sign-in link is no longer valid. Request a new one.",
  );
  expect(
    screen
      .getAllByRole("button")
      .slice(0, 2)
      .map((button) => button.textContent),
  ).toEqual(["Continue with Google", "Continue with GitHub"]);
  const field = screen.getByLabelText<HTMLInputElement>("Email");
  await user.type(field, person.email);
  await user.click(await button("Continue with email"));
  expect(screen.getByRole("alert").textContent).toBe(
    "Could not send a sign-in link. Try again.",
  );
  expect(field.value).toBe(person.email);
});

test("admin can start connecting GitHub from Integrations", async () => {
  open("/integrations", {
    session: { ...session, githubEnabled: true },
    "github/repos": [],
  });
  expect(
    (await screen.findByRole("link", { name: "Connect GitHub" })).getAttribute(
      "href",
    ),
  ).toBe("/api/github/install");
});
test("a repository skill links to its source and hides local editing", async () => {
  const source = {
    fullName: "vale/skills",
    branch: "main",
    folder: "notes",
    url: "https://github.com/vale/skills/tree/main/notes",
  };
  open("/skills/review", { "skills/review": { ...detail, source } });
  expect(
    (await screen.findByRole("link", { name: source.fullName })).getAttribute(
      "href",
    ),
  ).toBe(source.url);
  expect(screen.getByText("notes on main")).toBeTruthy();
  expect(screen.getByRole("link", { name: "Edit on GitHub" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
});

test("a two-way repository skill links to review and opens its editor", async () => {
  const source = {
    fullName: "vale/library",
    branch: "main",
    folder: "notes",
    url: "https://github.com/vale/library",
    writeBack: true,
    needsReview: true,
    prUrl: "https://github.com/vale/library/pull/3",
  };
  const refusal = "Rename this skill in GitHub.";
  const { user } = open("/skills/review", {
    "PUT skills/review": Response.json({ message: refusal }, { status: 409 }),
    "skills/review": { ...detail, source },
  });
  expect(await screen.findByText("Needs review")).toBeTruthy();
  expect(screen.getByText("Edits go to the repo by pull request")).toBeTruthy();
  expect(
    screen.getByRole("link", { name: "Pull request #3" }).getAttribute("href"),
  ).toBe(source.prUrl);
  await user.click(await button("Edit"));
  const dialog = await screen.findByRole("dialog");
  await user.click(within(dialog).getByRole("button", { name: /Save/ }));
  expect(await within(dialog).findByText(refusal)).toBeTruthy();
});
test.each([
  { role: "member", githubEnabled: true },
  { role: "admin", githubEnabled: false },
])(
  "restricts Integrations for $role with GitHub enabled $githubEnabled",
  async ({ role, githubEnabled }) => {
    const { fetch } = open("/integrations", {
      session: { ...session, workspace: { ...workspace, role }, githubEnabled },
    });
    expect(await screen.findByText("Page not found")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Integrations" })).toBeNull();
    expect(fetch).not.toHaveBeenCalledWith(
      "/api/github/repos",
      expect.anything(),
    );
  },
);
test.each([
  { writeBack: false, unsent: 0 },
  { writeBack: true, unsent: 0 },
  { writeBack: true, unsent: 1 },
  { writeBack: true, unsent: 3 },
])(
  "two-way menu with writeBack=$writeBack and unsent=$unsent",
  async ({ writeBack, unsent }) => {
    const repo = {
      id: "connected",
      repoId: "1",
      fullName: "vale/library",
      skillCount: 3,
      syncedAt: null,
      problems: [],
      writeBack,
      unsent,
      status: "edits not sent",
      prUrl: writeBack ? "https://github.com/vale/library/pull/12" : null,
    };
    const { user, fetch } = open("/integrations", {
      session: { ...session, githubEnabled: true },
      "github/repos": [
        { account: "vale", installationId: "account", repos: [repo] },
      ],
      "PATCH github/repos/connected": Response.json(
        { message: "Repository refresh in progress. Retry shortly." },
        { status: 409 },
      ),
    });
    await user.click(await button("More"));
    const item = await screen.findByRole("menuitemcheckbox", {
      name: "Two-way sync",
    });
    expect(item.getAttribute("aria-checked")).toBe(String(writeBack));
    await user.click(item);
    if (!writeBack || unsent) {
      const verb = writeBack ? "Turn off" : "Turn on";
      const dialog = await screen.findByRole("dialog", {
        name: verb + " two-way sync for vale/library?",
      });
      expect(
        within(dialog).getByText(
          writeBack
            ? `${unsent} ${unsent === 1 ? "skill has" : "skills have"} edits not yet in the repo. They go back to the repo's version. Their edits stay in History.`
            : "Edits made in Nimbase go to the repo as one pull request. Pushes to the repo keep coming in.",
        ),
      ).toBeTruthy();
      await user.click(within(dialog).getByRole("button", { name: verb }));
      expect((await within(dialog).findByRole("alert")).textContent).toBe(
        "Repository refresh in progress. Retry shortly.",
      );
    } else {
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(
        await screen.findByText(
          "GitHub did not respond. Nimbase will try again.",
        ),
      ).toBeTruthy();
      expect(
        screen
          .getByRole("link", { name: "Pull request #12" })
          .getAttribute("target"),
      ).toBe("_blank");
    }
    expect(fetch).toHaveBeenCalledWith(
      "/api/github/repos/connected",
      expect.objectContaining({
        method: "PATCH",
        body: JSON.stringify({ writeBack: !writeBack }),
      }),
    );
  },
);
test("shows skipped folders and confirms the connected skill count", async () => {
  const repo = {
    id: "connected",
    repoId: "1",
    fullName: "vale/library",
    skillCount: 1,
    syncedAt: null,
    stacks: [{ name: "bundle", skillCount: 1, audience: "Design team" }],
    problems: [
      { folder: "draft", reason: "Start SKILL.md with YAML front matter." },
    ],
  };
  const { user } = open("/integrations", {
    session: { ...session, githubEnabled: true },
    "github/repos": [
      { account: "vale", installationId: "account", repos: [repo] },
    ],
  });
  expect(
    (await screen.findByRole("link", { name: "bundle" })).getAttribute("href"),
  ).toBe("/stacks/bundle");
  expect(screen.getByText("Design team")).toBeTruthy();
  expect(await screen.findByText("1 folder skipped")).toBeTruthy();
  expect(screen.getByText(repo.problems[0].reason)).toBeTruthy();
  await user.click(await button("More"));
  await user.click(await screen.findByRole("menuitem", { name: "Disconnect" }));
  expect(
    await screen.findByText(
      "Its 1 skill stays in Nimbase and becomes editable here.",
    ),
  ).toBeTruthy();
});

test("links the commit hash beside the live repository version", async () => {
  const commitUrl = "https://github.com/vale/library/commit/abcdef012345";
  open("/skills/review/history", {
    "skills/review": {
      ...detail,
      source: {
        fullName: "vale/library",
        branch: "main",
        folder: "review",
        url: "https://github.com/vale/library/tree/main/review",
      },
    },
    "skills/review/versions": [
      {
        ...detail,
        number: 2,
        semver: "0.1.1",
        commitUrl,
        message: "Revise draft",
      },
    ],
  });
  expect(
    (await screen.findByRole("link", { name: "abcdef0" })).getAttribute("href"),
  ).toBe(commitUrl);
  expect(screen.getByText("Commits on main")).toBeTruthy();
  expect(
    screen.getByRole("button", { name: "v0.1.1 · Revise draft" }),
  ).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
});
test("places the editable import's update action with its origin", async () => {
  open("/skills/review", {
    "skills/review": {
      ...detail,
      access: "edit",
      origin: {
        repo: "vale/library",
        url: "https://github.com/vale/library/tree/main/skills/review",
        sha: "abcdef012345",
      },
    },
  });
  expect(await screen.findByText("skills/review at abcdef0")).toBeTruthy();
  expect(
    screen.getByRole("button", { name: "Update from GitHub" }),
  ).toBeTruthy();
  expect(screen.getByRole("button", { name: "Edit" })).toBeTruthy();
});

test("hides the archived import's update action", async () => {
  open("/skills/review", {
    "skills/review": {
      ...detail,
      state: "archived",
      access: "edit",
      origin: {
        repo: "vale/library",
        url: "https://github.com/vale/library/tree/main/skills/review",
        sha: "abcdef012345",
      },
    },
  });
  expect(await screen.findByText("skills/review at abcdef0")).toBeTruthy();
  expect(
    screen.queryByRole("button", { name: "Update from GitHub" }),
  ).toBeNull();
});

test("share dialog omits public links when the workspace disables them", async () => {
  const { user } = open("/skills/review", {
    "skills/review/access": { ...permission, publicLinks: false },
  });
  await user.click(await button("Share"));
  await screen.findByRole("dialog");
  expect(screen.queryByText("Anyone with the link")).toBeNull();
  expect(screen.getByRole("button", { name: "Copy link" })).toBeTruthy();
});

test("chooses a marketplace plugin and prefills its stack", async () => {
  const preview = { repo: "fern/library", ref: "main", folder: "" };
  const url = "https://github.com/fern/library/tree/main/kit";
  const route = "POST imports/github/preview";
  const { user, routes, fetch } = open("/", {
    stacks: [],
    [route]: {
      ...preview,
      plugins: [
        {
          name: "kit",
          description: "Tools",
          folder: "kit",
          skillCount: 1,
          runsCode: true,
          url,
        },
        {
          name: "ledger-guard",
          description: "",
          folder: "ledger-guard",
          skillCount: 0,
          runsCode: true,
          url: url.replace("kit", "ledger-guard"),
        },
        {
          name: "notes-only",
          description: "",
          folder: "notes-only",
          skillCount: 0,
          reason: "Nothing to import",
          url: "",
        },
        {
          name: "remote",
          description: "",
          folder: "",
          skillCount: 0,
          url: "",
          reason: "In another repo",
        },
      ],
    },
  });
  await user.click(await screen.findByRole("link", { name: "All stacks" }));
  await user.click(await button("New stack"));
  await user.click(screen.getByText("From GitHub"));
  await user.type(screen.getByLabelText("Public GitHub link"), "fern/library");
  await user.click(await button("Find skills"));
  expect(
    (
      (await screen.findByRole("button", {
        name: /remote/,
      })) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
  expect(
    screen.getByRole("button", { name: /ledger-guard.*Runs code/ }),
  ).toBeTruthy();
  expect(screen.queryByText("0 skills")).toBeNull();
  expect(
    (
      screen.getByRole("button", {
        name: /notes-only.*Nothing to import/,
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
  routes[route] = {
    ...preview,
    folder: "kit",
    plugin: { name: "Moss Kit", description: "  Count entries  " },
    carried: {
      agents: 0,
      hooks: 2,
      commands: 0,
      other: 0,
      rules: 0,
      hasHooks: false,
      paths: ["agents/notes.md"],
    },
    servers: [{ name: "tracker", runs: true }],
    skills: [
      {
        name: "planner",
        folder: "agents/planner.md",
        kind: "agent",
        description: "Plan",
      },
      {
        name: "tally",
        description: "Count",
        folder: "kit/tally",
        reason: "Use at most 200 files.",
        reasonCode: "tooManyFiles",
      },
      {
        name: "notes",
        description: "Notes",
        notes: ["Added front matter", "Shortened the description"],
        folder: "kit/notes",
        reason: "A skill with this name already exists",
        reasonCode: "nameTaken",
        reusable: true,
      },
    ],
  };
  await user.click(
    await screen.findByRole("button", { name: /kit.*Runs code.*1 skill/ }),
  );
  expect(fetch).toHaveBeenCalledWith(
    "/api/imports/github/preview",
    expect.objectContaining({
      body: JSON.stringify({
        url,
        stack: { name: "preview", description: "Import preview" },
      }),
    }),
  );
  expect(await screen.findByDisplayValue("moss-kit")).toBeTruthy();
  expect(screen.getByDisplayValue("Count entries")).toBeTruthy();
  expect(
    screen.getByText("Also includes 2 hooks.").parentElement?.textContent,
  ).toContain("2 skills, 1 subagent and 1 MCP server found.");
  for (const label of [
    "Subagents",
    "MCP servers",
    "Kept as a plugin file",
    "Runs code",
  ])
    expect(screen.getByText(label)).toBeTruthy();
  expect(
    screen.getByText("Added front matter · Shortened the description"),
  ).toBeTruthy();
  expect(
    screen.getByTitle(
      "This skill is already in Nimbase. Ticking it adds it to the stack.",
    ).textContent,
  ).toContain("Already here");
  expect(screen.getByTitle("Use at most 200 files.").textContent).toContain(
    "Too many files",
  );
});

const runningFiles = {
  paths: ["hooks/start", "LICENSE", "commands/read.md"],
  hooks: 1,
  agents: 0,
  commands: 0,
  rules: 0,
  other: 1,
  hasHooks: true,
  running: {
    description: "1 hook, 2 other files",
    fingerprint: "current",
    summary: [
      { label: "hook", paths: ["hooks/start"] },
      { label: "other file", paths: ["LICENSE", "commands/read.md"] },
    ],
  },
};
test.each(["admin", "member"])(
  "confirms a plugin import as %s",
  async (role) => {
    const { user, fetch } = open("/", {
      session: { ...session, workspace: { ...workspace, role } },
      stacks: [],
      "POST imports/github/preview": {
        repo: "fern/kit",
        ref: "main",
        folder: "",
        plugin: { name: "kit", description: "Tools" },
        skills: [],
        carried: runningFiles,
      },
      "POST imports/github": { stack: "kit", notes: [], skipped: [] },
    });
    await user.click(await screen.findByRole("link", { name: "All stacks" }));
    await user.click(await button("New stack"));
    await user.click(screen.getByText("From GitHub"));
    await user.type(screen.getByLabelText("Public GitHub link"), "fern/kit");
    await user.click(await button("Find skills"));
    await user.click(await button("Create"));
    await screen.findByRole("dialog", { name: "This plugin runs code" });
    await user.click(screen.getByText("1 hook"));
    expect(screen.getByText("hooks/start")).toBeTruthy();
    await user.click(screen.getByText("2 other files"));
    expect(screen.getByText("LICENSE")).toBeTruthy();
    if (role === "member") {
      expect(screen.getByText("An admin needs to import it.")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Import" })).toBeNull();
    } else {
      expect(((await button("Import")) as HTMLButtonElement).disabled).toBe(
        true,
      );
      await user.click(screen.getByRole("checkbox"));
      await user.click(await button("Import"));
      expect(
        fetch.mock.calls.some(
          ([url, options]) =>
            url === "/api/imports/github" &&
            JSON.parse(String(options.body)).allow_code === true,
        ),
      ).toBe(true);
    }
  },
);
test.each(["admin", "member"])(
  "shows accepted files and the held update to a %s",
  async (role) => {
    const { user } = open("/stacks/bundle", {
      session: { ...session, workspace: { ...workspace, role } },
      "stacks/bundle": {
        ...bundle,
        pluginFiles: runningFiles,
        allowedBy: "Fern Vale",
        allowedAt: "2026-12-03T12:00:00Z",
        held: { fingerprint: "pending", changes: ["Added bin/watch"] },
      },
      "stacks/bundle/access": permission,
    });
    await screen.findByText("Runs code");
    expect(screen.queryByText("No skills in this stack yet.")).toBeNull();
    expect(screen.queryByText(/0 skills/)).toBeNull();
    expect(screen.getByText(/Runs code on your computer: 1 hook/)).toBeTruthy();
    expect(screen.getByText(/Allowed by Fern Vale on 3 Dec/)).toBeTruthy();
    await user.click(screen.getByText("See changes"));
    expect(screen.getByText("Added bin/watch")).toBeTruthy();
    expect(!!screen.queryByRole("button", { name: "Accept" })).toBe(
      role === "admin",
    );
    expect(!!screen.queryByRole("button", { name: "Keep current" })).toBe(
      role === "admin",
    );
  },
);
test("selects available upstream changes and leaves local edits and removals unchecked", async () => {
  const origin = {
    url: "https://github.com/fen/kit",
    repo: "fen/kit",
    folder: "",
    sha: "abcdef123",
  };
  const row = (name: string) => ({ name, description: "Kit" });
  const path = "POST stacks/bundle/update-from-origin/preview";
  const { user, routes } = open("/stacks/bundle", {
    "stacks/bundle": { ...bundle, origin, canDelete: false },
    "stacks/bundle/access": { ...permission, canDelete: false },
    [path]: {
      sha: origin.sha,
      differs: true,
      added: [row("fresh")],
      changed: [row("updated"), { ...row("draft"), edited: true }],
      removed: [row("gone")],
    },
  });
  async function check() {
    await user.click(await button("Check for updates"));
  }
  await check();
  await button("Update (2)");
  for (const name of ["draft", "gone"])
    expect(
      (
        screen.getByRole("checkbox", {
          name: new RegExp(name),
        }) as HTMLInputElement
      ).checked,
    ).toBe(false);
  await user.click(screen.getByRole("checkbox", { name: /draft/ }));
  await button("Update (3)");
  await user.click(await button("Cancel"));
  routes[path] = {
    sha: origin.sha,
    differs: false,
    added: [],
    changed: [],
    removed: [],
  };
  await check();
  await screen.findByText("Up to date.");
  await button("Close");
});

test("switches a shared stack from the list and its page", async () => {
  const off = {
    ...bundle,
    on: false,
    isNew: true,
    sharedBy: colleague.name,
    skillCount: 1,
    skills: [detail],
  };
  const { user, routes } = open("/stacks", {
    stacks: [off],
    "PUT stacks/bundle/state": { on: true },
    "stacks/bundle": { ...off, isNew: false, on: true },
    "stacks/bundle/access": permission,
  });
  const nav = within(await screen.findByRole("navigation"));
  expect(await nav.findByText("1 new")).toBeTruthy();
  expect(nav.queryByRole("link", { name: "bundle" })).toBeNull();
  const row = within(await screen.findByRole("row", { name: /bundle/ }));
  expect(row.getByText("New")).toBeTruthy();
  routes.stacks = [{ ...off, on: true, isNew: false }];
  await user.click(row.getByRole("radio", { name: "On" }));
  await user.click(await nav.findByRole("link", { name: "bundle" }));
  routes["PUT stacks/bundle/state"] = { on: false };
  routes.stacks = [{ ...off, isNew: false }];
  await user.click(await screen.findByRole("radio", { name: "Off" }));
  expect(
    await screen.findByText(
      /Off for my agents · Ash Vale shared this with you/,
    ),
  ).toBeTruthy();
  await waitFor(() =>
    expect(nav.queryByRole("link", { name: "bundle" })).toBeNull(),
  );
  expect(nav.queryByText("1 new")).toBeNull();
});

test("dims a skill available through an off stack", async () => {
  open("/", {
    skills: [{ ...detail, offStack: "bundle", reachesAgents: false }],
  });
  const cell = await screen.findByRole("cell", { name: "In bundle · off" });
  expect(cell.closest("tr")?.classList.contains("opacity-60")).toBe(true);
});
test.each(["Plugin", "Folder of skills", "Marketplace"])(
  "previews and confirms a %s connection",
  async (kind) => {
    const groups = (
      kind === "Marketplace" ? ["relay", "tally", "ledger-guard"] : ["bundle"]
    ).map((name) => ({
      name,
      folder: kind === "Marketplace" ? name : "",
      description: "Review changes",
      folders: name === "ledger-guard" ? [] : ["notes"],
      runsCode: name === "ledger-guard",
      version: "2.1.0",
    }));
    const { user, fetch } = open("/integrations", {
      session: { ...session, githubEnabled: true },
      "github/repos": [
        {
          installationId: "7",
          account: "vale",
          repos: [
            {
              id: null,
              repoId: "12",
              fullName: "vale/notes",
              skillCount: 0,
              syncedAt: null,
              problems: [],
            },
          ],
        },
      ],
      "POST github/repos/preview": { kind, groups, sha: "head" },
      "POST github/repos": {},
    });
    await user.click(await button("Connect"));
    const dialog = within(await screen.findByRole("dialog"));
    expect(await dialog.findByText(kind)).toBeTruthy();
    if (kind === "Marketplace") {
      expect(dialog.getByText("Runs code")).toBeTruthy();
      expect(dialog.queryByText("0 skills")).toBeNull();
      expect(
        (
          dialog.getByRole("checkbox", {
            name: "Connect ledger-guard",
          }) as HTMLInputElement
        ).checked,
      ).toBe(true);
      expect(
        dialog.getByRole("button", { name: "Connect 3 stacks" }),
      ).toBeTruthy();
      await user.click(dialog.getByRole("checkbox", { name: "Connect tally" }));
      expect(
        dialog
          .getByRole("button", { name: "Who gets it for tally" })
          .hasAttribute("disabled"),
      ).toBe(true);
      await user.click(
        dialog.getByRole("button", { name: "Connect 2 stacks" }),
      );
    } else {
      await user.clear(dialog.getByRole("textbox", { name: "Stack name" }));
      await user.type(
        dialog.getByRole("textbox", { name: "Stack name" }),
        "chosen",
      );
      await user.click(dialog.getByRole("button", { name: "Who gets it" }));
      await user.click(
        screen.getByRole("menuitemcheckbox", { name: "Specific people" }),
      );
      await user.type(
        dialog.getByRole("textbox", { name: "Add people or teams" }),
        "Ash",
      );
      await user.click(await dialog.findByRole("button", { name: "Ash Vale" }));
      await user.click(dialog.getByRole("button", { name: "Connect" }));
    }
    const call = fetch.mock.calls.find(
      ([url, opts]) => url === "/api/github/repos" && opts.method === "POST",
    );
    expect(JSON.parse(String(call?.[1].body)).choices).toEqual(
      kind === "Marketplace"
        ? ["relay", "ledger-guard"].map((name) => ({
            name,
            folder: name,
            grants: [],
          }))
        : [
            {
              name: "chosen",
              folder: "",
              grants: [{ kind: "user", subjectId: "b" }],
            },
          ],
    );
  },
);
test("shows the connected stack source, skipped folder and read-only membership", async () => {
  open("/stacks/bundle", {
    "stacks/bundle": {
      ...bundle,
      skills: [detail],
      origin: {
        url: "https://github.com/vale/notes",
        repo: "vale/notes",
        folder: "",
        sha: "head",
        version: "2.1.0",
      },
      connection: {
        id: "repo",
        syncedAt: null,
        problems: [{ folder: "draft", reason: "240 files. The limit is 200." }],
      },
    },
    "stacks/bundle/access": permission,
  });
  expect(
    await screen.findByRole("link", { name: /Synced from vale\/notes/ }),
  ).toBeTruthy();
  expect(
    screen.getByText("Not synced: 240 files. The limit is 200."),
  ).toBeTruthy();
  await button("Sync now");
  await button("Share");
  for (const name of ["Add", "Actions for review", "More", "Check for updates"])
    expect(screen.queryByRole("button", { name })).toBeNull();
});
const publishedStack = {
  name: "bundle",
  description: "Field notes",
  workspace: "Glen",
  updatedAt: detail.createdAt,
  skills: [detail, { ...detail, name: "notes" }],
};
test("reads a public stack and member while signed out", async () => {
  const { user } = open("/k/sample", {
    session: { ...session, user: null, workspace: null },
    "public/stacks/sample": publishedStack,
    "public/stacks/sample/skills/review": detail,
  });
  expect(await screen.findByText("Published by Glen")).toBeTruthy();
  expect(
    screen.getByRole("link", { name: "Add to Nimbase" }).getAttribute("href"),
  ).toBe("/k/sample/action/signin");
  await user.click(screen.getByRole("link", { name: "review" }));
  expect(await screen.findByText("Review")).toBeTruthy();
  expect(screen.getByText("v0.1.0 · 1 of 2 in bundle")).toBeTruthy();
});
test("confirms selected skills and skips taken names", async () => {
  const { user } = open("/k/sample", {
    "public/stacks/sample": publishedStack,
    "imports/stack/sample": { taken: ["review"], open: false, local: false },
  });
  await user.click(await button("Add to Vale"));
  expect(screen.getByText("Name taken")).toBeTruthy();
  expect(
    (screen.getByRole("checkbox", { name: /review/ }) as HTMLInputElement)
      .disabled,
  ).toBe(true);
  await button("Add 1 skill");
  await user.click(screen.getByRole("checkbox", { name: /notes/ }));
  expect(((await button("Add 0 skills")) as HTMLButtonElement).disabled).toBe(
    true,
  );
});
test("shows the unavailable stack page", async () => {
  open("/k/gone", { "public/stacks/gone": Response.json({}, { status: 404 }) });
  expect(await screen.findByText("This link is not available")).toBeTruthy();
  expect(screen.getByText("It was turned off or has expired.")).toBeTruthy();
});

const deliveryPath = "stacks/bundle/repos";
const deliveryRoutes = {
  session: { ...session, githubEnabled: true },
  stacks: [bundle],
  "stacks/bundle": bundle,
  "stacks/bundle/access": permission,
  [deliveryPath]: repoList,
};
test.each([
  [true, "member"],
  [false, "admin"],
])(
  "stack repo controls respect github=%s and role=%s",
  async (githubEnabled, role) => {
    const { fetch } = open("/stacks/bundle?tab=repos", {
      ...deliveryRoutes,
      session: { ...session, githubEnabled, workspace: { ...workspace, role } },
    });
    await screen.findByText("No skills in this stack yet.");
    expect(screen.queryByRole("tab")).toBeNull();
    expect(screen.queryByRole("button", { name: "Add to repos" })).toBeNull();
    expect(fetch).not.toHaveBeenCalledWith(
      "/api/" + deliveryPath,
      expect.anything(),
    );
  },
);
test("lists stack repos and opens outstanding updates", async () => {
  const { user, fetch } = open("/stacks/bundle?tab=repos", {
    ...deliveryRoutes,
    [deliveryPath]: {
      repos: [
        ...repoList.repos,
        {
          ...repoList.repos[0],
          id: "stale",
          status: "behind",
          pr: { number: 220, url: "https://example.org/pulls/220" },
        },
        {
          ...repoList.repos[0],
          id: "failed",
          status: "failed",
          problem: "Could not update this repo.",
        },
      ],
    },
    ["POST " + deliveryPath + "/update"]: { repos: [] },
  });
  await button("Open pull requests");
  for (const status of [
    "Up to date",
    "Up to date · 1 edit kept",
    "Update ready",
    "Update open",
    "Needs a look",
    "Could not update this repo.",
  ])
    expect(screen.getAllByText(status).length).toBeGreaterThan(0);
  expect(
    screen
      .getByRole("link", { name: "Pull request #212" })
      .getAttribute("href"),
  ).toBe(repoList.repos[3].pr?.url);
  const stale = within(screen.getByRole("row", { name: /Pull request #220/ }));
  expect(stale.getByText("Update ready")).toBeTruthy();
  expect(
    stale.getByRole("link", { name: "Pull request #220" }).getAttribute("href"),
  ).toBe("https://example.org/pulls/220");
  await user.click(await button("Open pull requests"));
  await screen.findByText("Not in any repo yet.");
  expect(
    screen.queryByRole("button", { name: "Open pull requests" }),
  ).toBeNull();
  expect(fetch).toHaveBeenCalledWith(
    "/api/" + deliveryPath + "/update",
    expect.objectContaining({ method: "POST" }),
  );
});
test("adds selected repos in the chosen folder", async () => {
  const { user, fetch } = open("/stacks/bundle", {
    ...deliveryRoutes,
    [deliveryPath + "/available"]: repoChoices,
  });
  await user.click(await button("Add to repos"));
  expect(
    (await screen.findByRole("checkbox", { name: /ledger-api/ })).hasAttribute(
      "disabled",
    ),
  ).toBe(true);
  expect((await button("Open pull requests")).hasAttribute("disabled")).toBe(
    true,
  );
  await user.click(screen.getByRole("checkbox", { name: /asset-worker/ }));
  await button("Open 1 pull request");
  await user.click(screen.getByRole("checkbox", { name: /report-api/ }));
  const folder = screen.getByLabelText("Folder");
  expect((folder as HTMLInputElement).value).toBe(".claude/skills");
  await user.clear(folder);
  await user.type(folder, "skills");
  await user.click(await button("Open 2 pull requests"));
  await screen.findByRole("link", { name: "brackenmoor/ledger-api" });
  expect(fetch).toHaveBeenCalledWith(
    "/api/" + deliveryPath,
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({
        repos: [
          { installationId: "1", repoId: "7" },
          { installationId: "1", repoId: "8" },
        ],
        folder: "skills",
      }),
    }),
  );
});
test("reviews repo edits, promotes or resets a skill, and stops updates", async () => {
  const path = deliveryPath + "/billing-worker",
    skillPath = path + "/skills/run-tests";
  const { user, fetch } = open("/" + path, {
    ...deliveryRoutes,
    [path]: {
      ...repoDetail,
      skills: repoDetail.skills.map((s) =>
        "patch" in s
          ? {
              ...s,
              latest: 6,
              latestSemver: "0.1.5",
              patch: s.patch + "\\ No newline at end of file\n",
            }
          : s,
      ),
    },
    ["POST " + skillPath + "/promote"]: Response.json(
      {
        message:
          "This repo is behind and its edit overlaps a newer change. Resolve it in the pull request first.",
      },
      { status: 409 },
    ),
    ["POST " + skillPath + "/reset"]: { ...repoDetail, skills: [] },
    ["DELETE " + path]: {},
  });
  await screen.findByText("make emulator-up");
  expect(screen.queryByText(/No newline at end of file/)).toBeNull();
  expect(screen.queryByText(/^@@/)).toBeNull();
  for (const value of [
    "v0.1.4 → v0.1.5",
    "v0.1.6 → v0.1.7",
    "Up to date",
    "Update open",
    "Needs a look",
    "The update and this repo's edit change the same step. Choose one in the pull request.",
  ])
    expect(screen.getAllByText(value).length).toBeGreaterThan(0);
  expect(
    screen.getByRole("row", { name: /run-tests v0.1.4 → v0.1.5 Edited here/ }),
  ).toBeTruthy();
  await user.click(await button("Use in every repo"));
  await screen.findByText(
    "This repo is behind and its edit overlaps a newer change. Resolve it in the pull request first.",
  );
  await user.click(await button("Use shared version"));
  await waitFor(() =>
    expect(screen.queryByText("make emulator-up")).toBeNull(),
  );
  for (const op of ["promote", "reset"])
    expect(fetch).toHaveBeenCalledWith(
      "/api/" + skillPath + "/" + op,
      expect.objectContaining({ method: "POST" }),
    );
  await user.click(await button("Stop updating"));
  const dialog = await screen.findByRole("dialog", {
    name: "Stop updating this repo?",
  });
  expect(fetch).not.toHaveBeenCalledWith(
    "/api/" + path,
    expect.objectContaining({ method: "DELETE" }),
  );
  await user.click(
    within(dialog).getByRole("button", { name: "Stop updating" }),
  );
  await screen.findByRole("tab", { name: /Repos/, selected: true });
  expect(fetch).toHaveBeenCalledWith(
    "/api/" + path,
    expect.objectContaining({ method: "DELETE" }),
  );
});

test("chooses the bump for one save only", async () => {
  const { user, fetch } = open("/skills/review");
  await user.click(await button("Edit"));
  await user.click(await button("Version bump"));
  await user.click(
    await screen.findByRole("menuitemcheckbox", { name: "Minor v0.2.0" }),
  );
  await user.click(await button("Save"));
  await waitFor(() =>
    expect(fetch).toHaveBeenCalledWith(
      "/api/skills/review",
      expect.objectContaining({
        method: "PUT",
        body: expect.stringContaining('"bump":"minor"'),
      }),
    ),
  );
  await user.click(await button("Edit"));
  expect((await button("Version bump")).textContent).toBe("Patch v0.1.1");
});

test("deprecates, undoes, archives and restores a skill", async () => {
  const { user, routes } = open("/skills/review", {
    skills: [detail, { ...detail, name: "outline" }, inspector, tracker],
  });
  await user.click(await button("More"));
  await user.click(await screen.findByRole("menuitem", { name: "Deprecate…" }));
  await user.type(screen.getByLabelText("Reason"), "Use the new guide.");
  await user.click(await button("Use instead"));
  for (const name of ["inspector", "tracker"])
    expect(screen.queryByRole("menuitemcheckbox", { name })).toBeNull();
  await user.click(
    await screen.findByRole("menuitemcheckbox", { name: "outline" }),
  );
  const route = "PUT skills/review/state";
  routes[route] = {
    ...detail,
    state: "deprecated",
    replacement: "outline",
    reason: "Use the new guide.",
  };
  await user.click(await button("Deprecate"));
  expect(await screen.findByRole("link", { name: "outline" })).toBeTruthy();
  routes[route] = detail;
  await user.click(await button("Undo"));
  await user.click(await button("More"));
  routes[route] = { ...detail, state: "archived" };
  await user.click(await screen.findByRole("menuitem", { name: "Archive" }));
  expect(
    await screen.findByText(
      "Archived. Hidden from lists and search, and not sent to agents, laptops or repos.",
    ),
  ).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Share" })).toBeNull();
  routes[route] = detail;
  await user.click(await button("Restore"));
  expect(await button("Share")).toBeTruthy();
});
test("reveals archived rows below the active list", async () => {
  const { user } = open("/", {
    skills: [detail],
    "skills?archived=only": [
      { ...detail, name: "old-guide", state: "archived" },
    ],
  });
  expect(await screen.findByText("1 archived skill")).toBeTruthy();
  expect(screen.queryByText("old-guide")).toBeNull();
  await user.click(await button("Show"));
  expect(await screen.findByText("old-guide")).toBeTruthy();
});

const inspector = {
  ...detail,
  name: "inspector",
  kind: "agent",
  access: "edit",
  files: [
    {
      path: "AGENT.md",
      content:
        "---\nname: inspector\ndescription: Inspect\ntools: Read\nmodel: oak\n---\n\nReview",
    },
  ],
};
const tracker = {
  ...detail,
  name: "tracker",
  kind: "mcp",
  access: "edit",
  files: [
    {
      path: "server.json",
      content: JSON.stringify({
        description: "Track",
        command: "runner --watch",
        secrets: [{ name: "ISSUES_TOKEN", hint: "Project settings" }],
      }),
    },
  ],
};
test("filters mixed rows by kind and keeps the skills-only toolbar compact", async () => {
  const { user } = open("/", { skills: [detail, inspector, tracker] });
  await screen.findByText("3 items");
  expect(
    within(await screen.findByRole("row", { name: /inspector/ })).getAllByText(
      "–",
    ),
  ).toHaveLength(2);
  await user.click(await button("Kind"));
  await user.click(
    screen.getByRole("menuitemcheckbox", { name: /Subagents 1/ }),
  );
  await screen.findByText("1 of 3");
  expect(screen.queryByRole("link", { name: /tracker/ })).toBeNull();
  cleanup();
  open("/", { skills: [detail] });
  await screen.findByText("1 skill");
  expect(screen.queryByRole("button", { name: "Kind" })).toBeNull();
});
test("offers only skills for authoring", async () => {
  const { user } = open("/", { skills: [detail] });
  await user.click(await button("New skill"));
  expect(screen.getByRole("menuitem", { name: "Write a skill" })).toBeTruthy();
  for (const name of ["Subagent", "MCP server"])
    expect(screen.queryByRole("menuitem", { name })).toBeNull();
});
test.each([
  [inspector, "Tools", "Model"],
  [tracker, "How it connects", "Secrets it needs"],
] as const)(
  "edits the fields of an existing $name item",
  async (row, first, second) => {
    const { user } = open("/skills/" + row.name, {
      ["skills/" + row.name]: row,
      ["skills/" + row.name + "/access"]: permission,
    });
    await user.click(await button("Edit"));
    const dialog = within(await screen.findByRole("dialog"));
    expect(dialog.getByText(first, { exact: false })).toBeTruthy();
    expect(dialog.getByText(second, { exact: false })).toBeTruthy();
    if (row.kind === "mcp") {
      await user.click(dialog.getByRole("button", { name: "Add a secret" }));
      for (const i of [1, 2]) {
        expect(
          dialog.getByRole("textbox", { name: `Secret ${i} name` }),
        ).toBeTruthy();
        expect(
          dialog.getByRole("textbox", { name: `Secret ${i} hint` }),
        ).toBeTruthy();
        expect(
          dialog.getByRole("button", { name: `Remove secret ${i}` }),
        ).toBeTruthy();
      }
    }
  },
);
test.each([
  [inspector, "Instructions"],
  [tracker, "Setup"],
] as const)("opens the appropriate item tab for $name", async (row, tab) => {
  const { user } = open("/skills/" + row.name, {
    ["skills/" + row.name]: row,
    ["skills/" + row.name + "/access"]: permission,
  });
  await screen.findByRole("tab", { name: tab });
  await screen.findByRole("heading", { name: "In stacks" });
  if (row.kind === "mcp") {
    await screen.findByText("Runs code");
    await user.click(screen.getByRole("tab", { name: "Codex" }));
    expect(
      screen.getByText(
        "codex mcp add tracker --env ISSUES_TOKEN=your-token -- runner --watch",
      ),
    ).toBeTruthy();
    await user.click(screen.getByRole("tab", { name: "VS Code" }));
    expect(screen.getByText(".vscode/mcp.json")).toBeTruthy();
  }
  await user.click(await button("More"));
  expect(screen.queryByRole("menuitem", { name: "Download" })).toBeNull();
});
test("groups mixed stack cards and offers all kinds in the add picker", async () => {
  const { user } = open("/stacks/bundle", {
    skills: [{ ...detail, access: "edit" }, inspector, tracker],
    "stacks/bundle": { ...bundle, skills: [tracker, inspector, detail] },
    "stacks/bundle/access": permission,
  });
  await screen.findByText(/1 skill · 1 subagent · 1 MCP server/);
  for (const label of ["Skills", "Subagents", "MCP servers"])
    expect(screen.getByRole("heading", { name: label })).toBeTruthy();
  await user.click(await button("Add"));
  const dialog = within(
    await screen.findByRole("dialog", { name: "Add to stack" }),
  );
  for (const label of ["Skills", "Subagents", "MCP servers"])
    expect(dialog.getByRole("heading", { name: label })).toBeTruthy();
  expect(dialog.getAllByText("In stack")).toHaveLength(3);
});

test("updates public copy approval when the selected server is removed", async () => {
  const { user } = open("/k/sample", {
    "public/stacks/sample": {
      ...publishedStack,
      skills: [detail, tracker],
      pluginFiles: runningFiles,
    },
    "imports/stack/sample": {
      taken: [],
      open: false,
      local: false,
      admin: false,
    },
    "imports/stack/sample?member=review": {
      selection: "member=review",
      running: { fingerprint: null, description: "", summary: [] },
    },
  });
  await user.click(await button("Add to Vale"));
  expect(screen.getByText("An admin needs to import it.")).toBeTruthy();
  await user.click(screen.getByRole("checkbox", { name: /tracker/ }));
  await waitFor(() =>
    expect(
      (screen.getByRole("button", { name: "Add 1 skill" }) as HTMLButtonElement)
        .disabled,
    ).toBe(false),
  );
  expect(screen.queryByText("An admin needs to import it.")).toBeNull();
});

test("an imported subagent shows its source and list fields without a single-item update action", async () => {
  const { user } = open("/skills/inspector", {
    "skills/inspector": {
      ...inspector,
      origin: {
        repo: "vale/tools",
        url: "https://github.com/vale/tools/tree/main/agents/inspector.md",
        sha: "abcdef012345",
      },
      files: [
        {
          path: "AGENT.md",
          content: inspector.files[0].content.replace(
            "tools: Read",
            "tools: [Read, Write]",
          ),
        },
      ],
    },
  });
  expect(await screen.findByText("Read, Write")).toBeTruthy();
  expect(
    screen.queryByRole("button", { name: "Update from GitHub" }),
  ).toBeNull();
  await user.click(await button("Edit"));
  expect(await screen.findByDisplayValue("Read, Write")).toBeTruthy();
});

test.each([true, false])(
  "shows the hook summary with skills present: %s",
  async (hasSkills) => {
    const { user } = open("/", {
      stacks: [],
      "POST imports/github/preview": {
        repo: "vale/tools",
        ref: "main",
        folder: "",
        plugin: { name: "kit" },
        requires: [
          { name: "relay", stack: "relay" },
          ...(hasSkills ? [] : [{ name: "form-kit" }]),
        ],
        skills: hasSkills
          ? [
              { name: "reader", folder: "skills/reader", description: "Read." },
              {
                name: "writer",
                folder: "skills/writer",
                description: "Write.",
                reason: "A skill with this name already exists",
                reasonCode: "nameTaken",
              },
            ]
          : [],
        carried: {
          hooks: 1,
          agents: 0,
          commands: 0,
          rules: 0,
          other: 0,
          hasHooks: true,
          paths: ["hooks/start"],
        },
      },
    });
    await user.click(await screen.findByRole("link", { name: "All stacks" }));
    await user.click(await button("New stack"));
    await user.click(screen.getByText("From GitHub"));
    await user.type(screen.getByLabelText("Public GitHub link"), "vale/tools");
    await user.click(await button("Find skills"));
    if (!hasSkills) {
      expect((await screen.findByText("Includes 1 hook")).tagName).toBe("P");
      expect(screen.getByText("form-kit").parentElement?.textContent).toBe(
        "Needs form-kit, not in this workspace yet.",
      );
      expect(screen.queryByText(/0 skills found/)).toBeNull();
      return;
    }
    expect((await screen.findByText("2 skills found")).tagName).toBe("P");
    expect(screen.queryByText(/not in this workspace yet/)).toBeNull();
    expect(screen.getByText("Also includes 1 hook").tagName).toBe("P");
    expect(screen.getByText("Name taken")).toBeTruthy();
  },
);

test("shows required plugin stacks in Needs", async () => {
  open("/stacks/bundle", {
    "stacks/bundle": {
      ...bundle,
      requires: [{ name: "relay", stack: "relay" }, { name: "form-kit" }],
    },
    "stacks/bundle/access": permission,
  });
  const rail = within(
    (await screen.findByRole("heading", { name: "Needs" })).closest("aside")!,
  );
  expect(rail.getByRole("link", { name: "relay" }).getAttribute("href")).toBe(
    "/stacks/relay",
  );
  expect(
    within(rail.getByTitle("Not in this workspace yet")).getByText("missing"),
  ).toBeTruthy();
});
test("copies a public hook-only stack after code confirmation", async () => {
  const { user, fetch } = open("/k/sample", {
    "public/stacks/sample": {
      ...publishedStack,
      name: "ledger-guard",
      skills: [],
      pluginFiles: runningFiles,
    },
    "imports/stack/sample": {
      taken: [],
      admin: true,
      open: false,
      local: false,
    },
    "POST imports/stack/sample": { stack: "ledger-guard" },
  });
  await user.click(await button("Add to Vale"));
  expect(screen.queryByText(/0 skills/)).toBeNull();
  expect(screen.queryByRole("table")).toBeNull();
  const add = (await button("Add stack")) as HTMLButtonElement;
  expect(add.disabled).toBe(true);
  await user.click(screen.getByRole("checkbox", { name: /Let this code run/ }));
  expect(add.disabled).toBe(false);
  await user.click(add);
  const call = fetch.mock.calls.find(
    ([url, opts]) =>
      url === "/api/imports/stack/sample" && opts.method === "POST",
  );
  expect(JSON.parse(String(call?.[1].body))).toMatchObject({
    names: [],
    allow_code: true,
    fingerprint: "current",
  });
});
