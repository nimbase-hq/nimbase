import * as fs from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { run } from "../cli/run.js";

vi.mock("node:fs/promises", async (load) => {
  const original = await load<typeof fs>();
  return {
    ...original,
    rename: vi.fn(original.rename),
    writeFile: vi.fn(original.writeFile),
  };
});
let holdDownload: Promise<void> | undefined;
let env: NodeJS.ProcessEnv;
let home: string, root: string;
let names: string[], latest: string, path: string;
let platform: NodeJS.Platform;
let failure: number, active: number, peak: number;
const requests: string[] = [];
beforeEach(async () => {
  home = await fs.mkdtemp(join(tmpdir(), "project-test-"));
  root = join(home, "checkout");
  await fs.mkdir(root);
  env = { NIMBASE_TOKEN: "example" };
  names = ["fern"];
  latest = "1.0.0";
  path = "script";
  platform = "linux";
  holdDownload = undefined;
  requests.length = 0;
  failure = active = peak = 0;
});
afterEach(async () => {
  vi.mocked(fs.rename).mockReset();
  vi.mocked(fs.writeFile).mockReset();
  await fs.chmod(root, 0o700);
  await fs.rm(home, { recursive: true, force: true });
});
async function invoke(...args: string[]) {
  const output: string[] = [];
  const status = await run([...args, "--json"], {
    platform,
    home,
    cwd: () => root,
    env,
    write: (s) => output.push(s),
    error: (s) => output.push(s),
    fetch: async (input) => {
      const url = new URL(String(input));
      requests.push(url.pathname);
      if (url.pathname === "/api/skills")
        return Response.json(names.map((name) => ({ name, semver: latest })));
      if (failure === -1) throw Error("Disconnected");
      if (failure)
        return Response.json(
          { message: "Download failed." },
          { status: failure },
        );
      active++;
      peak = Math.max(active, peak);
      await holdDownload;
      await new Promise((r) => setTimeout(r, 5));
      active--;
      return Response.json({
        files: [
          { path, content: "run", executable: true },
          { path: "guide", content: "guide" },
        ],
        attachments: [],
      });
    },
  });
  return { status, ...JSON.parse(output[0]) };
}
test("keeps portable locks and ignores mode changes on Windows and Finder metadata", async () => {
  await invoke("add", "fern");
  const locked = await fs.readFile(join(root, "nimbase.lock"), "utf8");
  platform = "win32";
  await fs.rm(join(root, ".claude"), { recursive: true });
  expect((await invoke("install", "--frozen")).status).toBe(0);
  const folder = join(root, ".claude/skills/fern");
  await fs.chmod(join(folder, path), 0o600);
  await fs.writeFile(join(folder, ".DS_Store"), "");
  expect((await invoke("install", "--force")).status).toBe(0);
  expect(await fs.readFile(join(root, "nimbase.lock"), "utf8")).toBe(locked);
});
test("reclaims abandoned work and keeps live owners", async () => {
  const guard = join(root, ".nimbase-project.lock");
  await fs.mkdir(guard);
  await fs.mkdir(join(guard, "backup"));
  const owner = { pid: process.pid, host: hostname(), start: Date.now() };
  await fs.writeFile(join(guard, "owner"), JSON.stringify(owner));
  expect((await invoke("add", "fern")).error.code).toBe("busy");
  await fs.writeFile(
    join(guard, "owner"),
    JSON.stringify({ ...owner, pid: 2147483647 }),
  );
  expect((await invoke("add", "fern")).status).toBe(0);
  expect(await fs.readdir(root)).not.toContain(".nimbase-project.lock");
});
test("verifies a read-only checkout without taking a write lock", async () => {
  await invoke("add", "fern");
  await fs.chmod(root, 0o555);
  expect((await invoke("install", "--frozen")).status).toBe(0);
});
test.each([
  [401, "auth"],
  [500, "error"],
  [-1, "network"],
  [404, "not_found"],
] as const)(
  "preserves download failure %s during frozen installs",
  async (code, expected) => {
    await invoke("add", "fern");
    await fs.rm(join(root, ".claude"), { recursive: true });
    failure = code;
    expect(await invoke("install", "--frozen")).toMatchObject({
      status: 1,
      error: { code: expected },
    });
  },
);
test("keeps pins until explicitly floated and reports deleted skills", async () => {
  await fs.writeFile(join(home, "nimbase.json"), "{}");
  await invoke("add", "fern@1.0.0");
  latest = "2.0.0";
  for (const command of ["add", "update"])
    expect((await invoke(command, "fern")).data).toContainEqual({
      name: "fern",
      version: "1.0.0",
      action: "pinned",
    });
  requests.length = 0;
  expect((await invoke("install")).status).toBe(0);
  expect(requests).toHaveLength(1);
  expect((await invoke("add", "fern@latest")).data[0].version).toBe(latest);
  names = [];
  expect((await invoke("install")).data[0].action).toBe("unavailable");
  expect((await invoke("outdated")).data[0].action).toBe("unavailable");
});
test("bounds parallel version downloads", async () => {
  names = ["aa", "bb", "cc", "dd", "ee"];
  expect((await invoke("add", ...names)).status).toBe(0);
  expect(peak).toBeGreaterThan(1);
  expect(peak).toBeLessThanOrEqual(4);
});
test("rejects malformed specifications, unsafe server versions and reserved Windows names", async () => {
  for (const spec of ["aa@", "aa@1", "--bad-option"])
    expect((await invoke("add", spec)).error.code).toBe("usage");
  latest = "../bad";
  expect((await invoke("add", "fern")).status).toBe(1);
  expect(requests.every((r) => r === "/api/skills")).toBe(true);
  platform = "win32";
  latest = "1.0.0";
  path = "folder/aux.txt";
  expect((await invoke("add", "fern")).error.message).toContain(
    "Windows device",
  );
  names = ["con"];
  expect((await invoke("add", "con")).error.message).toContain(
    "Windows device",
  );
});
test("home commands ignore the project token", async () => {
  const fetch = vi.fn();
  for (const command of ["sync", "status", "publish", "find-skills"])
    expect(
      await run(command === "publish" ? [command, "fern"] : [command], {
        home,
        env: { NIMBASE_TOKEN: "example" },
        fetch,
        write: () => {},
        error: () => {},
      }),
    ).toBe(1);
  expect(fetch).not.toHaveBeenCalled();
});

