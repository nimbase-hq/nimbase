import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { test, expect, vi } from "vitest";
import { Ajv } from "ajv";
import schema from "./schemas/cli.schema.json" with { type: "json" };
import { run } from "../cli/run.js";
import { commands, rootOptions, usage, codes } from "../cli/commands.js";
import { guides } from "../server/mcp/guide.js";
import { app, connection, person } from "./app.js";

vi.mock("node:fs/promises", async (load) => {
  const original = await load<typeof fs>();
  return { ...original, symlink: vi.fn(original.symlink) };
});
async function session(oauth = false) {
  const owner = await person("Fern", randomUUID() + "@ridge.example");
  await owner.request("workspaces", "POST", { name: "Ridge" });
  const send: typeof fetch = (url, init) => {
    const req = new Request(url, init);
    if (!oauth) {
      req.headers.delete("authorization");
      req.headers.set("cookie", owner.cookie);
    }
    return Promise.resolve(app.fetch(req));
  };
  const token = oauth
    ? (await connection(send, owner.cookie)).token
    : undefined;
  const home = await fs.mkdtemp(join(tmpdir(), "scenario-"));
  const address = "http://localhost:5173";
  let root = join(home, "project");
  await fs.mkdir(root);
  await fs.mkdir(join(home, ".nimbase"));
  await fs.writeFile(
    join(home, ".nimbase/auth.json"),
    JSON.stringify({
      address,
      accessToken: token,
      expiry: Date.now() + 3600000,
    }),
  );
  async function setup(line: string) {
    const [action, name] = line.split(" ");
    if (action === "agent") await fs.mkdir(join(home, name));
    else if (action === "checkout") {
      const fresh = join(home, "fresh");
      await fs.mkdir(fresh);
      for (const f of ["nimbase.json", "nimbase.lock"])
        await fs.copyFile(join(root, f), join(fresh, f));
      root = fresh;
    } else if (action === "unlock") await fs.unlink(join(root, "nimbase.lock"));
    else if (action === "edit")
      await fs.appendFile(
        join(home, ".agents/skills", name, "SKILL.md"),
        "\nRevision\n",
      );
    else {
      const body = {
        name,
        description: "Guide",
        instructions: action === "revise" ? "Revised" : "First",
      };
      const response =
        action === "create"
          ? await owner.request("skills", "POST", body)
          : action === "revise"
            ? await owner.request("skills/" + name, "PUT", {
                description: body.description,
                instructions: body.instructions,
              })
            : await owner.request("skills/" + name + "/state", "PUT", {
                state: action,
                ...(action === "deprecated" ? { reason: "Retired" } : {}),
              });
      expect(response.ok, await response.text()).toBe(true);
    }
  }
  async function invoke(
    args: string[],
    transport: typeof fetch = send,
    env: NodeJS.ProcessEnv = {},
  ) {
    const output: string[] = [];
    const errors: string[] = [];
    const status = await run(args, {
      home,
      cwd: () => root,
      env: { NIMBASE_URL: address, ...env },
      terminal: true,
      enter: async () => {
        throw new Error("Unexpected interactive prompt");
      },
      fetch: transport,
      write: (s) => output.push(s),
      error: (s) => errors.push(s),
    });
    const normalize = (output: string[]) =>
      output
        .join("\n")
        .replaceAll(home, "<home>")
        .replace(/sha256-[a-f0-9]{64}/g, "<hash>")
        .replace(/localhost:\d+/g, "localhost:<port>")
        .replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "<time>");
    return { status, text: normalize(output), stderr: normalize(errors) };
  }
  return {
    setup,
    home,
    send,
    invoke,
    file: (path: string) => fs.readFile(join(root, path), "utf8"),
    close: () => fs.rm(home, { recursive: true, force: true }),
  };
}
function matches(actual: string, expected: string[]) {
  const pattern = expected
    .map((line) =>
      line === "..."
        ? "(?:[^\\n]*\\n)*"
        : line
            .split("[..]")
            .map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
            .join("[^\\n]*") + "\\n",
    )
    .join("");
  return new RegExp("^" + pattern + "$").test(actual ? actual + "\n" : "");
}
const dir = "tests/scenarios";
for (const file of (await fs.readdir(dir)).filter((f) => f.endsWith(".md")))
  test(file, async () => {
    const path = join(dir, file),
      original = await fs.readFile(path, "utf8"),
      s = await session();
    const update = process.env.UPDATE_SCENARIOS === "1";
    let rewritten = "",
      offset = 0;
    try {
      for (const block of original.matchAll(
        /^```([^\n]*)\n([\s\S]*?)^```$/gm,
      )) {
        rewritten += original.slice(offset, block.index);
        offset = block.index + block[0].length;
        const [, label, body] = block;
        let result = body;
        if (label === "setup")
          for (const line of body.trimEnd().split("\n")) await s.setup(line);
        else if (label.startsWith("file ")) {
          const content = await s.file(label.slice(5));
          if (update) result = content + "\n";
          else expect(content).toBe(body.slice(0, -1));
        } else {
          result = "";
          for (const group of body.trimEnd().split(/\n(?=\$ nimbase )/)) {
            const [cmd, ...lines] = group.split("\n");
            expect(cmd).toMatch(/^\$ nimbase /);
            const response = await s.invoke(cmd.slice(10).split(/\s+/));
            const { status } = response;
            const text = label === "stderr" ? response.stderr : response.text;
            const exit = lines.at(-1)?.startsWith("? ")
              ? lines.pop()
              : undefined;
            expect(status, cmd + " " + text).toBe(Number(exit?.slice(2) ?? 0));
            const match = matches(text, lines);
            if (!update) expect(match, text).toBe(true);
            result +=
              [
                cmd,
                ...(match ? lines : text ? text.split("\n") : []),
                ...(exit ? [exit] : []),
              ].join("\n") + "\n";
          }
        }
        rewritten += "```" + label + "\n" + result + "```";
      }
      if (update) await fs.writeFile(path, rewritten + original.slice(offset));
    } finally {
      await s.close();
    }
  });
