import * as fs from "node:fs/promises";
import { dirname, join, win32, resolve, sep } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { z } from "zod";
import { hash, readFiles, stat, writeFolder, type LocalFile } from "./files.js";
import {
  skillName,
  retirementNote,
  type Retirement,
} from "../shared/skills.js";

export class ProjectError extends Error {
  constructor(
    readonly code:
      | "auth"
      | "error"
      | "usage"
      | "not_found"
      | "archived"
      | "integrity"
      | "edited"
      | "busy"
      | "changed",
    message: string,
  ) {
    super(message);
  }
}
const version = z.string().regex(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
const requestedVersion = z.union([version, z.literal("latest")]);
const pin = z.union([
  requestedVersion,
  z
    .strictObject({
      version: requestedVersion,
      optional: z.boolean().default(false),
    })
    .transform((entry) => (entry.optional ? entry : entry.version)),
]);
const manifestSchema = z.strictObject({
  targets: z.array(z.string()).min(1).default([".claude/skills"]),
  skills: z.record(skillName, pin),
});
const lockSchema = z.strictObject({
  version: z.literal(1),
  skills: z.record(
    skillName,
    z.strictObject({
      version,
      hash: z.string().regex(/^sha256-[0-9a-f]{64}$/),
      executablePaths: z.array(z.string()).optional(),
    }),
  ),
});
function sorted<T>(record: Record<string, T>) {
  return Object.fromEntries(
    Object.keys(record)
      .sort()
      .map((k) => [k, record[k]]),
  );
}
async function read(path: string) {
  const info = await stat(path);
  if (!info) return;
  if (!info.isFile()) throw Error("Expected a regular file at " + path);
  const text = await fs.readFile(path, "utf8");
  try {
    return JSON.parse(text);
  } catch {
    throw new ProjectError("usage", "Invalid JSON in " + path + ".");
  }
}
async function projectRoot(cwd: string, home: string) {
  let root = cwd;
  while (root === home || !(await stat(join(root, "nimbase.json")))) {
    if (dirname(root) === root) {
      try {
        root = (
          await promisify(execFile)("git", ["rev-parse", "--show-toplevel"], {
            cwd,
          })
        ).stdout.trimEnd();
        if (root === home) root = cwd;
      } catch {
        root = cwd;
      }
      break;
    }
    root = dirname(root);
  }
  if (protectedHomePath(await fs.realpath(root), await fs.realpath(home)))
    throw new ProjectError("usage", "The home folder cannot be a project.");
  return root;
}
function protectedHomePath(path: string, home: string) {
  return (
    path === home ||
    [
      resolve(home, ".nimbase"),
      ...[".agents", ".claude", ".codex", ".cursor"].map((d) =>
        resolve(home, d, "skills"),
      ),
    ].some((p) => path === p || path.startsWith(p + sep))
  );
}
const digest = (files: LocalFile[]) =>
  "sha256-" + hash(files, false, "linux").slice(3);
type Mutation = {
  path: string;
  staged?: string;
  executablePaths?: string[];
  expectedHash?: string | null;
  installed?: { hash: string; executablePaths?: string[] };
  backup?: string;
  applied?: boolean;
};
export async function processTableId() {
  try {
    if (process.platform === "linux")
      return (
        (await fs.readFile("/proc/sys/kernel/random/boot_id", "utf8")).trim() +
        ":" +
        (await fs.readlink("/proc/self/ns/pid"))
      );
    if (process.platform === "darwin")
      return (
        await promisify(execFile)("/usr/sbin/sysctl", [
          "-n",
          "kern.bootsessionuuid",
        ])
      ).stdout.trim();
  } catch {
    return undefined;
  }
}
export async function project(
  command: string,
  args: string[],
  options: {
    stack?: string;
    target?: string[];
    frozen?: boolean;
    force?: boolean;
  },
  cwd: string,
  home: string,
  api: (path: string) => Promise<unknown>,
  download: (
    n: string,
    v: string,
  ) => Promise<{ files: LocalFile[]; state: string }>,
  platform = process.platform,
) {
  const root = await projectRoot(cwd, home);
  const guard = join(root, ".nimbase-project.lock");
  const owner = {
    pid: process.pid,
    host: hostname(),
    machine: await processTableId(),
    start: Date.now(),
    id: randomUUID(),
  };
  let preserveWork = false;
  const capabilities = new Map<number, Promise<boolean>>();
  const work = join(guard, owner.id);
  const needsGuard = Symbol();
  const busy = () =>
    new ProjectError(
      "busy",
      "Project is busy. You can delete " +
        guard +
        " if no other nimbase command is running.",
    );
  const marker = "owner-" + owner.id;
  const existing = await stat(guard);
  let reclaimed: string[] = [];
  const siblings: string[] = [];
  async function sibling(parent: string) {
    const path = join(parent, ".nimbase-" + owner.id + "-" + randomUUID());
    await fs.mkdir(path, { mode: 0o700 });
    siblings.push(path);
    return path;
  }
  let record: string | undefined;
  if (existing) {
    if (!existing.isDirectory()) throw busy();
    const entries = await fs.readdir(guard).catch(() => []);
    const name = entries.find(
      (entry) => entry === "owner" || /^owner-[a-f0-9-]{36}$/.test(entry),
    );
    if (!name) throw busy();
    record = join(guard, name);
    const previous = await read(record).catch(() => undefined);
    if (previous?.rollbackFailed && /^[-0-9a-f]{36}$/.test(previous.id))
      throw new ProjectError(
        "busy",
        "Rollback failed. Copy what you need back from " +
          join(guard, previous.id) +
          ", then delete " +
          guard +
          ".",
      );
    if (
      previous?.host !== owner.host ||
      !owner.machine ||
      previous.machine !== owner.machine ||
      !Number.isSafeInteger(previous.pid) ||
      previous.pid <= 0 ||
      (name !== "owner" && name !== "owner-" + previous.id)
    )
      throw busy();
    try {
      process.kill(previous.pid, 0);
      throw busy();
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ESRCH") throw busy();
    }
    reclaimed = entries
      .filter((entry) => entry !== name)
      .concat("claimed-" + owner.id);
  }
  if (command === "outdated") return execute(false);
  if (options.frozen) {
    try {
      return await execute(false);
    } catch (e) {
      if (e !== needsGuard) throw e;
    }
  }
  if (record) {
    await fs.rename(record, join(guard, "claimed-" + owner.id)).catch(() => {
      throw busy();
    });
  } else
    await fs.mkdir(guard).catch((e) => {
      if (e.code === "EEXIST") throw busy();
      throw e;
    });
  try {
    await fs.writeFile(join(guard, marker), JSON.stringify(owner));
    await fs.mkdir(work);
    return await execute(true);
  } finally {
    if (!preserveWork && (await read(join(guard, marker)))?.id === owner.id) {
      for (const path of siblings)
        await fs.rm(path, { recursive: true, force: true });
      for (const name of [owner.id, ...reclaimed])
        await fs.rm(join(guard, name), { recursive: true, force: true });
      await fs.rm(join(guard, marker), { force: true });
      await fs.rmdir(guard).catch((e) => {
        if (!["ENOENT", "ENOTEMPTY"].includes(e.code)) throw e;
      });
    }
  }
  async function supportsMode(path: string) {
    const device = (await fs.stat(path)).dev;
    let result = capabilities.get(device);
    if (!result) {
      result = (async () => {
        const base =
          (await fs.stat(work)).dev === device ? work : dirname(path);
        const probe =
          base === work
            ? await fs.mkdtemp(join(work, "probe-"))
            : await sibling(base);
        try {
          const script = join(probe, "script"),
            plain = join(probe, "plain");
          await fs.writeFile(script, "", { mode: 0o755 });
          await fs.writeFile(plain, "", { mode: 0o644 });
          return (
            !!((await fs.stat(script)).mode & 0o100) &&
            !((await fs.stat(plain)).mode & 0o100)
          );
        } finally {
          await fs.rm(probe, { recursive: true });
        }
      })();
      capabilities.set(device, result);
    }
    return result;
  }
  async function diskHash(
    path: string,
    executablePaths?: string[],
    writable = false,
  ) {
    const files = await readFiles(
      path,
      false,
      undefined,
      undefined,
      platform,
      "project",
    );
    const uniform = files.every(
      (f) => !!f.executable === !!files[0]?.executable,
    );
    return digest(
      executablePaths &&
        (platform === "win32" ||
          (writable ? !(await supportsMode(path)) : uniform))
        ? files.map((f) => ({
            ...f,
            executable: executablePaths.includes(f.path),
          }))
        : files,
    );
  }
  async function execute(writable: boolean) {
    const manifestPath = join(root, "nimbase.json"),
      lockPath = join(root, "nimbase.lock");
    const raw = await read(manifestPath),
      rawLock = await read(lockPath);
    if (raw === undefined && command !== "add")
      throw new ProjectError("usage", "Missing nimbase.json.");
    const manifestResult = manifestSchema.safeParse(
      raw === undefined ? { skills: {} } : raw,
    );
    const lockResult = lockSchema.safeParse(
      rawLock === undefined ? { version: 1, skills: {} } : rawLock,
    );
    if (!manifestResult.success)
      throw new ProjectError(
        "usage",
        "Invalid nimbase.json: " +
          manifestResult.error.issues[0].path.join(".") +
          " " +
          manifestResult.error.issues[0].message,
      );
    if (!lockResult.success)
      throw new ProjectError("usage", "Invalid nimbase.lock.");
    const manifest = manifestResult.data,
      lock = lockResult.data;
    const data: {
      name: string;
      version?: string | null;
      previous?: string;
      action: string;
      note?: string;
      locked?: string | null;
      latest?: string | null;
      pinned?: boolean;
    }[] = [];
    const lines: string[] = [];
    const changed = (message: string) => ({
      status: 3,
      data,
      lines: [message],
    });
    if (!rawLock && options.frozen) return changed("Missing nimbase.lock.");
    const selected = new Set<string>();
    if (command === "add") {
      if (options.stack) {
        if (args.length)
          throw new ProjectError("usage", "Choose skill names or --stack.");
        if (!skillName.safeParse(options.stack).success)
          throw new ProjectError("usage", "Invalid stack name.");
        const members = (await api("stacks/" + options.stack + "/members")) as {
          names: string[];
          skipped: number;
          archived: string[];
        };
        args = members.names;
        for (const n of members.archived) {
          lines.push("Skipped archived skill " + n + ".");
          data.push({ name: n, version: null, action: "archived" });
        }
        if (members.skipped) {
          lines.push(
            "Skipped " +
              members.skipped +
              " archived or unavailable stack members.",
          );
          data.push({
            name: options.stack,
            version: null,
            action: "skipped",
            note: members.skipped + " inaccessible stack members",
          });
        }
      }
      if (!args.length && !options.stack)
        throw new ProjectError("usage", "Specify a skill to add.");
      for (const spec of args) {
        const [n, v, ...rest] = spec.split("@");
        if (!skillName.safeParse(n).success)
          throw new ProjectError("usage", "Invalid skill name: " + n);
        const requested = v?.replace(/^v/, "");
        if (
          rest.length ||
          (v !== undefined &&
            v !== "latest" &&
            !version.safeParse(requested).success)
        )
          throw new ProjectError(
            "usage",
            "Invalid skill version in " + spec + ".",
          );
        const existing = manifest.skills[n];
        if (requested !== undefined || !Object.hasOwn(manifest.skills, n))
          manifest.skills[n] =
            typeof existing === "object"
              ? { ...existing, version: requested ?? "latest" }
              : (requested ?? "latest");
        selected.add(n);
      }
      manifest.targets = [
        ...new Set([...manifest.targets, ...(options.target ?? [])]),
      ].sort();
    } else {
      if ((command === "install" || command === "outdated") && args.length)
        throw new ProjectError("usage", "Unexpected skill names.");
      if (command === "remove" && !args.length)
        throw new ProjectError("usage", "Specify a skill to remove.");
      for (const n of args) {
        if (!skillName.safeParse(n).success)
          throw new ProjectError("usage", "Invalid skill name: " + n);
        if (!Object.hasOwn(manifest.skills, n))
          throw new ProjectError("not_found", "Unknown skill: " + n);
        selected.add(n);
        if (command === "remove") delete manifest.skills[n];
      }
    }
    const names = [
      ...new Set([
        ...Object.keys(manifest.skills),
        ...Object.keys(lock.skills),
      ]),
    ].sort();
    const targets = new Set<string>();
    for (const t of manifest.targets) {
      windowsPath(t);
      if (
        win32.isAbsolute(t) ||
        t.includes("\\") ||
        t.includes(":") ||
        t
          .split("/")
          .some(
            (p) =>
              !p ||
              [
                ".",
                "..",
                ".git",
                ".nimbase-project.lock",
                "nimbase.json",
                "nimbase.lock",
              ].includes(p.toLowerCase()),
          )
      )
        throw new ProjectError("usage", "Unsafe target: " + t);
      let path = root;
      for (const part of t.split("/")) {
        path = join(path, part);
        const info = await stat(path);
        if (info && !info.isDirectory())
          throw Error("Expected a real target directory at " + path);
      }
      if (protectedHomePath(path, home))
        throw new ProjectError("usage", "Unsafe home target.");
      targets.add(path);
    }
    for (const target of targets)
      for (const n of names)
        for (const other of targets)
          if (
            other === join(target, n) ||
            other.startsWith(join(target, n) + sep)
          )
            throw new ProjectError("usage", "Overlapping skill targets.");
    const catalog =
      command === "remove"
        ? []
        : ((await api("skills?locked=1")) as (Retirement & {
            name: string;
            semver: string;
          })[]);
    function windowsPath(path: string) {
      if (
        platform === "win32" &&
        path
          .split("/")
          .some((p) =>
            /^(con|conin\$|conout\$|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)/i.test(
              p,
            ),
          )
      )
        throw new ProjectError(
          "usage",
          "Invalid Windows device name in " + path,
        );
    }
    const mutations: Mutation[] = [];
    const created = new Set<string>();
    async function move(from: string, to: string) {
      try {
        await fs.rename(from, to);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "EXDEV") throw e;
        if (dirname(to) === work) {
          await fs.cp(from, to, { recursive: true, verbatimSymlinks: true });
          await fs.rename(from, join(await sibling(dirname(from)), "old"));
        } else {
          const copy = join(await sibling(dirname(to)), "copy");
          await fs.cp(from, copy, { recursive: true, verbatimSymlinks: true });
          await fs.rename(copy, to);
        }
      }
    }
    let status = 0;
    async function stageJson(path: string, data: unknown) {
      const text = JSON.stringify(data, null, 2) + "\n";
      if ((await fs.readFile(path, "utf8").catch(() => null)) === text) return;
      const staged = join(work, randomUUID());
      mutations.push({ path, staged });
      await fs.writeFile(staged, text, { flag: "wx" });
    }
    try {
      async function processSkill(n: string) {
        const entry = Object.hasOwn(manifest.skills, n)
            ? manifest.skills[n]
            : undefined,
          requested = typeof entry === "object" ? entry.version : entry,
          optional = typeof entry === "object" && entry.optional,
          old = Object.hasOwn(lock.skills, n) ? lock.skills[n] : undefined,
          latest = catalog.find((s) => s.name === n);
        windowsPath(n);
        if (latest && !version.safeParse(latest.semver).success)
          throw Error("Invalid server version for " + n + ".");
        const refreshing =
          (command === "add" && selected.has(n)) ||
          (command === "update" &&
            requested === "latest" &&
            (!args.length || selected.has(n)));
        if (command === "remove" && !selected.has(n)) return;
        function skipOptional() {
          const note = "Skipped optional skill " + n + ".";
          lines.push(note);
          data.push(
            command === "outdated"
              ? {
                  name: n,
                  locked: old?.version ?? null,
                  latest: latest?.semver ?? null,
                  pinned: requested !== "latest",
                  action: "skipped",
                  note,
                }
              : { name: n, version: null, action: "skipped", note },
          );
        }
        if (
          optional &&
          ((options.frozen ? !old : !latest) || latest?.state === "archived")
        )
          return skipOptional();
        if (
          options.frozen &&
          (!requested ||
            !old ||
            (requested !== "latest" && requested !== old.version))
        )
          return changed("Lock does not cover " + n + ".");
        if (command === "outdated") {
          const action = !latest
            ? "unavailable"
            : latest.state === "archived"
              ? "archived"
              : !old
                ? "unlocked"
                : latest.semver.localeCompare(old.version, undefined, {
                      numeric: true,
                    }) > 0
                  ? "outdated"
                  : "";
          if (action) {
            data.push({
              name: n,
              locked: old?.version ?? null,
              latest: latest?.semver ?? null,
              pinned: requested !== "latest",
              action,
            });
            lines.push(
              [n, action, old?.version, latest?.semver]
                .filter(Boolean)
                .join(" "),
            );
            if (!old || (requested === "latest" && action === "outdated"))
              status = 3;
          }
          return;
        }
        if (
          requested &&
          (!latest || latest.state === "archived") &&
          (refreshing || !old)
        )
          throw new ProjectError(
            latest ? "archived" : "not_found",
            n + (latest ? " is archived." : " is unavailable."),
          );
        const v =
          requested === "latest"
            ? refreshing || !old
              ? latest?.semver
              : old.version
            : requested;
        if (requested && !v) throw Error("Missing version for " + n);
        let files: LocalFile[] | undefined;
        async function fetchFiles() {
          try {
            const result = await download(n, v!);
            if (optional && result.state === "archived") return false;
            files = result.files;
            for (const f of files) windowsPath(f.path);
            if (result.state === "archived") {
              if (refreshing || v !== old?.version)
                throw new ProjectError("archived", "Archived.");
              if (!lines.includes(n + "  Archived."))
                lines.push(n + "  Archived.");
            }
            const executablePaths = files
              .filter((f) => f.executable)
              .map((f) => f.path)
              .sort();
            const entry = {
              version: v!,
              hash: digest(files),
              executablePaths,
            };
            if (old && old.version === v && old.hash !== entry.hash)
              throw new ProjectError(
                "integrity",
                "Downloaded content hash mismatch.",
              );
            lock.skills[n] = entry;
            return true;
          } catch (e) {
            if (
              optional &&
              e instanceof Error &&
              (e.cause === 404 || e.cause === 403)
            )
              return false;
            throw Error(
              n + "@" + v + ": " + (e instanceof Error ? e.message : String(e)),
              { cause: e },
            );
          }
        }
        if (
          v &&
          (old?.version !== v || (optional && options.frozen)) &&
          !(await fetchFiles())
        )
          return skipOptional();
        if (latest && v) {
          const note = retirementNote(latest);
          if (note) {
            lines.push(n + "  " + note);
          }
        }
        let installed = false;
        let restoredFlags = false;
        for (const target of targets) {
          const path = join(target, n);
          const info = await stat(path);
          let restoringFlags = false;
          if (info && !info.isDirectory())
            throw Error("Expected a real skill folder at " + path);
          if (info && !old) throw Error("Unowned skill folder: " + path);
          let actual = info
            ? await diskHash(path, old?.executablePaths, writable)
            : null;
          if (
            info &&
            old &&
            actual !== old.hash &&
            !old.executablePaths &&
            !options.force
          ) {
            const source = files ?? (await download(n, old.version)).files;
            if (digest(source) !== old.hash)
              throw new ProjectError(
                "integrity",
                "Downloaded content hash mismatch.",
              );
            old.executablePaths = source
              .filter((f) => f.executable)
              .map((f) => f.path)
              .sort();
            actual = await diskHash(path, old.executablePaths, writable);
          }
          if (info) {
            if (v && old?.version === v && actual === old.hash) continue;
            if (actual !== old?.hash) {
              const flagsOnly =
                !options.frozen &&
                old &&
                (await diskHash(path, old.executablePaths)) === old.hash;
              if (flagsOnly && old.version === v) {
                restoringFlags = true;
                restoredFlags = true;
              }
              if (!flagsOnly && (!options.force || options.frozen)) {
                const message = "Edited copy: " + path;
                if (options.frozen) return changed(message);
                throw new ProjectError("edited", message);
              }
            }
          }
          if (!v) {
            if (info)
              mutations.push({
                path,
                executablePaths: old?.executablePaths,
                expectedHash: actual,
              });
            continue;
          }
          if (!writable) throw needsGuard;

          if (!files && !(await fetchFiles())) return skipOptional();
          let parent = root;
          for (const part of target.slice(root.length + 1).split(sep)) {
            parent = join(parent, part);
            await fs
              .mkdir(parent, { mode: 0o700 })
              .then(() => created.add(parent))
              .catch(async (e) => {
                if (e.code !== "EEXIST" || !(await stat(parent))?.isDirectory())
                  throw e;
              });
          }
          const staged = await fs.mkdtemp(join(work, ".nimbase-"));
          mutations.push({
            path,
            staged,
            installed: lock.skills[n],
            executablePaths: old?.executablePaths,
            expectedHash: actual,
          });
          await writeFolder(staged, files!);
          installed = true;
          if (
            (await diskHash(staged, lock.skills[n].executablePaths, true)) !==
            lock.skills[n].hash
          )
            throw new ProjectError(
              "integrity",
              "Installed hash mismatch for " + n,
            );
          lines.push(
            (restoringFlags ? "Restored executable flags: " : "") +
              n +
              "@" +
              v +
              " -> " +
              path,
          );
        }
        const pinned = requested && requested !== "latest" && selected.has(n);
        if (pinned) lines.push(n + " is pinned at " + requested + ".");
        if (!latest && requested && !options.frozen && command !== "remove")
          lines.push(n + " is unavailable; using the installed copy.");
        data.push({
          name: n,
          version: v ?? old?.version ?? null,
          ...(latest && retirementNote(latest)
            ? { note: retirementNote(latest) }
            : {}),
          ...(old && old.version !== v ? { previous: old.version } : {}),
          action: !v
            ? "removed"
            : restoredFlags
              ? "restored flags"
              : installed
                ? "installed"
                : pinned
                  ? "pinned"
                  : !latest
                    ? "unavailable"
                    : latest.state === "archived"
                      ? "archived"
                      : "unchanged",
        });
        if (!v) {
          delete lock.skills[n];
          lines.push("Removed " + n);
        }
      }
      for (let start = 0; start < names.length; start += 4) {
        const results = await Promise.allSettled(
          names.slice(start, start + 4).map(processSkill),
        );
        for (const result of results) {
          if (result.status === "rejected") throw result.reason;
          if (result.value) return result.value;
        }
      }
      data.sort((a, b) => a.name.localeCompare(b.name));
      lines.sort();
      if (command !== "outdated" && !options.frozen) {
        if (command === "add" || command === "remove")
          await stageJson(manifestPath, {
            targets: manifest.targets,
            skills: sorted(manifest.skills),
          });
        await stageJson(lockPath, { version: 1, skills: sorted(lock.skills) });
      }
      if (
        mutations.length &&
        (await read(join(guard, marker)))?.id !== owner.id
      )
        throw busy();
      for (const m of mutations) {
        if (m.expectedHash !== undefined) {
          const target = dirname(m.path);
          if (
            (await fs.realpath(target)) !==
            join(await fs.realpath(root), target.slice(root.length + 1))
          )
            throw Error("Target directory changed: " + target);
        }
        const info = await stat(m.path);
        if (
          m.expectedHash !== undefined &&
          ((info && !info.isDirectory()) ||
            (info ? await diskHash(m.path, m.executablePaths, true) : null) !==
              m.expectedHash)
        )
          throw Error("Skill folder changed during installation: " + m.path);
        if (info) {
          const backup = join(work, randomUUID());
          if (m.expectedHash === undefined) await fs.copyFile(m.path, backup);
          else await move(m.path, backup);
          m.backup = backup;
        }
        if (m.staged) await move(m.staged, m.path);
        m.applied = true;
        if (
          m.installed &&
          (await diskHash(m.path, m.installed.executablePaths, true)) !==
            m.installed.hash
        )
          throw new ProjectError(
            "integrity",
            "Installed hash mismatch at " + m.path,
          );
      }
    } catch (e) {
      if (writable && (await read(join(guard, marker)))?.id !== owner.id)
        throw busy();
      preserveWork = true;
      try {
        for (const m of [...mutations].reverse()) {
          if (m.applied && m.staged)
            await fs.rm(m.path, { recursive: true, force: true });
          if (m.backup && (m.expectedHash !== undefined || m.applied))
            await move(m.backup, m.path);
        }
        for (const dir of [...created].sort((a, b) => b.length - a.length))
          await fs.rmdir(dir);
      } catch (rollback) {
        await fs.writeFile(
          join(guard, marker),
          JSON.stringify({ ...owner, rollbackFailed: true }),
        );
        const message = (error: unknown) =>
          error instanceof Error ? error.message : String(error);
        throw new ProjectError(
          "busy",
          message(e).replace(/\.$/, "") +
            ". Rollback failed: " +
            message(rollback).replace(/\.$/, "") +
            ". Backups: " +
            work,
        );
      }
      preserveWork = false;
      throw e;
    }

    return { status, lines, data };
  }
}