test("preserves target folders matching old staging and backup patterns", async () => {
  await invoke("add", "fern");
  const target = join(root, ".claude/skills");
  await fs.rename(
    join(target, "fern"),
    join(target, "fern.12345678-1234-4234-9234-123456789abc"),
  );
  await fs.mkdir(join(target, ".nimbase-ABC123"));
  expect((await invoke("install", "--frozen")).status).toBe(0);
  expect((await fs.readdir(target)).sort()).toEqual([
    ".nimbase-ABC123",
    "fern",
    "fern.12345678-1234-4234-9234-123456789abc",
  ]);
});
test("reports manifest entries absent from the lock", async () => {
  await invoke("add", "fern");
  await fs.writeFile(
    join(root, "nimbase.lock"),
    JSON.stringify({ version: 1, skills: {} }),
  );
  expect(await invoke("outdated")).toMatchObject({
    status: 3,
    data: [
      {
        name: "fern",
        locked: null,
        latest: "1.0.0",
        pinned: false,
        action: "unlocked",
      },
    ],
  });
});

test("documents laptop installs and stable JSON results", async () => {
  const { guides } = await import("../server/mcp/guide.js");
  for (const doc of [
    guides["local-files"],
    await fs.readFile(new URL("../cli/README.md", import.meta.url), "utf8"),
  ]) {
    expect(doc).toContain("signed-in laptop");
    expect(doc).toContain("NIMBASE_TOKEN");
  }
  const output: string[] = [];
  await run(["install", "--help", "--json"], { write: (s) => output.push(s) });
  expect(output.join(" ")).toContain("--version always print plain text");
  expect(output.join(" ")).toContain("{ok:false,error:{code,message}}");
});

