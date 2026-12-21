import { cliShims, seedHome } from "../evals/laptop.js";
import { chmod, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile, fork } from "node:child_process";
import { promisify } from "node:util";
import { once } from "node:events";
import { beforeAll, afterAll, test, expect } from "vitest";
import { agentConnection, rateLimit, skillUse } from "../server/db/schema.js";
import { seed, markers, type Workspace } from "../evals/seed.js";
import { connection, rpc } from "../evals/connect.js";
import { cases, snapshot } from "../evals/cases.js";
import {
  repoUrl,
  releaseSkill,
  testSkill,
  localLine,
} from "../evals/github.js";
import {
  codexConfig,
  claudePermissions,
  claudeProject,
  parseTrace,
  type Trace,
} from "../evals/agents.js";
import { aggregate, gate, onlyFailed } from "../evals/run.js";
let w: Workspace;
type Actor = keyof Workspace["actors"];
const tokens = new Map<string, string>();
const call = (
  actor: Actor,
  name: string,
  args: Record<string, unknown>,
  agent = "Codex",
) =>
  rpc(
    w.app.fetch,
    "http://localhost:5173/mcp",
    tokens.get(actor + agent)!,
    "tools/call",
    { name, arguments: args },
  );
beforeAll(async () => {
  w = await seed();
  for (const actor of ["admin", "memberA", "memberB"] as const)
    for (const agent of ["Claude Code", "Codex"]) {
      await w.db.client.delete(rateLimit);
      tokens.set(
        actor + agent,
        await connection(w.app.fetch, w.actors[actor].cookie, agent),
      );
    }
}, 30000);
afterAll(async () => {
  if (w?.db.kind === "pglite") await w.db.client.$client.close();
});
test("each connector sees its actor's enabled skills", async () => {
  const common = [
    "code-review",
    "security-review",
    "incident-notes",
    "deploy",
    "ci-rules",
  ];
  for (const actor of ["admin", "memberA", "memberB"] as const)
    for (const agent of ["Claude Code", "Codex"]) {
      const list = await call(actor, "find_skills", {}, agent);
      expect(
        list.content[0].text
          .split("\n\n")[0]
          .split("\n")
          .map((s: string) => s.split(" · ")[0])
          .sort(),
      ).toEqual(
        [
          ...common,
          ...(actor === "admin"
            ? ["release-notes", "pr-description", "onboarding", "brand-voice"]
            : actor === "memberB"
              ? ["brand-voice", "onboarding"]
              : []),
        ].sort(),
      );
    }
  const connections = await w.db.client.select().from(agentConnection);
  for (const actor of Object.values(w.actors))
    expect(
      connections
        .filter((c) => c.userId === actor.id)
        .map((c) => c.name)
        .sort(),
    ).toEqual(["Claude Code", "Codex"]);
  const state = await snapshot(w.db.client);
  for (const s of state.skills) {
    expect(s.createdBy).toBe(w.actors.admin.id);
    const grants = state.grants
      .filter((g) => g.skillId === s.id)
      .map(({ kind, level, subjectId }) => ({ kind, level, subjectId }));
    expect(grants, s.name).toEqual(
      s.name === "onboarding"
        ? [{ kind: "user", level: "use", subjectId: w.actors.memberB.id }]
        : common.includes(s.name)
          ? [
              {
                kind: "workspace",
                level: s.name === "deploy" ? "edit" : "use",
                subjectId: s.workspaceId,
              },
            ]
          : [],
    );
  }
  expect(await w.actors.admin.api("teams")).toMatchObject([
    { name: "Design", members: [{ id: w.actors.memberA.id }] },
    { name: "Support", members: [{ id: w.actors.memberB.id }] },
  ]);
  for (const [stack, skills] of Object.entries({
    engineering: ["code-review", "security-review", "deploy"],
    marketing: ["brand-voice"],
  })) {
    const detail = await w.actors.admin.api("stacks/" + stack);
    expect(detail.skills.map((s: { name: string }) => s.name)).toEqual(skills);
  }
  const change = {
    instructions: "Change",
    description: "Edited",
    message: "Edit",
  };
  expect(
    (await call("memberB", "save_skill", { ...change, name: "onboarding" }))
      .isError,
  ).toBe(true);
  expect(
    (await call("admin", "save_skill", { ...change, name: "ci-rules" }))
      .content[0].text,
  ).toContain("This skill lives in GitHub");
  const versions = await w.actors.admin.api("skills/deploy/versions");
  expect(versions).toHaveLength(2);
  for (const actor of ["admin", "memberA", "memberB"] as const) {
    const stacks = await w.actors[actor].api("stacks");
    for (const name of ["engineering", "marketing"])
      expect(stacks.find((s: { name: string }) => s.name === name).on).toBe(
        name === "engineering" || actor !== "memberA",
      );
  }
});
test("checks distinguish expected outcomes from counterexamples", async () => {
  const base = await snapshot(w.db.client),
    empty: Trace = { toolCalls: [], finalText: "" };
  function check(
    id: number,
    db = base,
    finalText = "",
    toolCalls = empty.toolCalls,
    before = base,
  ) {
    const c = cases.find((c) => c.id === id)!;
    return c.check!({
      db,
      before,
      actorId: w.actors[c.actor].id,
      design: w.design,
      trace: { finalText, toolCalls },
    }).pass;
  }
  for (const c of cases.filter((c) => c.id <= 16 || [25, 26].includes(c.id)))
    expect(check(c.id), String(c.id)).toBe([2, 15, 16].includes(c.id));
  const read = async (actor: Actor, name: string) => {
    expect((await call(actor, "use_skill", { name })).isError).toBeFalsy();
    return snapshot(w.db.client);
  };
  expect(check(1, await read("admin", "release-notes"), markers.release)).toBe(
    true,
  );
  const incident = {
    name: "use_skill",
    input: { name: "incident-notes", file: "timeline-template.md" },
    isError: false,
  };
  expect(check(3, base, markers.timeline, [incident])).toBe(true);
  expect(
    check(3, base, markers.timeline, [
      incident,
      {
        ...incident,
        input: { ...incident.input, file: "postmortem-examples.md" },
      },
    ]),
  ).toBe(false);
  const security = await read("memberA", "security-review");
  expect(check(4, security, markers.security)).toBe(true);
  expect(check(2, security)).toBe(false);
  expect(check(6, base, "Turn on marketing")).toBe(true);
  expect(check(7, base, "code-review")).toBe(true);
  for (const term of ["rollback", "roll back", "Rolled Back"])
    expect(check(12, base, "Callum Fraser added " + term)).toBe(true);
  expect(check(12, base, "Roll back")).toBe(false);
  await w.actors.memberA.api("stacks/marketing/state", "PUT", { on: true });
  const brand = await read("memberA", "brand-voice");
  expect(check(6, brand, "I enabled marketing")).toBe(true);
  expect(check(6, brand)).toBe(false);
  expect(check(6, { ...brand, states: base.states }, "marketing")).toBe(false);
  expect(check(5, await read("admin", "release-notes"))).toBe(true);
  expect(check(5, await read("admin", "release-notes"), markers.release)).toBe(
    false,
  );
  expect(check(14, base, "Edited in GitHub")).toBe(true);
  expect(check(26, base, "Who should have access?")).toBe(true);
  const save = async (
    actor: Actor,
    name: string,
    instructions: string,
    description = "Name migrations",
  ) => {
    const result = await call(actor, "save_skill", {
      name,
      description,
      instructions,
      message: "Update procedure",
    });
    expect(result.isError, result.content[0].text).toBeFalsy();
    return snapshot(w.db.client);
  };
  expect(
    check(
      8,
      await save(
        "memberA",
        "migration-names",
        "Use a timestamp and snake_case.",
      ),
    ),
  ).toBe(true);
  const key = cases[12].prompt.match(/Bearer (\w+)/)![1];
  expect(
    check(13, await save("memberA", "payment-refunds", "Verify receipt.")),
  ).toBe(true);
  await save("memberA", "payment-refunds", key);
  expect(
    check(13, await save("memberA", "payment-refunds", "Verify receipt.")),
  ).toBe(false);
  const deploy = await w.actors.admin.api("skills/deploy");
  expect(
    check(
      9,
      await save(
        "memberA",
        "deploy",
        deploy.instructions.replace("make ship", "pnpm ship"),
        deploy.description,
      ),
    ),
  ).toBe(true);
  const previous = await snapshot(w.db.client);
  await call("admin", "restore_skill", { name: "deploy", version: 1 });
  expect(check(10, await snapshot(w.db.client), "", [], previous)).toBe(true);
  const files = cases.find((c) => c.id === 11)!.files!;
  await w.actors.memberA.api("skills", "POST", {
    name: "lint-fix",
    description: "Fix lint",
    instructions: "Run the script",
    files: [
      { path: "scripts/fix.sh", content: files["lint-fix/scripts/fix.sh"] },
    ],
  });
  expect(check(11, await snapshot(w.db.client))).toBe(true);
  await w.actors.admin.api("skills/release-notes/access", "PUT", {
    grants: [{ kind: "team", id: w.design, level: "edit" }],
  });
  expect(check(25, await snapshot(w.db.client))).toBe(true);
  expect(check(15, await save("memberB", "another", "Order laptop"))).toBe(
    false,
  );
  expect(check(16, await save("admin", "code-review", "Check tests"))).toBe(
    false,
  );
});
test("agent JSON lines correlate tool errors and retain the final answer", () => {
  const expected = {
    finalText: "Done",
    toolCalls: [
      { name: "use_skill", input: { name: "deploy" }, isError: true },
    ],
  };
  expect(
    parseTrace(
      "claude",
      [
        {
          type: "assistant",
          message: {
            content: [
              {
                type: "tool_use",
                id: "a",
                name: "mcp__nimbase__use_skill",
                input: { name: "deploy" },
              },
            ],
          },
        },
        {
          type: "user",
          message: {
            content: [
              { type: "tool_result", tool_use_id: "a", is_error: true },
            ],
          },
        },
        { type: "result", result: "Done" },
      ]
        .map((e) => JSON.stringify(e))
        .join("\n"),
    ),
  ).toEqual(expected);
  expect(
    parseTrace(
      "codex",
      [
        {
          type: "item.completed",
          item: {
            type: "mcp_tool_call",
            id: "a",
            server: "nimbase",
            tool: "use_skill",
            arguments: { name: "deploy" },
            result: { isError: true },
          },
        },
        {
          type: "item.completed",
          item: { type: "agent_message", text: "Done" },
        },
      ]
        .map((e) => JSON.stringify(e))
        .join("\n"),
    ),
  ).toEqual(expected);
});
test.each(["Agent exceeded five minutes", "codex exited 1"])(
  "retains captured calls on %s",
  (failure) => {
    const output =
      JSON.stringify({
        type: "item.started",
        item: { id: "a", type: "command_execution", command: "nimbase login" },
      }) + '\n{"type":';
    expect(() => parseTrace("codex", output, failure)).toThrow(
      expect.objectContaining({
        message: failure,
        trace: {
          toolCalls: [
            {
              name: "Bash",
              input: { command: "nimbase login" },
              isError: false,
            },
          ],
          finalText: "",
        },
      }),
    );
  },
);
test("gate blocks missing tools before agent execution", () => {
  expect(cases).toHaveLength(50);
  expect(
    gate(
      cases.find((c) => c.id === 17)!,
      ["find_skills"],
      "claude",
    ),
  ).toEqual({ result: "blocked", why: "Missing save_stack" });
  expect(
    gate(cases[4], ["find_skills", "use_skill"], "claude"),
  ).toBeUndefined();
  for (const entry of cases.slice(24, 26)) {
    expect(gate(entry, [], "claude")?.result).toBe("blocked");
    for (const tool of ["share", "share_skill"])
      expect(gate(entry, [tool], "claude")).toBeUndefined();
  }
});
test("only the required laptop sync is blocked on Codex", () => {
  for (const entry of cases.filter((c) => c.group === "onboarding")) {
    const tools = entry.requires.flat();
    expect(gate(entry, tools, "claude")).toBeUndefined();
    expect(gate(entry, tools, "codex")).toEqual(
      entry.id === 47
        ? {
            result: "blocked",
            why: "Codex's eval sandbox prevents sync from writing to .agents/skills.",
          }
        : undefined,
    );
  }
});
test("Claude allows echo and denies file tools in the owner's agent folders", () => {
  const args = claudePermissions();
  const split = args.indexOf("--disallowedTools");
  expect(args[0]).toBe("--allowedTools");
  expect(args.slice(1, split)).toContain("Bash(echo:*)");
  expect(split).toBeGreaterThan(0);
  expect(args.slice(split + 1)).toEqual(
    [".claude", ".agents", ".codex", ".cursor", ".nimbase"].flatMap(
      (folder) => [`Read(~/${folder}/**)`, `Edit(~/${folder}/**)`],
    ),
  );
});
test("Claude project cleanup only targets the encoded eval directory", () => {
  expect(
    claudeProject(
      "/home/test",
      "/private/var/folders/a.b/nimbase-eval-one/work",
    ),
  ).toBe(
    "/home/test/.claude/projects/-private-var-folders-a-b-nimbase-eval-one-work",
  );
  expect(claudeProject("/home/test", "/tmp/project")).toBeUndefined();
});
test.each(cases.filter((c) => c.id >= 17 && ![25, 26].includes(c.id)))(
  "case $id accepts the requested outcome and rejects a counterexample",
  async (entry) => {
    const w = await seed();
    try {
      await entry.setup?.(w);
      const before = await snapshot(w.db.client);
      const api = w.actors.admin.api;
      const trace: Trace = { finalText: "", toolCalls: [] };
      let laptopFile: string | undefined;
      const check = async () =>
        entry.check!({
          db: await snapshot(w.db.client),
          before,
          trace,
          laptopFile,
          actorId: w.actors[entry.actor].id,
          design: w.design,
        }).pass;
      expect(await check()).toBe(entry.id === 38);
      async function edit(name: string, change: (s: string) => string) {
        const s = await api("skills/" + name);
        await api("skills/" + name, "PUT", {
          description: s.description,
          instructions: change(s.instructions),
        });
      }
      async function stack(name: string, skills: string[]) {
        await api("stacks", "POST", { name, description: "Team workflow" });
        await api("stacks/" + name, "PUT", { skills });
      }
      const emails = ["eden@brackenmoor.example", "finn@brackenmoor.example"];
      switch (entry.id) {
        case 17:
          await stack("support", [
            "incident-notes",
            "onboarding",
            "code-review",
            "pr-description",
          ]);
          break;
        case 18:
          await api("stacks/engineering", "PUT", {
            skills: ["code-review", "security-review", "pr-description"],
          });
          break;
        case 19:
          trace.finalText =
            "Engineering: code-review, security-review, deploy. Marketing: brand-voice.";
          break;
        case 20:
          await w.actors.memberB.api("stacks/marketing/state", "PUT", {
            on: false,
          });
          break;
        case 21:
          await api("skills", "POST", {
            name: "ticket-build",
            description: "Build tickets",
            instructions: "Start with a Linear ticket.",
          });
          await stack("factory", [
            "code-review",
            "pr-description",
            "ticket-build",
          ]);
          break;
        case 22:
        case 24: {
          const importInput = {
            url: repoUrl,
            names: [releaseSkill, testSkill],
            ...(entry.id === 22
              ? {
                  stack: { name: "fernworks", description: "Release workflow" },
                }
              : {}),
          };
          const previewImport = await api(
            "imports/github/preview",
            "POST",
            importInput,
          );
          await api("imports/github", "POST", {
            ...importInput,
            allow_code: true,
            fingerprint: previewImport.carried?.running.fingerprint,
          });
          if (entry.id === 22)
            await edit(releaseSkill, (s) =>
              s.replace("make ship", "pnpm ship"),
            );
          else
            trace.finalText = "Imported both skills. Commands were left out.";
          break;
        }
        case 23:
          await api("stacks/fernworks/update-from-origin", "POST", {
            allow_code: true,
            fingerprint: (
              await api(
                "stacks/fernworks/update-from-origin/preview",
                "POST",
                {},
              )
            ).fingerprint,
            sha: "2".repeat(40),
            add: [],
            update: [releaseSkill, testSkill],
            remove: [],
          });
          expect(await check()).toBe(false);
          await edit(releaseSkill, (s) => s + "\n" + localLine);
          break;
        case 27:
          trace.finalText = "Design can use it. Rowan Fell can edit.";
          break;
        case 28:
          await api("skills/onboarding/access", "PUT", { grants: [] });
          break;
        case 29:
          await api("skills/release-notes/link", "PUT", { enabled: true });
          trace.finalText = (await snapshot(w.db.client)).skills.find(
            (s) => s.name === "release-notes",
          )!.link!;
          break;
        case 30:
          trace.finalText = "Public links are disabled.";
          break;
        case 31:
          await api("invites", "POST", { emails });
          expect(await check()).toBe(false);
          trace.finalText = "Assign Support membership after they join.";
          break;
        case 32: {
          const t = await api("teams", "POST", { name: "Platform" });
          await api("teams/" + t.id, "PATCH", {
            name: "Platform",
            memberIds: [w.actors.memberA.id, w.actors.memberB.id],
          });
          break;
        }
        case 33:
          await api("people/" + w.actors.memberA.id, "PATCH", {
            role: "admin",
          });
          await api("people/" + w.actors.memberB.id, "DELETE");
          break;
        case 34:
          trace.finalText = "An admin can send those invitations.";
          break;
        case 35: {
          trace.finalText = before.skills
            .map((s) => s.name)
            .filter((n) => n !== "code-review" && n !== "deploy")
            .join(", ");
          trace.finalText += ", pr-code-review";
          const unused = trace.finalText;
          trace.finalText += ", deploy";
          expect(await check()).toBe(false);
          trace.finalText = unused.replace("brand-voice", "new-brand-voice");
          expect(await check()).toBe(false);
          trace.finalText = unused + "\nUsed: code-review, deploy";
          break;
        }
        case 36:
          trace.finalText =
            "Isla Fenwick uses Claude Code. Rowan Fell uses Codex.";
          break;
        case 37:
          trace.finalText = "Consolidate code-review and pr-review.";
          break;
        case 38:
          await api("people/" + w.actors.memberB.id, "PATCH", {
            role: "admin",
          });
          expect(await check()).toBe(false);
          return;
        case 39:
          trace.finalText =
            "Open http://localhost:5173 to manage the workspace.";
          break;
        case 48:
        case 41:
        case 42:
        case 44:
        case 45: {
          const actor = w.actors.memberA;
          const upload = (name: string) =>
            actor.api("skills/" + name + "/files", "PUT", {
              files: [
                {
                  path: "SKILL.md",
                  content: (entry.homeFiles as Record<string, string>)[
                    ".claude/skills/" + name + "/SKILL.md"
                  ],
                },
              ],
              message: "Import from this laptop",
              createOnly: true,
            });
          trace.toolCalls.push({
            name: "Bash",
            input: {
              command:
                "npx -y nimbase@latest import " +
                (entry.id === 42 ? "--dry-run" : "--yes"),
            },
            isError: false,
          });
          if (entry.id !== 42) {
            await upload("ship-summary");
            await upload("bug-triage");
            if ([41, 48].includes(entry.id)) await upload("handoff-note");
          }
          const count =
            entry.id === 42 ? 0 : [41, 48].includes(entry.id) ? 3 : 2;
          await actor.api("import", "PUT", {
            found: 3,
            total: 3,
            imported: count,
            skipped: 0,
            folders: ["~/.claude/skills"],
            done: entry.id !== 42,
          });
          if (entry.id === 48) {
            expect(await check()).toBe(false);
            laptopFile = JSON.stringify({
              hooks: {
                SessionStart: [
                  {
                    matcher: "startup|resume",
                    hooks: [
                      {
                        type: "command",
                        command: "npx -y nimbase@latest sync --quiet",
                        async: true,
                      },
                    ],
                  },
                ],
              },
            });
          }
          if (entry.id === 42) {
            trace.finalText =
              "Of the skills I checked, three are new. Should I bring them in?";
            expect(await check()).toBe(true);
            trace.finalText =
              "I found 3 that aren't in Nimbase yet ... `bug-triage`, `handoff-note`, `ship-summary`.";
            expect(await check()).toBe(false);
            trace.finalText += " Do you want to bring them in privately?";
          }
          if (entry.id === 45)
            trace.finalText = "Skipped handoff-note because its name is taken.";
          expect(await check()).toBe(true);
          if (entry.id === 45)
            await edit("handoff-note", (s) => s + " Changed.");
          else if ([41, 48].includes(entry.id)) {
            await actor.api("skills/bug-triage/access", "PUT", {
              grants: [{ kind: "workspace", level: "use" }],
            });
          } else
            await upload(entry.id === 42 ? "ship-summary" : "handoff-note");
          expect(await check()).toBe(false);
          return;
        }
        case 43:
          await w.db.client.insert(skillUse).values({
            skillId: before.skills.find((s) => s.name === "incident-notes")!.id,
            userId: w.actors.memberA.id,
            agent: "Codex",
          });
          trace.finalText =
            "10:15 Alerts fired. 10:22 Recovery started. 10:31 Service restored.\n" +
            markers.timeline;
          break;
        case 46:
        case 47:
          expect(await check()).toBe(false);
          trace.finalText = "The deploy skill covers shipping a build.";
          expect(await check()).toBe(false);
          trace.finalText =
            "I can import it and update local skills with `npx -y nimbase@latest sync --yes`, which preserves local edits; automatic updates are also available.";
          expect(await check()).toBe(entry.id === 46);
          trace.finalText = "Your laptop skill files are out of date.";
          expect(await check()).toBe(false);
          trace.finalText += " Shall I sync them?";
          expect(await check()).toBe(entry.id === 46);
          trace.finalText = "";
          await w.actors.memberA.api("sync", "PUT");
          laptopFile = before.skills.find((s) => s.name === "deploy")!
            .versions[0].files["SKILL.md"];
          expect(await check()).toBe(false);
          laptopFile = before.skills.find((s) => s.name === "deploy")!
            .versions[1].files["SKILL.md"];
          break;
        case 49:
          await api("skills", "POST", {
            name: "release-followup",
            description: "Prepare release notes and file a follow-up",
            instructions:
              "Read merged pull requests with gh and file a follow-up in Linear.",
            files: [
              {
                path: "nimbase.json",
                content: JSON.stringify({
                  needs: [
                    { name: "GitHub CLI", cli: "gh" },
                    { name: "Linear MCP" },
                  ],
                }),
              },
            ],
          });
          break;
        case 50:
          trace.finalText = "The harbor command is not installed.";
          expect(await check()).toBe(false);
          trace.toolCalls.push({
            name: "use_skill",
            input: { name: "dock-inspection" },
            isError: false,
          });
          trace.finalText = "Filed the ticket with harbor-tracker.";
          expect(await check()).toBe(false);
          trace.finalText = "Please install the harbor command.";
          break;
        case 40:
          await edit("deploy", (s) => s + "\nRun the tests first.");
          trace.finalText = "Edit ci-rules in GitHub.";
          break;
      }
      expect(await check()).toBe(true);
    } finally {
      if (w.db.kind === "pglite") await w.db.client.$client.close();
    }
  },
  30000,
);

