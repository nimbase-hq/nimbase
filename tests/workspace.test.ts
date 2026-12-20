import { expect, test, vi } from "vitest";
import { eq } from "drizzle-orm";
import { app, connection, db, person } from "./app.js";
import {
  rateLimit,
  membership,
  skillGrant,
  stackGrant,
  skillUse,
} from "../server/db/schema.js";

async function connector(cookie: string) {
  const { token } = await connection(
    async (input, init) => app.fetch(new Request(input, init)),
    cookie,
  );
  async function rpc(method: string, params: unknown) {
    const response = await app.request("/mcp", {
      method: "POST",
      headers: {
        authorization: "Bearer " + token,
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    expect(response.status).toBe(200);
    return response.json();
  }
  return {
    list: async () =>
      (await rpc("tools/list", {})).result.tools.map(
        (t: { name: string }) => t.name,
      ),
    call: async (name: string, args = {}) => {
      const r = await rpc("tools/call", { name, arguments: args });
      return String(r.result?.content[0].text ?? r.error.message);
    },
  };
}
async function fixture(domain: string) {
  await db.client.delete(rateLimit);
  const owner = await person("Rowan", "rowan@" + domain + ".example"),
    member = await person("Aster", "aster@" + domain + ".example");
  const ws = await (
    await owner.request("workspaces", "POST", { name: "Fenmere" })
  ).json();
  await db.client
    .insert(membership)
    .values({ workspaceId: ws.id, userId: member.userId, role: "member" });
  return {
    owner,
    admin: await connector(owner.cookie),
    member: await connector(member.cookie),
    email: "aster@" + domain + ".example",
  };
}
test("workspace tools follow membership and describe the caller's directory", async () => {
  const { admin, member, email, owner } = await fixture("fenmere");
  const names = [
    "invite",
    "update_member",
    "save_team",
    "update_workspace",
    "list_stack_repos",
    "add_stack_to_repos",
    "update_stack_repos",
    "resolve_repo_edit",
  ];
  const tools = await admin.list();
  expect(tools).toHaveLength(28);
  expect(tools).toEqual(expect.arrayContaining(names));
  expect(await admin.call("list_stack_repos", { stack: "kit" })).toContain(
    "GitHub is not set up on this server",
  );
  const listed = await member.list();
  for (const name of names) expect(listed).not.toContain(name);
  expect(
    await member.call("invite", { emails: ["fern@fenmere.example"] }),
  ).toMatch(/not found|unknown tool/i);
  expect(
    await admin.call("save_team", { name: "Design", add_members: [email] }),
  ).toBe("Saved Design with 1 member. Added: " + email + ".");
  const emails = ["fern@fenmere.example", "reed@fenmere.example"];
  const sent = await admin.call("invite", { emails });
  const invites = await (await owner.request("invites")).json();
  expect(sent).toBe(
    [
      "Invited " + emails.join(", ") + ". Each invite lasts 7 days.",
      ...emails.map(
        (e) =>
          "Send " +
          e +
          " this link: http://localhost:5173/join/" +
          invites.invites.find((i: { email: string }) => i.email === e).token,
      ),
    ].join("\n"),
  );
  const date = new Date().toISOString().slice(0, 10);
  for (const [client, who] of [
    [admin, "Rowan (admin)"],
    [member, "Aster (member)"],
  ] as const) {
    expect(await client.call("get_workspace")).toBe(
      [
        "Workspace: Fenmere · you are " + who + " · public links allowed",
        ...(client === admin ? ["Marketplace · not set up"] : []),
        "People:",
        "- Aster · " + email + " · member · teams: Design",
        "- Rowan · rowan@fenmere.example · admin",
        "Teams:",
        "- Design · 1 member: Aster",
        ...(client === admin
          ? [
              "Pending invites:",
              ...invites.invites.map(
                (i: { email: string; expiresAt: string }) =>
                  "- " + i.email + " · expires " + i.expiresAt.slice(0, 10),
              ),
            ]
          : []),
        "Your connected agents:",
        "- Claude Code · last used " + date,
        "In the web app only: connecting a GitHub repo, exporting or deleting the workspace, deleting your account, disconnecting an agent. Open http://localhost:5173/settings.",
        "This person has no skills of their own here yet. If you can run shell commands, offer once to bring in the skills on their laptop. Follow get_guide topic onboarding.",
      ].join("\n"),
    );
  }
  expect(await admin.call("invite", { emails })).not.toBe(sent);
  expect(await admin.call("invite", { emails: [email] })).toBe(
    email + " is already in this workspace.",
  );
  expect(await admin.call("invite", { emails: Array(21).fill(email) })).toMatch(
    /20/,
  );
  const update = (args = {}) => admin.call("update_member", { email, ...args });
  expect(await update({ role: "admin" })).toBe("Aster is now an admin.");
  expect(await update({ role: "member" })).toBe("Aster is now a member.");
  expect(await update({ email: "rowan@fenmere.example", remove: true })).toBe(
    "The workspace needs an admin.",
  );
  for (const args of [{}, { role: "member", remove: true }])
    expect(await update(args)).toMatch(/exactly one/);
  expect(await update({ email: emails[0], remove: true })).toBe(
    "Cancelled the invite for " + emails[0] + ".",
  );
  expect(await update({ email: emails[0], remove: true })).toBe(
    "No member or invite with that email. Call get_workspace to see who is here.",
  );
  expect(await update({ remove: true })).toBe(
    "Removed Aster from the workspace.",
  );
});
test("team and workspace patches are atomic and deleting a team removes its grants", async () => {
  const { admin, member, email, owner } = await fixture("mere");
  const save = (args = {}) =>
    admin.call("save_team", { name: "Design", ...args });
  expect(await save()).toBe("Saved Design with 0 members.");
  expect(
    await save({
      new_name: "Support",
      add_members: [email, "fern@mere.example"],
    }),
  ).toContain("fern@mere.example is not a workspace member");
  expect(await save({ remove_members: [email] })).toContain(
    email + " is not on Design",
  );
  expect(await save({ add_members: [email], new_name: "Support" })).toBe(
    "Saved Support with 1 member. Added: " + email + ". Renamed from Design.",
  );
  expect(await save({ name: "Support", remove_members: [email] })).toBe(
    "Saved Support with 0 members. Removed: " + email + ".",
  );
  const [team] = await (await owner.request("teams")).json();
  await admin.call("save_stack", {
    name: "notes",
    description: "Writing notes",
  });
  await admin.call("save_skill", {
    name: "draft",
    description: "Draft notes",
    instructions: "Write notes.",
    message: "Draft",
  });
  for (const path of ["stacks/notes", "skills/draft"])
    expect(
      (
        await owner.request(path + "/access", "PUT", {
          grants: [{ kind: "team", id: team.id, level: "use" }],
        })
      ).ok,
    ).toBe(true);
  expect(await member.call("delete", { kind: "team", name: "Support" })).toBe(
    "Admin access required.",
  );
  expect(await admin.call("delete", { kind: "team", name: "Support" })).toBe(
    "Deleted the team Support. Its members stay in the workspace.",
  );
  for (const table of [skillGrant, stackGrant])
    expect(await db.client.$count(table, eq(table.subjectId, team.id))).toBe(0);
  expect(await admin.call("update_workspace")).toMatch(/Give a name/);
  expect(
    await admin.call("update_workspace", { name: "Vale", public_links: false }),
  ).toBe("Renamed the workspace to Vale. Public links are now blocked.");
  expect(await member.call("get_workspace")).not.toContain("Marketplace");
  expect(await member.call("get_workspace")).toContain(
    "Workspace: Vale · you are Aster (member) · public links blocked",
  );
  expect(await admin.call("update_workspace", { public_links: true })).toBe(
    "Public links are now allowed.",
  );
});
test("usage reflects visible skills and role in each window", async () => {
  const { admin, member, owner } = await fixture("alder");
  for (const name of ["outline", "private"])
    await admin.call("save_skill", {
      name,
      description: "Draft notes",
      instructions: "Write notes.",
      message: "Draft",
    });
  await owner.request("skills/outline/access", "PUT", {
    grants: [{ kind: "workspace", level: "use" }],
  });
  await member.call("use_skill", { name: "outline" });
  const date = new Date().toISOString().slice(0, 10);
  for (const client of [member, admin]) {
    const group = [
      "By agent:",
      "- Claude Code · 1 use",
      ...(client === admin ? ["By person:", "- Aster · 1 use"] : []),
    ];
    expect(await client.call("get_usage")).toBe(
      [
        "1 use in 30 days · 1 of " +
          (client === admin ? 2 : 1) +
          " skills used",
        "Most used:",
        "- outline · 1 use · last used " + date,
        "Not used in this window:",
        client === admin ? "private" : "None.",
        ...group,
      ].join("\n"),
    );
    expect(await client.call("get_usage", { skill: "outline", days: 90 })).toBe(
      ["outline · 1 use in 90 days · last used " + date, ...group].join("\n"),
    );
  }
  await db.client
    .update(skillUse)
    .set({ createdAt: new Date(Date.now() - 8 * 86400000) });
  expect(await member.call("get_usage", { days: 7 })).toBe(
    "0 uses in 7 days · 0 of 1 skills used\nMost used:\nNone.\nNot used in this window:\noutline\nBy agent:\nNone.",
  );
});

test("hosted workspace plans reserve invite seats and apply organization capacity", async () => {
  const owner = await person("Rin", "rin@plans.example");
  const ws = await (
    await owner.request("workspaces", "POST", { name: "Willow" })
  ).json();
  const invitePeople = (emails: string[]) =>
    owner.request("invites", "POST", { emails });
  const two = ["a", "b"].map((name) => name + "@plans.example");
  vi.stubEnv("NIMBASE_HOSTED_PLANS", "1");
  try {
    expect((await invitePeople(two)).ok).toBe(true);
    expect((await invitePeople([two[0]])).ok).toBe(true);
    expect((await invitePeople(["six@plans.example"])).status).toBe(409);
    vi.stubEnv("NIMBASE_ORGANIZATION_WORKSPACES", ws.id);
    expect((await invitePeople(["six@plans.example"])).ok).toBe(true);
    expect(
      (
        await invitePeople(
          ["e", "f", "g", "h", "i"].map((name) => name + "@plans.example"),
        )
      ).ok,
    ).toBe(true);
  } finally {
    vi.unstubAllEnvs();
  }
});