test("upgrades older executable locks on a modeless filesystem", async () => {
  await invoke("add", "fern");
  const file = join(root, "nimbase.lock");
  const lock = JSON.parse(await fs.readFile(file, "utf8"));
  delete lock.skills.fern.executablePaths;
  await fs.writeFile(file, JSON.stringify(lock));
  platform = "win32";
  expect((await invoke("install")).status).toBe(0);
  expect(
    JSON.parse(await fs.readFile(file, "utf8")).skills.fern.executablePaths,
  ).toEqual(["script"]);
  requests.length = 0;
  expect((await invoke("install", "--frozen")).status).toBe(0);
  expect(requests).toHaveLength(1);
});

test("only one contender reclaims a stale guard", async () => {
  await fs.writeFile(
    join(root, "nimbase.json"),
    JSON.stringify({ skills: {} }),
  );
  const guard = join(root, ".nimbase-project.lock");
  await fs.mkdir(guard);
  await fs.writeFile(
    join(guard, "owner"),
    JSON.stringify({ pid: 2147483647, host: hostname() }),
  );
  const inode = (await fs.stat(guard)).ino;
  let release!: () => void;
  holdDownload = new Promise((resolve) => {
    release = resolve;
  });
  let finished = 0;
  const pending = Promise.all(
    Array.from({ length: 12 }, () =>
      invoke("add", "fern").finally(() => finished++),
    ),
  );
  try {
    await vi.waitFor(() => expect(active).toBe(1));
    const records = await fs.readdir(guard);
    const marker = records.find((name) => name.startsWith("owner-"))!;
    const holder = JSON.parse(await fs.readFile(join(guard, marker), "utf8"));
    await vi.waitFor(() => expect(finished).toBe(11));
    expect((await fs.stat(guard)).ino).toBe(inode);
    expect(await fs.readdir(guard)).toEqual(records);
    expect((await fs.stat(join(guard, holder.id))).isDirectory()).toBe(true);
  } finally {
    release();
    await pending;
  }
  const results = await pending;
  expect(results.filter((r) => r.status === 0)).toHaveLength(1);
  expect(results.filter((r) => r.error?.code === "busy")).toHaveLength(11);
});
test.each(["unreadable", "foreign", "live"])(
  "keeps a %s owner regardless of age",
  async (kind) => {
    const guard = join(root, ".nimbase-project.lock");
    await fs.mkdir(guard);
    await fs.writeFile(
      join(guard, "owner"),
      kind === "unreadable"
        ? "{"
        : JSON.stringify({
            start: 0,
            host: kind === "live" ? hostname() : "remote",
            pid: process.pid,
          }),
    );
    expect((await invoke("add", "fern")).error.message).toContain(
      guard + " if no other nimbase command is running",
    );
  },
);
test("local environment files protect an installed copy", async () => {
  await invoke("add", "fern");
  const local = join(root, ".claude/skills/fern/.env.local");
  await fs.writeFile(local, "local");
  latest = "2.0.0";
  for (const args of [["update"], ["remove", "fern"]])
    expect((await invoke(...args)).error.code).toBe("edited");
  expect(await fs.readFile(local, "utf8")).toBe("local");
});
test.each([1, 2, 3, 4, 5])("rolls back update rename %i", async (step) => {
  await invoke("add", "fern", "--target", "tools");
  const paths = [
    "nimbase.json",
    "nimbase.lock",
    ".claude/skills/fern/script",
    "tools/fern/script",
  ];
  const snapshot = () =>
    Promise.all(paths.map((p) => fs.readFile(join(root, p), "utf8")));
  const before = await snapshot();
  latest = "2.0.0";
  path = "new";
  const original = await vi.importActual<typeof fs>("node:fs/promises");
  let count = 0;
  vi.mocked(fs.rename).mockImplementation(async (from, to) => {
    if (++count === step) throw Error("Injected move failure");
    await original.rename(from, to);
  });
  expect((await invoke("update")).status).toBe(1);
  expect(await snapshot()).toEqual(before);
  for (const target of [".claude/skills", "tools"])
    expect((await fs.readdir(join(root, target, "fern"))).sort()).toEqual([
      "guide",
      "script",
    ]);
});
test.each([0o644, 0o755])("reads back filesystem modes %i", async (mode) => {
  const original = await vi.importActual<typeof fs>("node:fs/promises");
  vi.mocked(fs.writeFile).mockImplementation(async (file, data, opts) => {
    await original.writeFile(file, data, opts);
    if (typeof file === "string") await fs.chmod(file, mode);
  });
  expect((await invoke("add", "fern")).status).toBe(0);
  await fs.writeFile(join(root, ".claude/skills/fern/._script"), "metadata");
  expect((await invoke("install", "--frozen")).status).toBe(0);
});
test("classifies configuration and project location errors", async () => {
  env.NIMBASE_TOKEN = "";
  expect((await invoke("add", "fern")).error.code).toBe("auth");
  env.NIMBASE_TOKEN = "example";
  env.NIMBASE_URL = "bad";
  expect((await invoke("add", "fern")).error.code).toBe("usage");
  delete env.NIMBASE_URL;
  root = home;
  expect((await invoke("add", "fern")).error.code).toBe("usage");
});

