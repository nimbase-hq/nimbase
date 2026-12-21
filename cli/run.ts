import { targets } from "./targets.js";
import {
  commands,
  rootOptions,
  compatibilityFlags,
  usage,
  machineHelp,
  parserOptions,
  type codes,
} from "./commands.js";
import { project, ProjectError } from "./project.js";
import { retirementNote, type Retirement } from "../shared/skills.js";
import { planItem } from "../shared/sync/plan.js";
import type { Copy } from "../shared/sync/merge.js";
import { fileLimits, limitsSchema } from "../shared/file-limits.js";
import { prepareFiles } from "../shared/file-transfer.js";
import { importDocument } from "../shared/skill-document.js";
import { autoSync } from "./auto-sync.js";
import { connector, type ConnectorCommand } from "./connector.js";
import manifest from "../package.json" with { type: "json" };
import * as fs from "node:fs/promises";
import { basename, dirname, join, resolve, sep } from "node:path";
import { homedir } from "node:os";
import { execFile } from "node:child_process";
import { promisify, parseArgs } from "node:util";
import { createInterface } from "node:readline/promises";
import { randomUUID, createHash } from "node:crypto";
import { exchange, login, type Auth } from "./auth.js";
import {
  directory,
  stat,
  readFiles as readLocalFiles,
  current,
  hash,
  writeFolder,
  save,
  name,
  type File,
  type LocalFile,
  textFiles,
} from "./files.js";
const defaults = {
  platform: process.platform,
  fetch: globalThis.fetch,
  home: homedir(),
  cwd: () => process.cwd(),
  env: process.env,
  terminal: !!process.stdin.isTTY,
  write: console.log,
  error: console.error,
  open: async (url: string) => {
    await promisify(execFile)(
      process.platform === "darwin"
        ? "open"
        : process.platform === "win32"
          ? "rundll32"
          : "xdg-open",
      process.platform === "win32"
        ? ["url.dll,FileProtocolHandler", url]
        : [url],
    );
  },
  enter: async () => {
    const rl = createInterface({
      input: process.stdin,
      output: process.stdout,
    });
    try {
      await rl.question("");
    } finally {
      rl.close();
    }
  },
};
type RecordEntry = {
  name: string;
  version: number;
  semver?: string;
  hash: string;
  path?: string;
  alias?: boolean;
  teamHash?: string;
  modeAware?: boolean;
  executablePaths?: string[];
};
export async function run(
  args: string[],
  effects: Partial<typeof defaults> = {},
) {
  const io = { ...defaults, ...effects };
  let reportedEnvironment = false;
  const readFiles = (path: string, limited = false, limits = fileLimits) =>
    readLocalFiles(path, limited, limits, () => {
      if (!reportedEnvironment) io.write("Skipped environment files.");
      reportedEnvironment = true;
    });
  class Unavailable extends Error {}
  class AuthenticationRequired extends Unavailable {}
  class UnsupportedBlobRoute extends Error {}
  const entry = commands.find((c) => c.name === args[0]);
  const isProject = entry?.project;
  const map = args[0] === "--map";
  const remoteCommand =
    !!args[0] &&
    !args[0].startsWith("-") &&
    (!entry || entry.name === "commands");
  const outputFlag = (arg: string, i: number) =>
    arg === "--json" &&
    (entry?.name === "commands" ||
      !remoteCommand ||
      args[i + 1] === undefined ||
      args[i + 1].startsWith("--"));
  const json =
    args.some(outputFlag) &&
    !args.includes("--help") &&
    (remoteCommand || !args.includes("--version"));
  const stdout = io.write;
  const success = (data: unknown) => {
    if (json) stdout(JSON.stringify({ ok: true, data }));
    return 0;
  };
  if (json) {
    io.write = io.error;
    io.terminal = false;
  }
  function showMap(tools?: ConnectorCommand[], unavailable = false) {
    const note = tools
      ? undefined
      : unavailable
        ? "Connector commands could not be listed."
        : "Sign in with nimbase login to list connector commands.";
    const tree = [...commands, ...rootOptions, ...(tools ?? [])];
    if (args[1] === "json")
      stdout(JSON.stringify({ commands: tree, compatibilityFlags, note }));
    else {
      const sections = tree.map((c) => {
        const title = ("syntax" in c ? c.syntax : c.name) + "  " + c.summary;
        const details = Object.entries(c.flags).map(([flag, spec]) => {
          const values =
            "enum" in spec && Array.isArray(spec.enum)
              ? ", values " + spec.enum.join("|")
              : "";
          const fallback =
            "default" in spec && spec.default != null
              ? ", default " + spec.default
              : "";
          return "    --" + flag + " (" + spec.type + values + fallback + ")";
        });
        return [title, ...details, "    Exit " + c.exits.join(", ")].join("\n");
      });
      stdout(
        [
          "Usage: nimbase <command> [options]",
          "Global compatibility flags: " +
            Object.entries(compatibilityFlags)
              .map(
                ([name, spec]) =>
                  "--" +
                  name +
                  ("short" in spec ? " (-" + spec.short + ")" : ""),
              )
              .join(", "),
          ...sections,
          ...(note ? [note] : []),
        ].join("\n"),
      );
    }
    return 0;
  }
  const projectToken = isProject
    ? io.env.NIMBASE_TOKEN || undefined
    : undefined;

  function projectCode(e: unknown): (typeof codes)[number] {
    if (!(e instanceof Error)) return "error";
    if (
      /^(ERR_PARSE_ARGS|ERR_INVALID_URL$)/.test(
        (e as NodeJS.ErrnoException).code ?? "",
      )
    )
      return "usage";
    if (e instanceof ProjectError) return e.code;
    if (e.cause instanceof Error) return projectCode(e.cause);
    if (e.cause === 409 && e.message.includes("archived")) return "archived";
    if (e.cause === 409) return "changed";
    if (e.cause === 404) return "not_found";
    if (
      e.cause === 401 ||
      e.cause === 403 ||
      e instanceof AuthenticationRequired
    )
      return "auth";
    if (e instanceof Unavailable || e instanceof TypeError) return "network";
    return "error";
  }
  let quiet = false;
  try {
    if (map && args.length === 2 && args[1] === "--help") {
      stdout(usage + machineHelp);
      return 0;
    }
    if (map && (args.length > 2 || (args[1] && args[1] !== "json")))
      throw new ProjectError("usage", usage);
    const {
      values,
      positionals: [command, arg, ...extra],
    } = parseArgs({
      args: map ? ["commands"] : remoteCommand ? [args[0]] : args,
      allowPositionals: true,
      options: parserOptions(entry),
    });
    if (values.version || values.help || !command) {
      io.write(values.version ? manifest.version : usage);
      return 0;
    }
    if (
      (!remoteCommand &&
        !commands.some((c) => c.name === command && c.name !== "commands") &&
        !map) ||
      (!isProject && (extra.length || (command === "publish" ? !arg : arg)))
    )
      throw new ProjectError("usage", usage);
    if (
      entry?.name === "commands" &&
      json &&
      args.slice(1).some((a) => a !== "--json")
    )
      throw new ProjectError("usage", "Usage: nimbase commands [--json]");
    if (
      values.bump !== undefined &&
      !["patch", "minor", "major"].includes(values.bump)
    )
      throw new ProjectError(
        "usage",
        "Invalid --bump. Expected patch, minor or major.",
      );
    const config = io.env.NIMBASE_HOME || join(io.home, ".nimbase"),
      authPath = join(config, "auth.json"),
      index = join(config, "skills.json");
    async function agentFolder(display: string) {
      const info = await stat(join(io.home, display.slice(2)));
      return {
        exists: !!info,
        problem:
          info && !info.isDirectory()
            ? display +
              (info.isSymbolicLink() ? " is a link" : " is not a directory")
            : undefined,
      };
    }
    if (command === "agents") {
      const detected = [];
      for (const target of targets) {
        if (!target.config) continue;
        const relocated = target.variable && io.env[target.variable];
        let note = target.note;
        if (relocated && relocated !== join(io.home, target.config.slice(2))) {
          note =
            target.variable +
            " is set; " +
            target.name +
            " may read another folder.";
          if (!(await fs.stat(relocated).catch(() => null))?.isDirectory())
            note += " The configured directory is unavailable.";
        }
        try {
          const config = await agentFolder(target.config);
          if (!config.exists && !relocated) continue;
          let access = "reads ~/.agents/skills";
          if (target.sharedHome !== true) {
            const display = target.home[0];
            const folder = config.problem ? config : await agentFolder(display);
            access = folder.problem
              ? "not linked: " + folder.problem
              : !config.exists || (relocated && !folder.exists)
                ? "not linked into " + display
                : "linked into " +
                  display +
                  (target.symlinks === "assumed"
                    ? " (" +
                      target.name +
                      " does not say whether it follows links)"
                    : "");
          }
          detected.push({ id: target.id, name: target.name, access, note });
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ENOTDIR") continue;
          detected.push({
            id: target.id,
            name: target.name,
            access: "unavailable",
            note: String(error),
          });
        }
      }
      for (const agent of detected)
        io.write(
          agent.name +
            ": " +
            agent.access +
            (agent.note ? ". " + agent.note : ""),
        );
      if (!detected.length) io.write("No coding agents detected.");
      io.write(
        "Also work through ~/.agents/skills, not detected: " +
          targets
            .filter((t) => !t.config)
            .map((t) => t.name)
            .join(", ") +
          ".",
      );
      return success(detected);
    }
    if (command === "logout") {
      await fs.rm(authPath, { force: true });
      io.write("Signed out.");
      return success({ signedIn: false });
    }
    if (command === "auto-sync") {
      const { lines, active } = await autoSync(
        io.home,
        values.off ? "off" : "on",
      );
      for (const line of lines) io.write(line);
      if (!lines.length) io.write("No coding agents installed.");
      if (active.length && !(await stat(authPath)))
        io.write("Sync will start working after nimbase login.");
      return success({ active });
    }
    if (command === "status") {
      const { active } = await autoSync(io.home, "status");
      io.write(
        "Automatic sync: " +
          (active.length ? "on for " + active.join(", ") : "off") +
          ".",
      );
    }
    quiet = command === "sync" && !!values.quiet;
    if (quiet) {
      values.yes = true;
      io.write = () => {};
    }
    let auth: Auth;
    if (projectToken !== undefined) {
      auth = {
        address: new URL(
          values.url ?? io.env.NIMBASE_URL ?? "https://skills.nimbase.ai",
        ).origin,
        accessToken: projectToken,
        refreshToken: "",
        clientId: "",
        tokenEndpoint: "",
        expiry: Infinity,
      };
    } else if (command !== "login") {
      if (map && !(await stat(authPath))) return showMap();
      if (!(await stat(authPath)))
        throw new AuthenticationRequired("Sign in first with nimbase login.");
      auth = JSON.parse(await fs.readFile(authPath, "utf8"));
    }
    let limits = fileLimits;
    async function request(path: string, init?: RequestInit, refresh = false) {
      const send = () =>
        io
          .fetch(auth.address + path, {
            ...init,
            ...(path.includes("/attachments/")
              ? { redirect: "manual" as const }
              : {}),
            headers: {
              authorization: "Bearer " + auth.accessToken,
              "content-type": "application/json",
              ...init?.headers,
            },
          })
          .catch((e) => {
            throw new Unavailable(e instanceof Error ? e.message : String(e));
          });
      let res = refresh || auth.expiry <= Date.now() ? null : await send();
      if (!res || res.status === 401) {
        if (projectToken !== undefined)
          throw new AuthenticationRequired("NIMBASE_TOKEN was rejected.");
        try {
          auth = await exchange(io.fetch, auth, {
            grant_type: "refresh_token",
            refresh_token: auth.refreshToken,
          });
        } catch {
          throw new AuthenticationRequired("Sign in again with nimbase login.");
        }
        await save(authPath, auth);
        res = await send();
        if (res.status === 401)
          throw new AuthenticationRequired("Sign in again with nimbase login.");
      }
      if (path.includes("/attachments/") && res.status === 302) {
        const location = res.headers.get("location");
        if (!location) throw new Error("Missing attachment download URL.");
        res = await io.fetch(location, {
          credentials: "omit",
          redirect: "error",
        });
      }
      const receivedLimits = res.headers.get("X-Skill-Limits");
      if (receivedLimits && path.split("?")[0] === "/api/skills")
        limits = limitsSchema.parse(JSON.parse(receivedLimits));
      if (res.status === 404 && path === "/api/blobs/prepare")
        throw new UnsupportedBlobRoute();
      if (res.status === 204) return;
      if (
        command === "import" &&
        res.status === 409 &&
        init?.method === "PUT" &&
        path.endsWith("/files")
      )
        throw new Error("Name taken.", { cause: 409 });
      if (res.ok && path.includes("/attachments/"))
        return Buffer.from(await res.arrayBuffer());
      const data = await res.json().catch((e) => {
        if (e instanceof TypeError) throw new Unavailable(e.message);
        throw e;
      });
      if (!res.ok) {
        if (res.status === 409 && data.message === "The team's copy changed.")
          throw new ProjectError(
            "changed",
            "The team's copy changed since the last sync. --force publishes this copy on top while the other version stays in history.",
          );
        throw new Error(data.message, { cause: res.status });
      }
      return data;
    }
    if (remoteCommand || map)
      return await connector(
        command,
        args.filter((a, i) => !outputFlag(a, i)).slice(1),
        request,
        io.write,
        json ? success : undefined,
        map ? showMap : undefined,
      );
    const api = (path: string, init?: RequestInit) =>
      request("/api/" + path, init);
    if (isProject) {
      let projectTargets = values.target;
      if (values.agent !== undefined) {
        if (projectTargets)
          throw new ProjectError("usage", "Choose either --target or --agent.");
        projectTargets = values.agent.map((id) => {
          const target = targets.find((t) => t.id === id);
          if (!target) throw new ProjectError("usage", "Unknown agent: " + id);
          return target.sharedProject ? ".agents/skills" : target.project[0];
        });
      }
      const result = await project(
        command,
        arg ? [arg, ...extra] : [],
        {
          stack: typeof values.stack === "string" ? values.stack : undefined,
          target: projectTargets,
          force: values.force,
          frozen: !!values.frozen,
        },
        io.cwd(),
        io.home,
        api,
        async (n, v) => {
          const path = "skills/" + n + "/versions/" + v;
          const detail = await api(path + "?locked=1");
          return {
            files: await materialize(
              n,
              [...detail.files, ...detail.attachments],
              [],
              v,
            ),
            state: detail.state,
          };
        },
        io.platform,
      );
      if (json)
        stdout(
          JSON.stringify(
            values.frozen && result.status === 3
              ? {
                  ok: false,
                  error: {
                    code: "changed",
                    message: result.lines.join("\n"),
                  },
                }
              : { ok: true, data: result.data },
          ),
        );
      else for (const line of result.lines) io.write(line);
      return result.status;
    }
    let supportsUploads = true;
    function legacyManifest(files: LocalFile[]) {
      if (files.some((f) => "bytes" in f))
        io.write("Server does not support binary files yet. Skipped them.");
      return { files: textFiles(files) };
    }
    async function uploadManifest(files: LocalFile[]) {
      if (!supportsUploads) return legacyManifest(files);
      try {
        return await prepareFiles(
          textFiles(files),
          files.filter((f) => "bytes" in f),
          (refs) =>
            api("blobs/prepare", {
              method: "POST",
              body: JSON.stringify(refs),
            }),
          async (target, bytes) => {
            const init = {
              method: target.method,
              headers: target.headers,
              body: new Uint8Array(bytes),
            };
            if (target.url.startsWith("/api/blobs/"))
              await request(target.url, init);
            else if (!(await io.fetch(target.url, init)).ok)
              throw new Error("Attachment upload failed.");
          },
        );
      } catch (error) {
        if (!(error instanceof UnsupportedBlobRoute)) throw error;
        supportsUploads = false;
        return legacyManifest(files);
      }
    }
    const reportSync = () => api("sync", { method: "PUT" }).catch(() => {});
    if (command === "login") {
      const address = new URL(
        values.url ??
          io.env.NIMBASE_URL ??
          (json && (await stat(authPath))
            ? JSON.parse(await fs.readFile(authPath, "utf8")).address
            : undefined) ??
          "https://skills.nimbase.ai",
      ).origin;
      let s;
      try {
        auth = JSON.parse(await fs.readFile(authPath, "utf8"));
        if (auth.address === address) {
          s = await api("session");
          if (!s?.user) s = await request("/api/session", undefined, true);
        }
      } catch (e) {
        if (json && (e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
        s = undefined;
      }
      if (!s?.user) {
        if (json)
          throw new AuthenticationRequired("Sign in first with nimbase login.");
        auth = await login(address, io.fetch, io.open, io.write);
        await fs.mkdir(config, { recursive: true, mode: 0o700 });
        await fs.chmod(config, 0o700);
        await save(authPath, auth);
        s = await api("session");
      }
      io.write(
        s.workspace
          ? "Signed in as " + s.user.email + " in " + s.workspace.name + "."
          : "Create or join a workspace in the web app.",
      );
      return success({
        email: s.user.email,
        address,
        workspace: s.workspace?.name ?? null,
      });
    }
    let records: RecordEntry[] = (await stat(index))
      ? JSON.parse(await fs.readFile(index, "utf8"))
      : [];
    const agents = join(io.home, ".agents"),
      claude = join(io.home, ".claude"),
      root = join(agents, "skills"),
      links = join(claude, "skills");
    const roots = [
      root,
      links,
      ...[".codex", ".cursor"].map((dir) => join(io.home, dir, "skills")),
    ];
    for (const p of roots
      .filter(
        (dir) =>
          command === "import" ||
          dir === root ||
          dir === links ||
          records.some((r) => r.path && dirname(r.path) === dir),
      )
      .flatMap((dir) => [dirname(dir), dir])) {
      const s = await stat(p);
      if (s && !s.isDirectory())
        throw new Error("Expected a real directory at " + p);
    }
    for (const r of records) {
      name(r.name);
      if (
        r.path !== undefined &&
        (!roots.includes(dirname(r.path)) ||
          [".", "..", ""].includes(basename(r.path)) ||
          r.path !== join(dirname(r.path), basename(r.path)))
      )
        throw new Error("Invalid managed skill path.");
    }
    function other(n: string, folder: string) {
      if (![root, links].includes(dirname(folder))) return null;
      return join(dirname(folder) === root ? links : root, n);
    }
    async function ownsLink(target: string, folder: string) {
      return (
        (await stat(target))?.isSymbolicLink() &&
        (await fs.readlink(target)) === folder
      );
    }
    async function link(n: string, folder: string) {
      const target = other(n, folder);
      if (!target) return;
      if (dirname(target) === root) await directory(agents);
      else if (!(await stat(claude))) return;
      await directory(dirname(target));
      if (!(await stat(target))) await fs.symlink(folder, target, "dir");
    }
    async function record(
      n: string,
      version: number,
      files: LocalFile[],
      path: string,
      alias?: boolean,
      teamHash?: string,
      semver?: string,
    ) {
      const digest = hash(files);
      const next = [...records];
      const i = records.findIndex((r) => r.name === n);
      next.splice(i < 0 ? records.length : i, i < 0 ? 0 : 1, {
        name: n,
        version,
        semver,
        hash: digest,
        modeAware: true,
        executablePaths: files
          .filter((f) => f.executable && process.platform !== "win32")
          .map((f) => f.path),
        path,
        ...(teamHash && teamHash !== digest ? { teamHash } : {}),
        ...(alias ? { alias: true } : {}),
      });
      await save(index, next);
      records = next;
    }
    for (const r of records.filter((r) => !r.modeAware)) {
      const path = r.path ?? join(root, r.name);
      const files = await readFiles(
        r.alias ? await fs.realpath(path).catch(() => path) : path,
      ).catch(() => null);
      if (
        files &&
        ((files.every((f) => "content" in f) && hash(files, true) === r.hash) ||
          hash(files, false, process.platform, true) === r.hash)
      )
        await record(
          r.name,
          r.version,
          files,
          path,
          r.alias,
          r.teamHash,
          r.semver,
        );
    }
    const remote: (Retirement & {
      name: string;
      version: number;
      semver?: string;
    })[] = await api("skills");
    if (!quiet && (command === "status" || command === "sync"))
      for (const item of remote) {
        const note = retirementNote(item);
        if (note) io.write(item.name + "  " + note);
      }
    if (command === "import") {
      const label = (p: string) =>
        "~" + p.slice(io.home.length).split(sep).join("/");
      const groups = new Map<string, string[]>(),
        folders: string[] = [];
      for (const dir of roots) {
        if (!(await stat(dir))) continue;
        for (const item of await fs.readdir(dir, { withFileTypes: true })) {
          if (!item.isDirectory() && !item.isSymbolicLink()) continue;
          const folder = join(dir, item.name);
          const marker = await fs.stat(join(folder, "SKILL.md")).catch((e) => {
            if (["ENOENT", "ENOTDIR"].includes(e.code)) return null;
            throw e;
          });
          if (!marker?.isFile()) continue;
          if (!folders.includes(label(dir))) folders.push(label(dir));
          const copies = groups.get(item.name) ?? [];
          copies.push(folder);
          groups.set(item.name, copies);
        }
      }
      const only =
        typeof values.only === "string" ? values.only.split(",") : undefined;
      for (const n of only ?? [])
        if (!groups.has(n))
          throw new ProjectError("not_found", "Unknown skill: " + n);
      type Row = {
        n: string;
        folder: string;
        state: string;
        reason?: string;
        digest?: string;
        remoteDigest?: string;
        notes?: string[];
        version?: number;
        semver?: string;
        alias?: boolean;
      };
      const rows: Row[] = [];
      for (const [n, copies] of groups) {
        if (only && !only.includes(n)) continue;
        const r = records.find((r) => r.name === n);
        const recorded = r && (r.path ?? join(root, n));
        let folder =
          recorded && copies.includes(recorded) ? recorded : copies[0];
        const row: Row = { n, folder, state: "skipped" };
        rows.push(row);
        try {
          if (!recorded || !copies.includes(recorded)) {
            const targets = new Set<string>();
            for (const copy of copies)
              if ((await stat(copy))?.isSymbolicLink())
                targets.add(await fs.realpath(copy));
            for (const copy of copies)
              if (
                (await stat(copy))?.isDirectory() &&
                targets.has(await fs.realpath(copy))
              ) {
                folder = row.folder = copy;
                break;
              }
          }
          const seen = new Set<string>(),
            hashes = new Set<string>();
          for (const copy of [folder, ...copies]) {
            const real = await fs.realpath(copy);
            if (seen.has(real)) continue;
            seen.add(real);
            const files = await readFiles(real, true, limits);
            const digest = hash(files);
            const meta = importDocument(textFiles(files), n);
            row.n = meta.name;
            row.notes = meta.notes;
            row.remoteDigest = hash(files, false, process.platform, true);
            row.digest ??= digest;
            hashes.add(digest);
          }
          if (hashes.size > 1)
            throw new Error("copies differ: " + copies.map(label).join(", "));
          row.alias = (await stat(folder))?.isSymbolicLink();
          row.state = records.some(
            (record) =>
              record.name === row.n && (!record.path || record.path === folder),
          )
            ? "synced"
            : "new";
          if (row.state === "new" && remote.some((s) => s.name === row.n)) {
            row.state = "failed";
            const detail = await api("skills/" + row.n);
            row.version = detail.version;
            row.semver = detail.semver;
            row.state =
              hash(
                [...detail.files, ...(detail.attachments ?? [])].filter(
                  (f: File) => f.path.split("/").at(-1) !== ".DS_Store",
                ),
                false,
                process.platform,
                true,
              ) === row.remoteDigest
                ? "in Nimbase"
                : "name taken";
          }
        } catch (e) {
          row.reason = e instanceof Error ? e.message : String(e);
        }
      }
      rows.sort(
        (a, b) => a.state.localeCompare(b.state) || a.n.localeCompare(b.n),
      );
      const plan = rows.filter((r) => ["new", "in Nimbase"].includes(r.state));
      let imported = 0,
        skipped = rows.filter((r) =>
          ["skipped", "name taken"].includes(r.state),
        ).length,
        failed = rows.filter((r) => r.state === "failed").length;
      const report = (current: string | null, done = false) =>
        api("import", {
          method: "PUT",
          body: JSON.stringify({
            found: groups.size,
            total: plan.length,
            imported,
            skipped,
            current,
            folders,
            done,
          }),
        }).catch(() => {});
      await report(
        values["dry-run"] || (!io.terminal && !values.yes)
          ? null
          : (plan[0]?.n ?? null),
      );
      if (!groups.size) {
        io.write("No skills found.");
        if (!values["dry-run"]) {
          await report(null, true);
          await reportSync();
        }
        return success([]);
      }
      for (const r of rows)
        if (r.state !== "synced")
          io.write(
            r.state +
              "   " +
              r.n +
              "   " +
              [r.reason ?? label(r.folder), ...(r.notes ?? [])].join(" · "),
          );
      const counts = [
        "new",
        "in Nimbase",
        "synced",
        "name taken",
        "skipped",
        "failed",
        "not selected",
      ].flatMap((state) => {
        const count =
          state === "not selected"
            ? groups.size - rows.length
            : rows.filter((r) => r.state === state).length;
        return count
          ? [
              count +
                " " +
                (state === "in Nimbase" ? "already in Nimbase" : state),
            ]
          : [];
      });
      io.write(
        groups.size +
          (groups.size === 1 ? " skill" : " skills") +
          " found: " +
          counts.join(", ") +
          ".",
      );
      const importResult = () => {
        const data = rows.map((r) => ({ name: r.n, state: r.state }));
        if (json && failed) {
          const message = rows
            .filter((r) => r.state === "failed")
            .map((r) => r.n + ": " + r.reason)
            .join("\n");
          stdout(
            JSON.stringify({
              ok: false,
              error: { code: "error", message, data },
            }),
          );
        }
        return failed ? 1 : success(data);
      };
      if (values["dry-run"]) return importResult();
      if (!values.yes) {
        if (!io.terminal)
          throw new ProjectError("usage", "Rerun with --yes to import.");
        io.write("Press Enter to import, or Ctrl+C to cancel.");
        await io.enter();
      }
      for (const [i, r] of plan.entries()) {
        let copyPath: string | undefined;
        try {
          const files = await readFiles(
            r.alias ? await fs.realpath(r.folder) : r.folder,
            true,
            limits,
          );
          const digest = hash(files);
          if (digest !== r.digest)
            throw new ProjectError("edited", "Local folder changed.");
          importDocument(textFiles(files), r.n);
          const importedVersion =
            r.state === "new"
              ? await api("skills/" + r.n + "/files", {
                  method: "PUT",
                  body: JSON.stringify({
                    ...(await uploadManifest(files)),
                    message: "Import from this laptop",
                    createOnly: true,
                  }),
                })
              : r;
          try {
            await record(
              r.n,
              importedVersion.version,
              files,
              r.folder,
              r.alias,
              supportsUploads ? undefined : hash(textFiles(files)),
              importedVersion.semver,
            );
          } catch (e) {
            throw new Error(
              (r.state === "new" ? "Uploaded" : "Already in Nimbase") +
                " but not tracked on this laptop: " +
                (e instanceof Error ? e.message : String(e)),
              { cause: e },
            );
          }
          imported++;
          r.state = "imported";
          for (const dir of [root, links]) {
            const copy = join(dir, r.n);
            copyPath = copy;
            if (
              copy === r.folder ||
              !(await stat(copy))?.isDirectory() ||
              (await current(copy, false, true)) !== digest
            )
              continue;
            const backup = copy + "." + randomUUID();
            await fs.rename(copy, backup);
            try {
              if ((await current(backup, false, true)) !== digest) {
                await fs.rename(backup, copy);
                continue;
              }
              await fs.symlink(r.folder, copy, "dir");
            } catch (e) {
              if (!(await stat(copy))) await fs.rename(backup, copy);
              throw e;
            }
            await fs.rm(backup, { recursive: true });
          }
          copyPath = other(r.n, r.folder) ?? r.folder;
          await link(r.n, r.folder);
        } catch (e) {
          if (copyPath)
            io.write(
              "imported   " +
                r.n +
                "   copy in " +
                label(copyPath) +
                " could not be linked: " +
                (e instanceof Error ? e.message : String(e)),
            );
          else if (e instanceof Error && e.cause === 409) {
            skipped++;
            r.state = "name taken";
            io.write("name taken   " + r.n);
          } else {
            failed++;
            r.state = "failed";
            r.reason = e instanceof Error ? e.message : String(e);
            io.write(
              "failed   " +
                r.n +
                "   " +
                (e instanceof Error ? e.message : String(e)),
            );
          }
        }
        await report(plan[i + 1]?.n ?? null);
      }
      await report(null, true);
      await reportSync();
      io.write(
        imported +
          " imported, " +
          skipped +
          " skipped" +
          (failed ? ", " + failed + " failed" : "") +
          ".",
      );
      return importResult();
    }
    async function teamCopy(n: string, version: number): Promise<Copy> {
      const detail = await api("skills/" + n);
      if (detail.version !== version)
        throw new ProjectError(
          "changed",
          "The team's copy changed. Run nimbase sync again.",
        );
      return [
        ...detail.files.filter(
          (file: File) => file.path.split("/").at(-1) !== ".DS_Store",
        ),
        ...(detail.attachments ?? []),
      ];
    }
    async function materialize(
      n: string,
      copy: Copy,
      local: LocalFile[],
      version?: string,
    ) {
      const files: LocalFile[] = [];
      for (const file of copy) {
        if ("content" in file) {
          files.push(file);
          continue;
        }
        const cached = local.find((f) => "hash" in f && f.hash === file.hash);
        const bytes: Buffer =
          cached && "bytes" in cached
            ? cached.bytes
            : await api(
                "skills/" +
                  n +
                  "/attachments/" +
                  file.hash +
                  (version ? "?version=" + version + "&locked=1" : ""),
              );
        if (
          bytes.length !== file.size ||
          createHash("sha256").update(bytes).digest("hex") !== file.hash
        )
          throw new ProjectError("integrity", "Attachment hash mismatch.");
        files.push({ ...file, bytes });
      }
      return files;
    }
    const resolution =
      "nimbase publish <name> --force keeps yours. Delete the folder and run nimbase sync to take the team's.";
    async function prepare(
      n: string,
      version: number,
      r: RecordEntry,
      local: LocalFile[],
    ) {
      const team = await teamCopy(n, version);
      const base = await api("skills/" + n + "/versions/" + r.version).catch(
        (e) => {
          if (e.cause === 404) return null;
          throw e;
        },
      );
      const plan = base
        ? planItem(
            [...base.files, ...(base.attachments ?? [])],
            team,
            local,
            "write",
          )
        : {
            kind: "conflict" as const,
            files: local,
            paths: ["base version unavailable"],
          };
      return {
        team,
        plan,
        local,
        baseSemver: base?.semver as string | undefined,
        digest: hash(local),
      };
    }
    async function install(
      folder: string,
      r: RecordEntry | undefined,
      target: string | null,
      files: LocalFile[],
      expected?: string,
    ) {
      await directory(dirname(dirname(folder)));
      await directory(dirname(folder));
      const stage = await fs.mkdtemp(join(dirname(folder), ".sync-"));
      try {
        await writeFolder(stage, files);
        if (expected !== undefined) {
          if ((await current(folder, r?.alias, true)) !== expected) {
            return false;
          }
          const backup = folder + "." + randomUUID();
          await fs.rename(folder, backup);
          try {
            if ((await current(backup, r?.alias, true)) !== expected)
              throw new ProjectError("edited", "Local folder changed.");
            await fs.rename(stage, folder);
          } catch (e) {
            await fs.rename(backup, folder);
            throw e;
          }
          await fs.rm(backup, { recursive: true });
        } else {
          if (
            (target &&
              (await stat(target)) &&
              !(r && (await ownsLink(target, folder)))) ||
            (await stat(folder))
          )
            return false;
          await fs.mkdir(folder);
          try {
            await fs.rename(stage, folder);
          } catch (e) {
            await fs.rmdir(folder);
            throw e;
          }
        }
        return true;
      } finally {
        await fs.rm(stage, { recursive: true, force: true });
      }
    }
    if (command === "publish") {
      const requested = arg;
      if (
        !requested ||
        requested !== basename(requested) ||
        [".", ".."].includes(requested)
      )
        throw new ProjectError("usage", "Invalid skill name.");
      const r = records.find((s) => s.name === requested);
      let n = requested;
      let folder = r?.path ?? join(root, n);
      if (!r && !(await stat(folder))?.isDirectory()) folder = join(links, n);
      if (!(await (r?.alias ? fs.stat(folder) : stat(folder)))?.isDirectory())
        throw new ProjectError(
          "not_found",
          "No skill folder named " +
            n +
            " in ~/.agents/skills or ~/.claude/skills.",
        );
      let files = await readFiles(
        r?.alias ? await fs.realpath(folder) : folder,
        true,
        limits,
      );
      let base = r?.version;
      const latest = remote.find((skill) => skill.name === n)?.version;
      if (!values.force && r && latest !== undefined && latest !== base) {
        const prepared = await prepare(n, latest, r, files);
        if (prepared.plan.kind === "conflict")
          throw new ProjectError(
            "changed",
            n +
              " needs a decision: " +
              prepared.plan.paths.join(", ") +
              ". " +
              resolution,
          );
        files = await materialize(n, prepared.plan.files, files);
        if (
          !(await install(folder, r, other(n, folder), files, prepared.digest))
        )
          throw new ProjectError("edited", "Skipped changed folder " + n + ".");
        base = latest;
      }
      if (!files.some((f) => f.path === "SKILL.md"))
        throw new Error("SKILL.md is required.");
      const meta = importDocument(textFiles(files), basename(folder));
      if (r && meta.name !== n)
        throw new Error("SKILL.md names " + meta.name + ".");
      n = meta.name;
      if (!r && !values.force && remote.some((s) => s.name === n))
        throw new ProjectError(
          "changed",
          n +
            " already exists in the team's registry. Use --force to publish this folder as its next version.",
        );
      const team = latest === undefined ? undefined : await api("skills/" + n);
      const previous = new Set<string>(
        [...(team?.files ?? []), ...(team?.attachments ?? [])].map(
          (f) => f.path,
        ),
      );
      const published = files.map((f) => ({
        ...f,
        executable:
          f.executable === false &&
          previous.has(f.path) &&
          !r?.executablePaths?.includes(f.path)
            ? undefined
            : f.executable,
      }));
      const result = await api("skills/" + n + "/files", {
        method: "PUT",
        body: JSON.stringify({
          ...(await uploadManifest(published)),
          bump: values.bump,
          message: values.message ?? "Publish from the CLI",
          base: values.force ? undefined : base,
        }),
      });
      if (process.platform !== "win32") {
        const modes = new Map<string, boolean | undefined>(
          (result.modes ?? []).map(
            (f: { path: string; executable?: boolean }) => [
              f.path,
              f.executable,
            ],
          ),
        );
        for (const file of files) {
          const executable = modes.get(file.path);
          if (executable === undefined || executable === file.executable)
            continue;
          const handle = await fs.open(
            join(folder, file.path),
            fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW,
          );
          try {
            const { mode } = await handle.stat();
            await handle.chmod(
              executable ? mode | ((mode & 0o444) >> 2) : mode & ~0o111,
            );
            file.executable = executable;
          } finally {
            await handle.close();
          }
        }
      }
      await record(
        n,
        result.version,
        files,
        folder,
        r?.alias && (await stat(folder))?.isSymbolicLink(),
        supportsUploads ? undefined : hash(textFiles(files)),
        result.semver,
      );
      await link(n, folder);
      for (const note of meta.notes) io.write(n + " · " + note);
      const changed =
        remote.find((skill) => skill.name === n)?.version !== result.version;
      io.write(
        !changed
          ? "Nothing changed."
          : "Published " +
              n +
              " v" +
              (result.semver ?? `0.${result.version}.0`) +
              ".",
      );
      await reportSync();
      return success({
        name: n,
        changed,
        version: result.semver ?? `0.${result.version}.0`,
      });
    }
    const rows = [];
    for (const n of new Set([...remote, ...records].map((s) => name(s.name)))) {
      const team = remote.find((s) => s.name === n),
        r = records.find((s) => s.name === n),
        folder = r?.path ?? join(root, n),
        exists = await stat(folder),
        target = other(n, folder),
        changed =
          r &&
          exists &&
          (await current(folder, r?.alias)) !== (r.teamHash ?? r.hash);
      const prepared =
        changed && team && r && team.version !== r.version
          ? await prepare(
              n,
              team.version,
              r,
              await readFiles(r.alias ? await fs.realpath(folder) : folder),
            )
          : undefined;
      const state = !team
        ? "removed"
        : !r || !exists
          ? exists ||
            (target &&
              (await stat(target)) &&
              !(r && (await ownsLink(target, folder))))
            ? "blocked"
            : "new"
          : changed
            ? team.version !== r.version
              ? prepared?.plan.kind === "conflict"
                ? "needs a decision"
                : "can be merged"
              : "changed here"
            : team.version !== r.version
              ? "update"
              : "up to date";
      rows.push({ n, r, team, folder, state, prepared });
    }
    rows.sort(
      (a, b) => a.state.localeCompare(b.state) || a.n.localeCompare(b.n),
    );
    const syncData = rows.map(({ n, r, team, state }) => ({
      name: n,
      state,
      local: r && (r.semver ?? `0.${r.version}.0`),
      team: team && (team.semver ?? `0.${team.version}.0`),
      note: team ? retirementNote(team) || undefined : undefined,
    }));
    const outcomes = new Map<string, { action: string; note?: string }>();
    const agentNotes: { note: string }[] = [];
    async function reconcileAgents() {
      const managed = new Map(
        records.map((r) => [r.name, r.path ?? join(root, r.name)]),
      );
      for (const target of targets) {
        if (
          !target.config ||
          target.sharedHome === true ||
          target.id === "claude-code"
        )
          continue;
        const display = target.home[0],
          dir = join(io.home, display.slice(2));
        let linked = 0,
          removed = 0,
          occupied = 0,
          failure: string | undefined;
        const report = (note: string) => {
          io.write(note);
          agentNotes.push({ note });
        };
        try {
          const parent = await agentFolder(target.config);
          if (!parent.exists) continue;
          const problem =
            parent.problem ?? (await agentFolder(display)).problem;
          if (problem) {
            report("Skipped " + target.name + ": " + problem + ".");
            continue;
          }
          if (!managed.size && !(await stat(dir))) continue;
          await directory(dir);
          const keptPath = join(config, "kept-links-" + target.id + ".json");
          const previous: Record<string, string> = (await stat(keptPath))
            ? JSON.parse(await fs.readFile(keptPath, "utf8"))
            : {};
          const kept: Record<string, string> = Object.create(null);
          for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
            if (!entry.isSymbolicLink()) continue;
            try {
              const path = join(dir, entry.name),
                dest = resolve(dir, await fs.readlink(path));
              if (dirname(dest) !== root) continue;
              const n = basename(dest);
              const exists = await fs.stat(dest).catch((error) => {
                if (error.code === "ENOENT") return null;
                throw error;
              });
              if (exists && managed.has(n)) continue;
              if (
                exists &&
                (outcomes.get(n)?.note === "Kept local folder." ||
                  Object.hasOwn(previous, entry.name))
              ) {
                const info = await fs.lstat(path, { bigint: true });
                const identity = [info.dev, info.ino, info.ctimeNs].join("/");
                if (
                  outcomes.get(n)?.note === "Kept local folder." ||
                  previous[entry.name] === identity
                ) {
                  kept[entry.name] = identity;
                  continue;
                }
              }
              await fs.unlink(path);
              removed++;
            } catch (error) {
              failure ??= String(error);
            }
          }
          if (JSON.stringify(kept) !== JSON.stringify(previous)) {
            if (Object.keys(kept).length) await save(keptPath, kept);
            else await fs.rm(keptPath, { force: true });
          }
          for (const [n, folder] of managed) {
            try {
              if (!(await stat(folder))) continue;
              const path = join(dir, n),
                info = await stat(path);
              if (!info) {
                await fs.symlink(folder, path, "dir");
                linked++;
              } else if (
                !info.isSymbolicLink() ||
                resolve(dir, await fs.readlink(path)) !== folder
              )
                occupied++;
            } catch (error) {
              failure ??= String(error);
            }
          }
        } catch (error) {
          failure ??= String(error);
        }
        const changes = [];
        if (linked)
          changes.push(
            "Linked " +
              linked +
              (linked === 1 ? " skill" : " skills") +
              " into " +
              display +
              ".",
          );
        if (removed)
          changes.push(
            "Removed " +
              removed +
              (removed === 1 ? " link" : " links") +
              " from " +
              display +
              ".",
          );
        if (occupied)
          changes.push(
            "Skipped " +
              occupied +
              " occupied " +
              (occupied === 1 ? "path" : "paths") +
              " in " +
              display +
              ".",
          );
        if (failure)
          changes.push("Could not link into " + display + ": " + failure);
        if (changes.length) report(changes.join(" "));
      }
    }
    const syncResult = () =>
      success(
        command === "status"
          ? syncData
          : [
              ...syncData.map((row) => ({
                ...row,
                ...(outcomes.get(row.name) ??
                  (row.state === "up to date"
                    ? { action: "unchanged" }
                    : { action: "skipped", note: row.state })),
              })),
              ...agentNotes,
            ],
      );
    for (const { n, r, team, state, prepared } of rows.filter(
      (x) => x.state !== "up to date",
    )) {
      let versions = "";
      if (!quiet && team?.semver && r && r.version !== team.version) {
        const base = r.semver ?? prepared?.baseSemver;
        versions = (base ? "  v" + base + " → " : "  ") + "v" + team.semver;
      } else if (!quiet && team && r && r.version !== team.version)
        versions = `  v0.${r.version}.0 → v0.${team.version}.0`;
      io.write(
        state +
          "   " +
          n +
          versions +
          (prepared?.plan.kind === "conflict"
            ? "  " + prepared.plan.paths.join(", ")
            : ""),
      );
    }
    if (
      command === "sync" &&
      rows.some((row) => row.state === "needs a decision")
    )
      io.write(resolution);
    if (command === "status") {
      io.write(
        rows.filter((x) => x.state === "up to date").length + " up to date.",
      );
      for (const state of new Set(rows.map((x) => x.state))) {
        const hint = {
          "changed here": "nimbase publish <name>",
          "needs a decision": resolution,
          "can be merged": "nimbase sync",
          blocked:
            "a folder with this name already exists. Remove it, then run nimbase sync.",
          new: "nimbase sync",
          removed: "nimbase sync",
          update: "nimbase sync",
        }[state];
        if (hint) io.write(state + ": " + hint);
      }
      return syncResult();
    }
    const plan = rows.filter((x) =>
      ["new", "removed", "update", "can be merged"].includes(x.state),
    );
    if (plan.length && !values.yes) {
      if (!io.terminal)
        throw new ProjectError("usage", "Rerun with --yes to sync.");
      io.write("Press Enter to sync, or Ctrl+C to cancel.");
      await io.enter();
    }
    if (!plan.length) {
      io.write(
        rows.every((x) => x.state === "up to date")
          ? "Everything is up to date."
          : "Nothing to sync.",
      );
      await reconcileAgents();
      await reportSync();
      return syncResult();
    }
    let count = 0;
    for (const { n, r, team, folder, state, prepared } of plan) {
      const target = other(n, folder);
      if (state === "removed") {
        if (
          (await current(folder, r?.alias, true)) === (r!.teamHash ?? r!.hash)
        ) {
          await fs.rm(folder, { recursive: true });
          outcomes.set(n, { action: "removed" });
        } else if (await stat(folder)) {
          outcomes.set(n, { action: "skipped", note: "Kept local folder." });
          io.write("Kept local folder " + n + ".");
        } else outcomes.set(n, { action: "removed" });
        if (!(await stat(folder))) {
          for (const dir of [root, links]) {
            const copy = join(dir, n);
            if (await ownsLink(copy, folder)) await fs.unlink(copy);
          }
        }
        records.splice(records.indexOf(r!), 1);
        await save(index, records);
        count++;
        continue;
      }
      const detail = prepared?.team ?? (await teamCopy(n, team!.version));
      const files = await materialize(
        n,
        prepared?.plan.files ?? detail,
        prepared?.local ?? [],
      );
      if (
        !(await install(
          folder,
          r,
          target,
          files,
          prepared?.digest ??
            (state === "update" ? (r!.teamHash ?? r!.hash) : undefined),
        ))
      ) {
        outcomes.set(n, {
          action: "skipped",
          note: "Folder changed during sync.",
        });
        io.write("Skipped changed folder " + n + ".");
        continue;
      }
      await record(
        n,
        team!.version,
        files,
        folder,
        undefined,
        hash(detail),
        team!.semver,
      );
      await link(n, folder);

      outcomes.set(n, {
        action:
          state === "new"
            ? "installed"
            : state === "update"
              ? "updated"
              : "merged",
      });
      count++;
    }
    await reconcileAgents();
    if (count === plan.length) await reportSync();
    io.write(count + (count === 1 ? " skill synced." : " skills synced."));
    return syncResult();
  } catch (e) {
    if (map && !(e instanceof ProjectError && e.code === "usage"))
      return showMap(undefined, true);
    if (!json && quiet && e instanceof Unavailable) return 0;
    if (json || (map && args[1] === "json"))
      stdout(
        JSON.stringify({
          ok: false,
          error: {
            code: projectCode(e),
            message: e instanceof Error ? e.message : String(e),
          },
        }),
      );
    else io.error(e instanceof Error ? e.message : String(e));
    return quiet && e instanceof Unavailable ? 0 : 1;
  }
}