const ajv = new Ajv();
async function check(
  s: Awaited<ReturnType<typeof session>>,
  cmd: string,
  ok = true,
) {
  const { text, status } = await s.invoke([...cmd.split(" "), "--json"]);
  const data = JSON.parse(text);
  expect(status, text).toBe(ok ? 0 : 1);
  const key = ok
    ? (commands.find((c) => c.name === cmd.split(" ")[0])?.name ?? "connector")
    : "error";
  const validate = ajv.compile({ ...schema, $ref: "#/$defs/" + key });
  expect(validate(data), JSON.stringify(validate.errors)).toBe(true);
  return data.data;
}
test.each([
  "login",
  "logout",
  "agents",
  "status",
  "sync --yes",
  "publish fern",
  "import --dry-run",
  "auto-sync",
  "add fern",
  "install",
  "outdated",
  "update",
  "remove fern",
  "commands",
  "find-skills",
])("%s returns schema-valid success and failure envelopes", async (cmd) => {
  const name = cmd.split(" ")[0];
  const s = await session(["commands", "find-skills"].includes(name));
  try {
    await s.setup("create fern");
    if (["install", "outdated", "update", "remove"].includes(name))
      await check(s, "add fern");
    if (["publish", "import"].includes(name)) await check(s, "sync --yes");
    if (name === "sync" || name === "import") {
      const response = await s.invoke([name, "--json"]);
      expect(JSON.parse(response.text).error).toMatchObject({
        code: "usage",
        message: expect.stringContaining("--yes"),
      });
    }
    if (name === "find-skills") {
      const response = await s.invoke([
        name,
        "--json",
        JSON.stringify({ query: "fern" }),
        "--json",
      ]);
      expect(JSON.parse(response.text).data.text).toContain("fern");
    }
    await check(s, cmd);
    await check(s, name + " --invalid", false);
  } finally {
    await s.close();
  }
});
test("command map and documentation match the available commands", async () => {
  const s = await session(true);
  try {
    const tools = await check(s, "commands");

    const map = JSON.parse((await s.invoke(["--map", "json"])).text);
    expect(Object.keys(map.compatibilityFlags).sort()).toEqual([
      "force",
      "message",
      "url",
      "yes",
    ]);
    expect(map.compatibilityFlags.message.short).toBe("m");
    expect(map.commands.map((c: { name: string }) => c.name)).toEqual(
      [...commands, ...rootOptions, ...tools].map((c) => c.name),
    );
    const toolTransport: typeof fetch = async (input, init) => {
      const rpc = JSON.parse(String(init?.body));
      if (rpc.method !== "tools/call")
        return app.fetch(new Request(input, init));
      return Response.json({
        jsonrpc: "2.0",
        id: rpc.id,
        result: {
          content: [{ type: "text", text: rpc.params.name }],
          structuredContent: { count: 1 },
        },
      });
    };
    const connectorSchema = ajv.compile({
      ...schema,
      $ref: "#/$defs/connector",
    });
    const errorSchema = ajv.compile({ ...schema, $ref: "#/$defs/error" });
    for (const tool of tools) {
      const input = Object.fromEntries(
        Object.entries(
          tool.flags as Record<string, { required?: boolean; type?: string }>,
        )
          .filter(([, flag]) => flag.required)
          .map(([key, flag]) => [
            key.replaceAll("-", "_"),
            flag.type === "array" ? [] : flag.type === "number" ? 1 : "fern",
          ]),
      );
      const result = await s.invoke(
        [tool.name, "--json", JSON.stringify(input), "--json"],
        toolTransport,
      );
      expect(result.status, result.text).toBe(0);
      const envelope = JSON.parse(result.text);
      expect(connectorSchema(envelope), tool.name).toBe(true);
      expect(envelope.data).toEqual({
        text: tool.name.replaceAll("-", "_"),
        count: 1,
      });
      const failure = await s.invoke(
        [tool.name, "--invalid", "--json"],
        toolTransport,
      );
      expect(failure.status).toBe(1);
      expect(errorSchema(JSON.parse(failure.text)), tool.name).toBe(true);
    }
    const readme = await fs.readFile("cli/README.md", "utf8");
    for (const c of commands) {
      const row = readme
        .split("\n")
        .find(
          (line) =>
            line.startsWith("| `nimbase " + c.name + " ") ||
            line.startsWith("| `nimbase " + c.name + "`"),
        );
      for (const [name, spec] of Object.entries(c.flags)) {
        if (name !== "json")
          expect(row).toMatch(
            new RegExp(
              ("short" in spec ? "-" + spec.short : "--" + name) + "\\b",
            ),
          );
      }
    }
    for (const doc of [
      readme
        .split("\n")
        .filter((l) => l.startsWith("|"))
        .join("\n"),
      usage,
      guides["local-files"],
    ]) {
      const names = [...doc.matchAll(/nimbase(?:@latest)? ([a-z][\w-]*)/g)]
        .map((m) => m[1])
        .filter((n) => n !== "CLI");
      for (const c of commands) expect(names).toContain(c.name);
      const all = [...commands, ...tools];
      for (const name of names)
        expect(
          all.some((c) => c.name === name),
          name,
        ).toBe(true);
      for (const [, short] of doc
        .replaceAll("npx -y", "npx")
        .matchAll(/(?:^|[\s[])-([a-z])\b/g)) {
        expect(
          commands.some((c) =>
            Object.values(c.flags).some(
              (f) => "short" in f && f.short === short,
            ),
          ),
          short,
        ).toBe(true);
      }
      for (const [, flag] of doc
        .replaceAll("[--flag value]", "")
        .matchAll(/--([a-z][\w-]*)/g))
        expect(
          rootOptions.some((o) => o.name === "--" + flag) ||
            all.some((c) => Object.hasOwn(c.flags, flag)),
          flag,
        ).toBe(true);
    }
    expect(
      usage
        .match(/Codes: ([^.]+)/)?.[1]
        .split(", ")
        .sort(),
    ).toEqual([...codes].sort());
    expect(
      schema.$defs.error.properties.error.properties.code.enum.sort(),
    ).toEqual([...codes].sort());
  } finally {
    await s.close();
  }
});

test("odd positional forms retain usage errors", async () => {
  const s = await session();
  try {
    for (const args of [
      "--yes commands",
      "--force commands",
      "--url https://ridge.example commands",
      "-m x commands",
      "-mx commands",
      "-- commands",
      "--yes --yes commands",
      "--yes unknown",
      "publish",
      "status extra",
      "publish fern moss",
    ]) {
      expect(await s.invoke(args.split(" ")), args).toEqual({
        status: 1,
        text: "",
        stderr: usage,
      });
    }
  } finally {
    await s.close();
  }
});

test("discovery and quiet sync tolerate unavailable transports", async () => {
  const s = await session();
  try {
    expect((await s.invoke(["--map", "--help"])).text).toContain(
      "sync --quiet --json exits 0",
    );
    expect((await s.invoke(["--help"])).text).toBe(usage);
    const offline = async () => {
      throw new TypeError("offline");
    };
    for (const fetch of [
      offline,
      async () => Response.json({ message: "Busy" }, { status: 500 }),
      async () => new Response("{"),
    ]) {
      for (const args of [["--map"], ["--map", "json"]]) {
        const result = await s.invoke(args, fetch);
        expect(result.status).toBe(0);
        expect(result.text).toContain(
          "Connector commands could not be listed.",
        );
        expect(result.text).toContain("publish");
      }
    }
    for (const code of ["network", "auth"]) {
      const result = await s.invoke(["sync", "--quiet", "--json"], offline);
      expect(result.status).toBe(0);
      expect(JSON.parse(result.text).error.code).toBe(code);
      expect(
        JSON.parse((await s.invoke(["find-skills", "--json"], offline)).text)
          .error.code,
      ).toBe(code);
      await s.invoke(["logout"]);
    }
  } finally {
    await s.close();
  }
});

test("comparison, sync outcomes, publishing and base fetch failures", async () => {
  const s = await session();
  try {
    await s.setup("create fern");
    expect(await check(s, "sync --yes")).toMatchObject([
      { state: "new", action: "installed" },
    ]);
    expect(await check(s, "sync --yes")).toMatchObject([
      { state: "up to date", action: "unchanged" },
    ]);
    expect(await check(s, "publish fern")).toMatchObject({ changed: false });
    await s.setup("edit fern");
    expect(await check(s, "sync --yes")).toMatchObject([
      { state: "changed here", action: "skipped", note: "changed here" },
    ]);
    expect(await check(s, "publish fern")).toMatchObject({ changed: true });
    await s.setup("revise fern");
    await s.setup("edit fern");
    for (const args of [["status"], ["sync", "--yes"], ["publish", "fern"]]) {
      const result = await s.invoke(args, (url, init) =>
        String(url).includes("/versions/")
          ? Promise.resolve(
              Response.json({ message: "Base unavailable." }, { status: 409 }),
            )
          : s.send(url, init),
      );
      expect(result.stderr).toBe("Base unavailable.");
      expect(result.status).toBe(1);
    }
  } finally {
    await s.close();
  }
});

test("JSON input and local validation", async () => {
  const s = await session(true);
  try {
    expect((await s.invoke(["find-skills", "--json", ""])).stderr).toMatch(
      /JSON/i,
    );
    for (const args of [
      ["commands", "--json", "extra"],
      ["publish", "fern", "--bump", "bad", "--json"],
    ]) {
      let requests = 0;
      const result = await s.invoke(args, async () => {
        requests++;
        return new Response();
      });
      expect(JSON.parse(result.text).error.code).toBe("usage");
      expect(requests).toBe(0);
    }
    for (const [message, code] of [
      ["Skill not found.", "not_found"],
      ["fern is archived. Restore it first.", "archived"],
      ["Other", "error"],
    ]) {
      const result = await s.invoke(
        ["find-skills", "--query", "fern", "--json"],
        (url, init) =>
          JSON.parse(String(init?.body)).method === "tools/call"
            ? Promise.resolve(
                Response.json({
                  result: { isError: true, content: [{ text: message }] },
                }),
              )
            : s.send(url, init),
      );
      expect(JSON.parse(result.text).error.code).toBe(code);
    }
  } finally {
    await s.close();
  }
});
test("home sync reconciles existing records when agents appear", async () => {
  const s = await session();
  try {
    await s.setup("agent .claude");
    await s.setup("create fern");
    expect((await s.invoke(["sync", "--yes"])).status).toBe(0);
    const canonical = join(s.home, ".agents/skills/fern");
    expect(await fs.readlink(join(s.home, ".claude/skills/fern"))).toBe(
      canonical,
    );
    const index = join(s.home, ".nimbase/skills.json");
    const before = await fs.readFile(index, "utf8");
    for (const agent of [".cline", ".hermes", ".cursor"])
      await s.setup("agent " + agent);
    await fs.mkdir(join(s.home, ".cline/skills/fern"), { recursive: true });
    const hermes = join(s.home, ".hermes/skills");
    await fs.symlink(join(s.home, ".cursor"), hermes);
    const skipped = await s.invoke(["sync", "--yes"]);
    expect(skipped.status).toBe(0);
    expect(skipped.text).toContain(
      "Skipped 1 occupied path in ~/.cline/skills.",
    );
    expect(skipped.text).toContain(
      "Skipped Hermes: ~/.hermes/skills is a link.",
    );
    expect((await s.invoke(["agents"])).text).toContain(
      "Hermes: not linked: ~/.hermes/skills is a link",
    );
    expect(await fs.readdir(join(s.home, ".cursor"))).toEqual([]);
    await fs.unlink(hermes);
    expect((await s.invoke(["sync", "--yes"])).text).toContain(
      "Linked 1 skill into ~/.hermes/skills.",
    );
    expect(await fs.readFile(index, "utf8")).toBe(before);
    expect(await fs.readlink(join(hermes, "fern"))).toBe(canonical);
    expect(
      (await fs.lstat(join(s.home, ".cline/skills/fern"))).isDirectory(),
    ).toBe(true);
    await fs.rmdir(join(s.home, ".cline/skills/fern"));
    expect((await s.invoke(["sync", "--yes"])).status).toBe(0);
    expect(await fs.readlink(join(s.home, ".cline/skills/fern"))).toBe(
      canonical,
    );
    await fs.unlink(join(hermes, "fern"));
    await fs.symlink(join(s.home, "project"), join(hermes, "fern"));
    await s.setup("archived fern");
    expect((await s.invoke(["sync", "--yes"])).status).toBe(0);
    expect(await fs.readdir(join(s.home, ".cline/skills"))).toEqual([]);
    expect(await fs.readlink(join(hermes, "fern"))).toBe(
      join(s.home, "project"),
    );
    expect(await fs.readdir(join(s.home, ".cursor"))).toEqual([]);
  } finally {
    await s.close();
  }
});

test("agent link failures leave team updates and other agents independent", async () => {
  const s = await session();
  const cline = join(s.home, ".cline/skills");
  try {
    for (const a of [".cline", ".hermes", ".kiro"]) await s.setup("agent " + a);
    await fs.mkdir(cline);
    const original = await vi.importActual<typeof fs>("node:fs/promises");
    vi.mocked(fs.symlink).mockImplementation(async (target, path, type) => {
      if (String(path).startsWith(cline + "/"))
        throw new Error("Permission denied");
      return original.symlink(target, path, type);
    });
    await s.setup("create fern");
    const first = await s.invoke(["sync", "--yes"]);
    expect(first.status).toBe(0);
    expect(first.text).toContain("Could not link into ~/.cline/skills:");
    for (const a of [".kiro", ".hermes"])
      expect(await fs.readlink(join(s.home, a, "skills/fern"))).toBe(
        join(s.home, ".agents/skills/fern"),
      );
    await s.setup("revise fern");
    expect(await s.invoke(["sync", "--quiet"])).toEqual({
      status: 0,
      text: "",
      stderr: "",
    });
    expect(
      await fs.readFile(join(s.home, ".agents/skills/fern/SKILL.md"), "utf8"),
    ).toContain("Revised");
    vi.mocked(fs.symlink).mockReset();
    await fs.symlink(join(s.home, ".agents/skills/orphan"), join(cline, "old"));
    await fs.mkdir(join(s.home, ".agents/skills/unrecorded"));
    await fs.symlink(
      "../../.agents/skills/unrecorded",
      join(cline, "unrecorded"),
    );
    const sync = await s.invoke(["sync", "--yes"]);
    expect(sync.text).toContain(
      "Linked 1 skill into ~/.cline/skills. Removed 2 links from ~/.cline/skills.",
    );
    expect(await fs.readdir(cline)).toEqual(["fern"]);
    await s.setup("edit fern");
    await s.setup("archived fern");
    expect((await s.invoke(["sync", "--yes"])).text).toContain(
      "Kept local folder fern.",
    );
    expect(await fs.readdir(cline)).toEqual(["fern"]);
    expect((await s.invoke(["sync", "--yes"])).status).toBe(0);
    expect(await fs.readdir(cline)).toEqual(["fern"]);
  } finally {
    vi.mocked(fs.symlink).mockReset();
    await s.close();
  }
});
test("agent configuration problems are informational", async () => {
  const s = await session();
  try {
    await s.setup("agent .claude");
    await s.setup("create fern");
    await fs.symlink(s.home, join(s.home, ".cline"));
    for (const value of ["\0", "x".repeat(5000), s.home]) {
      const env = {
        CLAUDE_CONFIG_DIR: value,
        CODEX_HOME: value,
        PI_CODING_AGENT_DIR: value,
      };
      const sync = await s.invoke(["sync", "--yes", "--json"], s.send, env);
      expect(sync.status).toBe(0);
      expect(JSON.parse(sync.text).data).toContainEqual({
        note: "Skipped Cline: ~/.cline is a link.",
      });
      const agents = await s.invoke(["agents"], s.send, env);
      expect(agents.text).toContain(
        "Claude Code: linked into ~/.claude/skills. CLAUDE_CONFIG_DIR is set; Claude Code may read another folder.",
      );
      expect(agents.text).toContain("Cline: not linked: ~/.cline is a link");
    }
    await fs.unlink(join(s.home, ".cline"));
    await fs.writeFile(join(s.home, ".cline"), "");
    expect((await s.invoke(["sync", "--yes"])).text).toContain(
      "Skipped Cline: ~/.cline is not a directory.",
    );
  } finally {
    await s.close();
  }
});