test("publishes and restores a target across devices", async () => {
  const target = join(root, "tools");
  const original = await vi.importActual<typeof fs>("node:fs/promises");
  let interrupt = false;
  vi.mocked(fs.rename).mockImplementation(async (from, to) => {
    if (
      String(from).startsWith(target + "/") !==
      String(to).startsWith(target + "/")
    )
      throw Object.assign(Error("Different devices"), { code: "EXDEV" });
    if (interrupt && to === join(root, "nimbase.lock"))
      throw Error("Interrupted");
    await original.rename(from, to);
  });
  expect((await invoke("add", "fern", "--target", "tools")).status).toBe(0);
  const lock = await fs.readFile(join(root, "nimbase.lock"));
  latest = "2.0.0";
  path = "new";
  interrupt = true;
  expect((await invoke("update")).status).toBe(1);
  expect(await fs.readFile(join(root, "nimbase.lock"))).toEqual(lock);
  expect(await fs.readdir(target)).toEqual(["fern"]);
  expect((await fs.readdir(join(target, "fern"))).sort()).toEqual([
    "guide",
    "script",
  ]);
});

test("restores the manifest when removal cannot publish the lock", async () => {
  await invoke("add", "fern");
  const manifest = await fs.readFile(join(root, "nimbase.json"));
  const original = await vi.importActual<typeof fs>("node:fs/promises");
  vi.mocked(fs.rename).mockImplementation(async (from, to) => {
    if (to === join(root, "nimbase.lock")) throw Error("Interrupted");
    await original.rename(from, to);
  });
  expect((await invoke("remove", "fern")).status).toBe(1);
  expect(await fs.readFile(join(root, "nimbase.json"))).toEqual(manifest);
  expect(
    await fs.readFile(join(root, ".claude/skills/fern/script"), "utf8"),
  ).toBe("run");
});
test.each([
  ["cline", ".cline/skills"],
  ["kiro", ".kiro/skills"],
  ["grok", ".grok/skills"],
  ["hermes", ".agents/skills"],
])(
  "add --agent %s preserves the default and installs the project target",
  async (id, target) => {
    expect((await invoke("add", "fern", "--agent", id)).status).toBe(0);
    expect(
      JSON.parse(await fs.readFile(join(root, "nimbase.json"), "utf8")).targets,
    ).toEqual([".claude/skills", target].sort());
    expect(await fs.readFile(join(root, target, "fern", "guide"), "utf8")).toBe(
      "guide",
    );
  },
);
test("rejects unknown and conflicting agent targets", async () => {
  expect((await invoke("add", "fern", "--agent", "missing")).error.code).toBe(
    "usage",
  );
  expect(
    (await invoke("add", "fern", "--agent", "cline", "--target", "tools")).error
      .code,
  ).toBe("usage");
});

test("adds several agent targets together", async () => {
  expect(
    (await invoke("add", "fern", "--agent", "kiro", "--agent", "cline")).status,
  ).toBe(0);
  for (const dir of [".kiro", ".cline"])
    expect(
      await fs.readFile(join(root, dir, "skills/fern/guide"), "utf8"),
    ).toBe("guide");
});