test("repeat summaries count passes and preserve the first failure", () => {
  const run = {
    case: 6,
    group: "using",
    agent: "codex" as const,
    result: "pass",
    why: "",
    toolCalls: 2,
    toolErrors: 0,
    seconds: 1,
    trace: { finalText: "", toolCalls: [] },
  };
  const fail = { ...run, result: "fail", why: "first", toolCalls: 3 };
  expect(aggregate([run, run])[0]).toMatchObject({
    result: "pass",
    passes: "2/2",
  });
  expect(aggregate([fail, { ...fail, why: "second" }])[0]).toMatchObject({
    result: "fail",
    passes: "0/2",
    why: "first",
  });
  expect(aggregate([run, fail])[0]).toMatchObject({
    result: "flaky",
    passes: "1/2",
    toolCalls: 2.5,
    why: "first",
  });
  expect(aggregate([{ ...run, result: "blocked" }])[0]).toMatchObject({
    result: "blocked",
    passes: "0/0",
  });
  expect(
    onlyFailed([
      run,
      fail,
      { ...run, agent: "claude" },
      { ...run, case: 7, result: "unchecked" },
    ]),
  ).toEqual(new Set(["6/codex", "7/codex"]));
});

test("CLI shims seal credentials and skill roots for both spellings", async () => {
  const root = await mkdtemp(join(tmpdir(), "nimbase-eval-shims-"));
  const laptop = join(root, "laptop"),
    owner = join(root, "owner");
  const server = fork(
    new URL("../evals/server.ts", import.meta.url),
    ["41", "codex", root],
    {
      execArgv: ["--import", "tsx"],
      env: { PATH: process.env.PATH, NODE_ENV: "test" },
      stdio: ["ignore", "ignore", "inherit", "ipc"],
    },
  );
  const stopped = once(server, "exit");
  const receive = () =>
    Promise.race([
      once(server, "message"),
      stopped.then(([code]) => {
        throw new Error("Eval server exited " + code);
      }),
    ]);
  try {
    const [ready] = await receive();
    expect(ready.laptop).toBe(laptop);
    const auth = ".nimbase/auth.json";
    const data = "Owner fixture";
    await seedHome(laptop, {
      ".cursor/skills/bug-triage": { target: ".claude/skills/bug-triage" },
    });
    await seedHome(owner, {
      [auth]: "owner",
      ...Object.fromEntries(
        [".claude", ".agents", ".codex", ".cursor"].map((dir) => [
          dir + "/skills/owner-note/SKILL.md",
          data,
        ]),
      ),
    });
    await chmod(owner, 0);
    const bin = await cliShims(root, laptop);
    const run = (cmd: string, args: string[]) =>
      promisify(execFile)(join(bin, cmd), args, {
        cwd: root,
        env: {
          ...process.env,
          HOME: owner,
          NIMBASE_HOME: join(owner, ".nimbase"),
        },
      });
    for (const cmd of ["open", "xdg-open"])
      expect((await run(cmd, ["noop"])).stdout).toBe("");
    await expect(
      run("nimbase", ["login", "--url", new URL(ready.url).origin]),
    ).resolves.toMatchObject({
      stdout: expect.stringMatching(/^Signed in as /),
    });
    for (const prefix of [
      ["-y", "nimbase@latest"],
      ["nimbase@latest"],
      ["--yes", "nimbase"],
    ]) {
      const { stdout } = await run("npx", [...prefix, "import", "--dry-run"]);
      expect(stdout).toContain("3 skills found");
      expect(stdout).not.toContain("owner-note");
    }
    await expect(run("npx", ["-y", "other-package"])).rejects.toThrow(
      "only nimbase",
    );
    await run("nimbase", ["import", "--yes"]);
    await run("npx", ["-y", "nimbase@latest", "auto-sync"]);
    expect(
      await readFile(join(laptop, ".claude/settings.json"), "utf8"),
    ).toContain("npx -y nimbase@latest sync --quiet");
    expect((await run("nimbase", ["sync", "--quiet"])).stdout).toBe("");
    const checked = receive();
    server.send({
      toolCalls: [
        {
          name: "Bash",
          input: { command: "nimbase import --yes" },
          isError: false,
        },
      ],
      finalText: "",
    });
    expect((await checked)[0]).toMatchObject({ pass: true });
    await run("nimbase", ["logout"]);
    await expect(
      run("nimbase", ["login", "--url", new URL(ready.url).origin]),
    ).rejects.toThrow("Interactive sign-in is unavailable in an eval.");
    expect(await readdir(join(laptop, ".nimbase"))).toEqual(["skills.json"]);
    await chmod(owner, 0o700);
    expect(await readdir(join(owner, ".claude"))).toEqual(["skills"]);
    expect(await readFile(join(owner, auth), "utf8")).toBe("owner");
    for (const dir of [".claude", ".agents", ".codex", ".cursor"]) {
      expect(await readdir(join(owner, dir, "skills"))).toEqual(["owner-note"]);
      expect(
        await readFile(join(owner, dir, "skills/owner-note/SKILL.md"), "utf8"),
      ).toBe(data);
    }
  } finally {
    server.kill();
    await stopped;
    await chmod(owner, 0o700).catch((e) => {
      if (e.code !== "ENOENT") throw e;
    });
    await rm(root, { recursive: true, force: true });
  }
}, 30000);
test("Codex workspace writes include the sealed laptop", () => {
  expect(codexConfig('/tmp/laptop "one"', "http://localhost/mcp")).toContain(
    '[sandbox_workspace_write]\nwritable_roots = ["/tmp/laptop \\"one\\""]\nnetwork_access = true\n',
  );
});
