import { released } from "./release.js";
import { posix } from "node:path";
import { serverConfig, serverDocument } from "../shared/item-document.js";
import { environmentFile, fileText } from "../shared/file-limits.js";
import {
  hostPath,
  runtimePluginPath,
  runtimeManifest,
  paths,
  safeMcpArgs,
  safeMcpUrl,
} from "../shared/repo-shape.js";
import { and, eq, inArray, sql, ne } from "drizzle-orm";
import { resolveText, blobStore, digest, storageLimits } from "./blob-store.js";
import {
  blob,
  stackPluginFile,
  stackSkill,
  skill,
  skillVersion,
  skillVersionFile,
} from "./db/schema.js";
import { discardUnused } from "./settings.js";
import type { Attachment } from "../shared/skills.js";
import { readNeeds, type Db } from "./skills.js";

export function credentialFile(path: string) {
  path = hostPath(path);
  return (
    environmentFile(path) ||
    /^(?:\.envrc|\.env-.*|\.npmrc|\.netrc|\.pypirc|id_rsa|id_ed25519)$|\.(?:pem|key|p12|pfx)$/i.test(
      path.split("/").at(-1)!,
    )
  );
}
export function marketplaceFile(path: string) {
  return /^(?:(?:\.(?:claude|codex|cursor)-plugin\/)?marketplace\.json$|\.agents\/plugins\/)/.test(
    hostPath(path),
  );
}
const pluginManifest = /^(?:\.(?:claude|codex|cursor)-plugin\/)?plugin\.json$/;
function category(path: string) {
  path = hostPath(path);
  if (/(^|\/)(plugin|marketplace)\.json$/.test(path)) return 0;
  if (path === "hooks.json" || /(^|\/)hooks\//.test(path)) return 1;
  if (/(^|\/)\.?mcp\.json$/.test(path)) return 2;
  const group = ["agents", "commands", "rules", "bin"].indexOf(
    path.split("/")[0],
  );
  return group < 0 ? 7 : group + 3;
}

function matches(path: string, set: Set<string>) {
  return path
    .split("/")
    .some((_, i, parts) => set.has(parts.slice(0, i + 1).join("/")));
}
function referenceScanner(reference: (value: string) => void) {
  function rootReferences(source: string) {
    for (const match of source.matchAll(
      /(?:"\$\{(?:CLAUDE_PLUGIN_ROOT|CURSOR_PLUGIN_ROOT|PLUGIN_ROOT|extensionPath)\}\/([^"\n]+)"|\$\{(?:CLAUDE_PLUGIN_ROOT|CURSOR_PLUGIN_ROOT|PLUGIN_ROOT|extensionPath)\}\/([^\s"'`\\;$|&()<>]+))/g,
    ))
      reference(match[1] ?? match[2]);
  }
  function references(source: string) {
    function visit(value: unknown, command = false) {
      if (typeof value === "string") {
        rootReferences(value);
        if (value.startsWith("./")) reference(value);
        if (command) {
          for (const token of value.split(/[\s"';&|()]+/)) reference(token);
          for (const match of value.matchAll(
            /(?:^|\s)(?:"(\.\/[^"]+)"|'(\.\/[^']+)'|(\.\/[^\s"';&|)]+))/g,
          ))
            reference(match[1] ?? match[2] ?? match[3]);
        }
      } else if (Array.isArray(value)) {
        for (const item of value) visit(item, command);
      } else if (value && typeof value === "object") {
        for (const [key, item] of Object.entries(value))
          visit(item, key === "command" || key === "args");
      }
    }
    try {
      visit(JSON.parse(source));
    } catch {
      rootReferences(source);
    }
  }
  return { references, rootReferences };
}
export type SelectionScan = {
  hash: string;
  runtimeManifest?: boolean;
  references: string[];
  roots: string[];
  configs: string[];
};
export async function selectPluginFiles<
  T extends { path: string; size?: number },
>(
  entries: T[],
  root: string,
  read: (entries: T[]) => Promise<Buffer[]>,
  selectedPaths = new Set<string>(),
  cache?: {
    previous?: SelectionScan[];
    scans: SelectionScan[];
    hash: (entries: T[]) => string;
  },
  agentRoots?: Set<string>,
) {
  const prefix = root ? root + "/" : "";
  const skills = entries
    .filter((e) => e.path.startsWith(prefix) && e.path.endsWith("/SKILL.md"))
    .map((e) => e.path.slice(0, -8));
  const skipped: string[] = [];
  const candidates = entries
    .filter(
      (e) =>
        e.path.startsWith(prefix) &&
        !skills.some((folder) => e.path.startsWith(folder)),
    )
    .map((entry) => ({ entry, path: entry.path.slice(prefix.length) }))
    .filter(({ path }) => {
      const parts = path.split("/");
      if (credentialFile(path)) {
        if (!skipped.includes("Credential files were left out."))
          skipped.push("Credential files were left out.");
        return false;
      }
      const dirs = parts.slice(0, -1);
      return (
        !/^[A-Za-z]:/.test(path) &&
        !parts.some(
          (p) =>
            !p ||
            p === "." ||
            p === ".." ||
            p.includes("\\") ||
            Array.from(p).some((c) => c.charCodeAt(0) < 32),
        ) &&
        dirs.every(
          (d, i) =>
            hostPath(d) !== "node_modules" &&
            (!hostPath(d).startsWith(".") ||
              (i === 0 &&
                ([".claude-plugin", ".codex-plugin", ".cursor-plugin"].includes(
                  hostPath(d),
                ) ||
                  hostPath(path).startsWith(".agents/plugins/")))),
        )
      );
    })
    .sort(
      (a, b) =>
        category(a.path) - category(b.path) || (a.path < b.path ? -1 : 1),
    );
  const components = [
    "hooks",
    "agents",
    "commands",
    "rules",
    "bin",
    "output-styles",
    "monitors",
    "workflows",
    "themes",
  ];
  const roots = new Set([...components, ...(agentRoots ?? [])]);
  const configs = new Set([
    "agents",
    "commands",
    "rules",
    "hooks.json",
    ".mcp.json",
    "mcp.json",
  ]);
  const exact = new Set([
    "hooks.json",
    ".mcp.json",
    "mcp.json",
    ".lsp.json",
    "lsp.json",
    "settings.json",
  ]);
  const manifest = (path: string) =>
    /^(?:\.(?:claude|codex|cursor)-plugin\/|\.agents\/plugins\/|(?:plugin|marketplace|gemini-extension|qwen-extension)\.json$)/.test(
      hostPath(path),
    );
  const available = new Set(candidates.map((f) => hostPath(f.path)));
  const folders = new Set<string>();
  for (const path of available) {
    const parts = path.split("/");
    while (parts.pop() && parts.length) folders.add(parts.join("/"));
  }
  const referenced = new Set<string>();
  let scannedReferences = new Set<string>();
  function reference(value: string) {
    for (const path of paths(value).map(hostPath)) recordReference(path);
  }
  function recordReference(path: string) {
    if (cache) scannedReferences.add(path);
    if (available.has(path)) referenced.add(path.split("/")[0]);
    else if (folders.has(path)) referenced.add(path);
  }
  const { references, rootReferences } = referenceScanner(reference);
  let manifestRunsCode = false;
  async function scan(
    predicate: (path: string) => boolean,
    inspect: (path: string, source: string) => void,
  ) {
    let size = 0;
    const batch = [];
    for (const file of candidates) {
      const length = file.entry.size ?? 0;
      if (
        length > storageLimits.text ||
        size + length > storageLimits.total ||
        !predicate(file.path)
      )
        continue;
      batch.push(file);
      size += length;
      if (batch.length === storageLimits.files) break;
    }
    const entries = batch.map((f) => f.entry);
    const hash = cache && "3:" + cache.hash(entries);
    const previous = cache?.previous?.[cache.scans.length];
    if (cache && previous && previous.hash === hash) {
      manifestRunsCode ||= !!previous.runtimeManifest;
      for (const path of previous.references) recordReference(path);
      for (const path of previous.roots) roots.add(path);
      for (const path of previous.configs) configs.add(path);
      cache.scans.push(previous);
      return;
    }
    const oldRoots = cache && new Set(roots);
    const oldConfigs = cache && new Set(configs);
    scannedReferences = new Set();
    const data = entries.length ? await read(entries) : [];
    batch.forEach((f, i) => {
      const source = fileText(data[i]);
      if (source) inspect(f.path, source);
    });
    if (cache && hash)
      cache.scans.push({
        hash,
        ...(predicate === manifest &&
          manifestRunsCode && { runtimeManifest: true }),
        references: [...scannedReferences],
        roots: [...roots].filter((p) => !oldRoots!.has(p)),
        configs: [...configs].filter((p) => !oldConfigs!.has(p)),
      });
  }
  await scan(manifest, (path, source) => {
    references(source);
    try {
      const value = JSON.parse(source);
      manifestRunsCode ||= runtimeManifest(value);
      for (const key of [
        ...components,
        "outputStyles",
        "mcpServers",
        "lspServers",
      ]) {
        for (const ref of paths(value?.[key])) {
          roots.add(hostPath(ref));
          if (
            ["agents", "commands", "rules", "hooks", "mcpServers"].includes(key)
          )
            configs.add(hostPath(ref));
        }
      }
      if (hostPath(path) === "plugin.json")
        for (const key of Object.keys(value?.extensions ?? {})) {
          if (/^(?:[a-z][a-z0-9-]*\.)+[a-z][a-z0-9-]*$/i.test(key))
            roots.add(hostPath(key));
        }
    } catch {
      return;
    }
  });
  await scan(
    (path) =>
      matches(hostPath(path), configs) ||
      (hostPath(path).startsWith("hooks/") &&
        hostPath(path).endsWith(".json")) ||
      (matches(hostPath(path), roots) &&
        /(?:^|\/)(?:hooks|\.?mcp)\.json$/.test(hostPath(path))),
    (_, source) => references(source),
  );
  const first = new Set(referenced);
  await scan(
    (path) =>
      matches(hostPath(path), first) && !/\.(?:json|md|ya?ml|txt)$/i.test(path),
    (path, source) => {
      rootReferences(source);
      for (const match of source.matchAll(
        /"([^"\n]*)"|'([^'\n]*)'|`([^`\n]*)`/g,
      )) {
        const literal = match[1] ?? match[2] ?? match[3];
        if (
          !literal ||
          posix.isAbsolute(literal) ||
          /[a-z][a-z0-9+.-]*:/i.test(literal)
        )
          continue;
        for (const base of [posix.dirname(path), "."])
          reference(posix.join(base, literal));
      }
    },
  );
  const runsCode =
    manifestRunsCode || candidates.some((f) => runtimePluginPath(f.path));
  const included = (path: string) =>
    (runsCode &&
      !path.includes("/") &&
      !path.startsWith(".") &&
      !/^(?:README|CHANGELOG|CONTRIBUTING|CODE_OF_CONDUCT|SECURITY|AUTHORS|HISTORY)(?:\.|$)/i.test(
        path,
      )) ||
    selectedPaths.has(path) ||
    manifest(path) ||
    matches(hostPath(path), roots) ||
    matches(hostPath(path), referenced) ||
    exact.has(hostPath(path)) ||
    /^(?:LICEN[CS]E|NOTICE|COPYING)[^/]*$/i.test(path);
  const nodeFiles = new Set([
    "package.json",
    "package-lock.json",
    "npm-shrinkwrap.json",
    "bun.lock",
  ]);
  const nodeScript = (file: { path: string }) =>
    /\.(?:[cm]?js|ts)$/.test(hostPath(file.path));
  function limit(node: boolean) {
    const overflow = [];
    const files = [];
    let total = 0;
    let omitted = 0;
    for (const file of candidates) {
      if (marketplaceFile(file.path)) continue;
      if (!(nodeFiles.has(hostPath(file.path)) ? node : included(file.path))) {
        omitted++;
        continue;
      }
      const size = file.entry.size ?? 0;
      if (
        size > storageLimits.attachment ||
        total + size > storageLimits.total ||
        files.length >= storageLimits.files
      ) {
        overflow.push(file.path);
        continue;
      }
      total += size;
      files.push(file);
    }
    return { files, overflow, omitted };
  }
  const node = candidates.some(
    (f) => !marketplaceFile(f.path) && nodeScript(f) && included(f.path),
  );
  let selection = limit(node);
  if (node && !selection.files.some(nodeScript)) selection = limit(false);
  if (selection.omitted)
    skipped.push(
      "Files left out because the plugin does not need them to run: " +
        selection.omitted +
        ".",
    );
  skipped.push(...selection.overflow);
  return { files: selection.files, skipped };
}

export function pluginBytes(
  path: string,
  bytes: Buffer,
  notes: string[],
  declared = new Set<string>(),
) {
  const configPath = hostPath(path);
  if (!declared.has(configPath) && !configPath.endsWith(".json")) return bytes;
  let changed = false;
  try {
    const value = JSON.parse(bytes.toString());
    if (category(path) === 0)
      for (const ref of paths(value?.mcpServers)) declared.add(hostPath(ref));
    function redact(object: unknown, inside: boolean) {
      if (!object || typeof object !== "object") return;
      for (const [key, v] of Object.entries(object)) {
        if (
          inside &&
          ((key === "url" && typeof v === "string") ||
            (key === "args" && Array.isArray(v)))
        ) {
          const clean = typeof v === "string" ? safeMcpUrl(v) : safeMcpArgs(v);
          if (JSON.stringify(clean) !== JSON.stringify(v)) {
            Object.assign(object, { [key]: clean });
            changed = true;
          }
        } else if (
          inside &&
          (key === "env" || key === "headers") &&
          v &&
          typeof v === "object"
        ) {
          for (const name of Object.keys(v))
            if (v[name] !== "") {
              v[name] = "";
              changed = true;
            }
        } else redact(v, inside || key === "mcpServers");
      }
    }
    redact(value, declared.has(configPath) || category(path) === 2);
    if (changed) {
      notes.push(path + ": Removed env or header values.");
      return Buffer.from(JSON.stringify(value));
    }
  } catch {
    if (
      declared.has(configPath) ||
      [0, 2].includes(category(path)) ||
      bytes.includes('"mcpServers"')
    ) {
      notes.push(path + ": Invalid JSON omitted.");
      return;
    }
  }
  return bytes;
}

const schema = "https://agent-plugins.org/schemas/1.1.0/";
function manifests(stack: { name: string; description: string }) {
  const manifest = { name: stack.name, description: stack.description };
  return Object.entries({
    "plugin.json": { $schema: schema + "plugin.schema.json", ...manifest },
    ".claude-plugin/plugin.json": manifest,
  }).map(([path, value]) => ({
    path,
    content: JSON.stringify(value, null, 2) + "\n",
  }));
}

type IncomingFile = { path: string; executable?: boolean; bytes: Buffer };
export async function preparePluginFiles(
  stack: { name: string; description: string },
  files: IncomingFile[],
  notes: string[],
  backfill = false,
  agentRoots?: Set<string>,
) {
  const missing = manifests(stack)
    .filter((m) => !files.some((f) => hostPath(f.path) === m.path))
    .map((m) => ({
      path: m.path,
      bytes: Buffer.from(m.content),
      executable: backfill ? false : undefined,
    }));
  const selected = await selectPluginFiles(
    [...missing, ...files].map((f) => ({ ...f, size: f.bytes.length })),
    "",
    async (entries) => entries.map((e) => e.bytes),
    new Set(files.map((f) => f.path)),
    undefined,
    agentRoots,
  );
  notes.push(...selected.skipped);
  return selected.files.map((f) => f.entry);
}
export async function replacePluginFiles(
  db: Db,
  id: string,
  files: IncomingFile[],
  preview = false,
  backfill = false,
) {
  const old = await storedPluginFiles(db, id);
  const prior = new Map(old.map((f) => [f.path, f]));
  const current = files.map((f) => ({
    ...f,
    hash: digest(f.bytes),
    executable:
      !backfill &&
      f.executable === false &&
      prior.has(f.path) &&
      prior.get(f.path)?.executable === undefined
        ? undefined
        : (f.executable ?? prior.get(f.path)?.executable),
  }));
  const kept = new Set(
    current
      .filter(
        (f) =>
          prior.get(f.path)?.hash === f.hash &&
          ((backfill && prior.get(f.path)?.executable === undefined) ||
            !!prior.get(f.path)?.executable === !!f.executable),
      )
      .map((f) => f.path),
  );
  const removed = old.filter((f) => !kept.has(f.path));
  const added = current.filter((f) => !kept.has(f.path));
  if (!preview) {
    if (backfill)
      for (const executable of [false, true]) {
        const paths = current
          .filter(
            (f) =>
              kept.has(f.path) &&
              prior.get(f.path)?.executable === undefined &&
              f.executable === executable,
          )
          .map((f) => f.path);
        if (paths.length)
          await db
            .update(stackPluginFile)
            .set({ executable, modeKnown: true })
            .where(
              and(
                eq(stackPluginFile.stackId, id),
                inArray(stackPluginFile.path, paths),
              ),
            );
      }
    if (removed.length)
      await db.delete(stackPluginFile).where(
        and(
          eq(stackPluginFile.stackId, id),
          inArray(
            stackPluginFile.path,
            removed.map((f) => f.path),
          ),
        ),
      );
    for (const f of added) await blobStore(db).put(f.hash, f.bytes);
    if (added.length)
      await db.insert(stackPluginFile).values(
        added.map((f) => ({
          stackId: id,
          path: f.path,
          modeKnown: f.executable !== undefined,
          executable: f.executable,
          blobHash: f.hash,
        })),
      );
    await discardUnused(db, removed);
  }
  return !!(removed.length || added.length);
}

export async function storedPluginFiles(db: Db, id: string) {
  return (
    await db
      .select({
        executable: stackPluginFile.executable,
        modeKnown: stackPluginFile.modeKnown,
        path: stackPluginFile.path,
        hash: blob.hash,
        size: blob.size,
        binary: blob.binary,
      })
      .from(stackPluginFile)
      .innerJoin(blob, eq(blob.hash, stackPluginFile.blobHash))
      .where(eq(stackPluginFile.stackId, id))
      .orderBy(stackPluginFile.path)
  ).map(({ executable, modeKnown, ...file }) => ({
    ...file,
    ...(modeKnown ? { executable } : {}),
  }));
}
export function isManifest(path: string) {
  path = hostPath(path);
  return (
    pluginManifest.test(path) || /^(gemini|qwen)-extension\.json$/.test(path)
  );
}

export async function storedSummaryFiles(db: Db, id: string) {
  const refs = await storedPluginFiles(db, id);
  const manifests = refs.filter(
    (f) => isManifest(f.path) || /^\.?mcp\.json$/.test(hostPath(f.path)),
  );
  const contents = await resolveText(
    db,
    manifests.filter((f) => !f.binary),
  );
  const text = new Map(contents.map((f) => [f.path, f.content]));
  for (const f of manifests.filter((f) => f.binary))
    text.set(f.path, (await blobStore(db).get(f.hash)).toString());
  const declared = configPaths(
    manifests.map((f) => ({ ...f, content: text.get(f.path) })),
  );
  for (const file of await resolveText(
    db,
    refs.filter(
      (f) => !f.binary && declared.has(hostPath(f.path)) && !text.has(f.path),
    ),
  ))
    text.set(file.path, file.content);
  return refs.map((f) => ({ ...f, content: text.get(f.path) }));
}

export async function publicPluginFiles(db: Db, id: string) {
  return (await storedSummaryFiles(db, id)).filter(
    (f) => !marketplaceFile(f.path),
  );
}
function exportFolder(member: { folder?: string | null; name: string }) {
  return member.folder ?? "skills/" + member.name;
}
export function memberFiles(folder: string, files: PluginFile[]) {
  return files.map((f) => ({
    ...f,
    folder,
    path: [folder, f.path].filter(Boolean).join("/"),
  }));
}

export async function storedMemberFiles(
  db: Db,
  id: string,
  bodies = true,
  names?: string[],
) {
  const rows = await db
    .select({
      name: skill.name,
      folder: stackSkill.folder,
      path: skillVersionFile.path,
      content: bodies ? blob.content : sql<string | null>`null`,
      hash: blob.hash,
      executable: skillVersionFile.executable,
      known: skillVersionFile.modeKnown,
    })
    .from(stackSkill)
    .innerJoin(skill, eq(skill.id, stackSkill.skillId))
    .innerJoin(
      skillVersionFile,
      eq(
        skillVersionFile.versionId,
        sql`(select ${skillVersion.id} from ${skillVersion} where ${skillVersion.skillId} = ${skill.id} and ${released} order by ${skillVersion.number} desc limit 1)`,
      ),
    )
    .innerJoin(blob, eq(blob.hash, skillVersionFile.blobHash))
    .where(
      and(
        eq(stackSkill.stackId, id),
        names ? inArray(skill.name, names) : undefined,
        eq(skill.kind, "skill"),
        ne(skill.state, "archived"),
      ),
    );
  const files = rows.flatMap((f) =>
    memberFiles(exportFolder(f), [
      {
        path: f.path,
        content: f.content ?? undefined,
        hash: f.hash,
        executable: f.known ? f.executable : undefined,
      },
    ]),
  );
  if (!bodies) {
    const manifests = files.filter((f) => isManifest(f.path));
    if (manifests.length) {
      const contents = new Map(
        (
          await db
            .select({ hash: blob.hash, content: blob.content })
            .from(blob)
            .where(
              inArray(
                blob.hash,
                manifests.map((f) => f.hash!),
              ),
            )
        ).map((r) => [r.hash, r.content]),
      );
      for (const f of manifests) f.content = contents.get(f.hash!);
    }
  }
  return files;
}
export async function storedPluginSummary(
  db: Db,
  id: string,
  servers: string[] = [],
  agents: string[] = [],
  skillNames?: string[],
) {
  const roots = await storedSummaryFiles(db, id);
  const members = await storedMemberFiles(db, id, false, skillNames);
  if (!servers.length && !agents.length)
    return pluginSummary([...roots, ...members]);
  const files = new Map(
    roots
      .filter((f) => !marketplaceFile(f.path))
      .map((f) => [hostPath(f.path), f as PluginFile]),
  );
  for (const manifest of manifests({ name: "", description: "" }))
    if (!files.has(manifest.path)) files.set(manifest.path, manifest);
  const paths = agents.map((name) => "agents/" + name + ".md");
  let serverCount: number | undefined;
  if (servers.length) {
    const names = [
      ...configurationServers(roots).map((s) => s.name),
      ...servers,
    ];
    serverCount = new Set(names).size;
    const content = JSON.stringify({
      mcpServers: Object.fromEntries(names.map((name) => [name, {}])),
    });
    for (const path of [".mcp.json", "mcp.json"])
      files.set(path, { path, content });
  }
  for (const path of paths) files.set(path, { path });
  return pluginSummary([...files.values(), ...members], serverCount);
}

export async function storedRunningCode(
  db: Db,
  id: string,
  incoming: PluginFile[],
) {
  const modes = new Map(incoming.map((f) => [f.path, f.executable]));
  return runningCode(
    [
      ...(await storedSummaryFiles(db, id)),
      ...(await storedMemberFiles(db, id, false)),
    ].map((f) => ({
      ...f,
      executable: f.executable ?? modes.get(f.path),
    })),
  );
}
type PluginFile = {
  folder?: string;
  path: string;
  content?: string;
  bytes?: Buffer;
  hash?: string;
  executable?: boolean;
};
export function dependencyNames(files: PluginFile[]) {
  const names = new Map<string, string>();
  for (const file of files) {
    if (!isManifest(file.path)) continue;
    let dependencies: unknown;
    try {
      dependencies = JSON.parse(
        file.content ?? file.bytes?.toString() ?? "",
      )?.dependencies;
    } catch {
      continue;
    }
    if (!Array.isArray(dependencies)) continue;
    for (const entry of dependencies) {
      const value = typeof entry === "string" ? entry : entry?.name;
      if (typeof value !== "string") continue;
      const name = value.trim();
      if (!name || name.length > 64 || names.has(name.toLowerCase())) continue;
      names.set(name.toLowerCase(), name);
      if (names.size === 20) return [...names.values()];
    }
  }
  return [...names.values()];
}
export function configPaths(files: PluginFile[]) {
  const configs = new Set(["mcp.json", ".mcp.json"]);
  for (const f of files.filter((f) => isManifest(f.path))) {
    try {
      for (const path of paths(
        JSON.parse(f.content ?? f.bytes?.toString() ?? "").mcpServers,
      ))
        configs.add(hostPath(path));
    } catch {
      continue;
    }
  }
  return configs;
}
export function configurationServers(files: PluginFile[]) {
  const servers = new Map<string, boolean>();
  const declared = configPaths(files);
  for (const f of files) {
    if (!declared.has(hostPath(f.path)) && !isManifest(f.path)) continue;
    try {
      const value = JSON.parse(f.content ?? f.bytes?.toString() ?? "");
      const configs = value?.mcpServers ?? (isManifest(f.path) ? null : value);
      if (!configs || Array.isArray(configs) || typeof configs !== "object")
        continue;
      for (const [name, config] of Object.entries(configs)) {
        if (!config || typeof config !== "object") continue;
        const runs =
          "command" in config &&
          typeof config.command === "string" &&
          !!config.command.trim();
        servers.set(name, !!servers.get(name) || runs);
      }
    } catch {
      continue;
    }
  }
  return [...servers].map(([name, runs]) => ({ name, runs }));
}
export function runningCode(files: PluginFile[], serverCount?: number) {
  const categories = [
    {
      label: "hook",
      key: "hooks",
      roots: ["hooks"],
      config: /^hooks\.json$/,
    },
    {
      label: "MCP server",
      key: "mcpServers",
      roots: [],
      config: /^\.?mcp\.json$/,
    },
    { label: "script", key: "bin", roots: ["bin"] },
    { label: "monitor", key: "monitors", roots: ["monitors"] },
    {
      label: "LSP server",
      key: "lspServers",
      roots: [],
      config: /^\.?lsp\.json$/,
    },
  ].map((group) => ({
    ...group,
    targets: new Set<string>(),
    files: new Set<string>(),
  }));
  const fileHash = (f: PluginFile) =>
    f.hash ?? digest(f.bytes ?? Buffer.from(f.content ?? ""));
  const scripts = categories.find((group) => group.key === "bin")!;
  const entries = new Map<string, [string, boolean]>();
  const sorted = [...files].sort((a, b) => (a.path < b.path ? -1 : 1));
  const manifestHashes = new Map<string, string>();
  const activeManifests = new Set<string>();
  const descriptive = new Set([
    "name",
    "version",
    "description",
    "author",
    "homepage",
    "repository",
    "license",
    "keywords",
    "$schema",
    "displayName",
    "icon",
  ]);
  const passive = new Set([
    ...descriptive,
    "logo",
    "category",
    "tags",
    "contextFileName",
    "excludeTools",
    "skills",
    "commands",
    "agents",
    "rules",
    "outputStyles",
    "interface",
  ]);
  function manifestPaths(value: unknown): string[] {
    return value && typeof value === "object"
      ? Object.values(value).flatMap(manifestPaths)
      : paths(value);
  }
  for (const f of sorted.filter((f) => isManifest(f.path))) {
    try {
      const value = JSON.parse(f.content ?? f.bytes?.toString() ?? "");
      const active = Object.fromEntries(
        Object.entries(value).filter(([key]) => !passive.has(key)),
      );
      for (const [key, item] of Object.entries(active)) {
        const components =
          key === "experimental" &&
          item &&
          typeof item === "object" &&
          Object.keys(item).length
            ? Object.entries(item)
            : [[key, item] as const];
        for (const [name, definition] of components) {
          const group = categories.find((g) => g.key === name) ?? scripts;
          group.files.add(f.path);
          for (const ref of manifestPaths(definition)) {
            group.targets.add(hostPath(ref));
          }
        }
      }
      if (Object.keys(active).length) activeManifests.add(f.path);
      for (const key of descriptive) delete value[key];
      const canonical = JSON.stringify(value, (_, v) =>
        v && typeof v === "object" && !Array.isArray(v)
          ? Object.fromEntries(
              Object.keys(v)
                .sort()
                .map((k) => [k, v[k]]),
            )
          : v,
      );
      manifestHashes.set(f.path, digest(Buffer.from(canonical)));
    } catch {
      activeManifests.add(f.path);
      manifestHashes.set(f.path, fileHash(f));
    }
  }
  const other: string[] = [];
  const skillFolders = new Set<string>();
  const skillPaths: string[] = [];
  for (const f of sorted) {
    const path = hostPath(f.path);
    const groups = categories.filter(
      (g) =>
        g.files.has(f.path) ||
        g.config?.test(path) ||
        g.roots.some((root) => path.startsWith(root + "/")) ||
        g.targets.has("") ||
        matches(path, g.targets),
    );
    if (
      !groups.length &&
      (activeManifests.has(f.path) ||
        (f.executable && f.folder === undefined) ||
        path === "settings.json")
    )
      groups.push(scripts);
    if (!groups.length && f.folder !== undefined) {
      skillFolders.add(f.folder);
      skillPaths.push(f.path);
    } else if (!groups.length) other.push(f.path);
    for (const g of groups) g.files.add(f.path);
    entries.set(f.path, [
      manifestHashes.get(f.path) ?? fileHash(f),
      !!f.executable,
    ]);
  }
  const rows = Array.from(entries, ([path, value]) => [path, ...value]);
  const summary = categories
    .filter((g) => g.files.size)
    .map((g) => {
      const count =
        g.key === "mcpServers"
          ? (serverCount ?? configurationServers(files).length)
          : undefined;
      return {
        label: count === 0 ? "MCP configuration file" : g.label,
        paths: [...g.files].sort(),
        ...(count && { count }),
      };
    });
  let description = summary
    .map((g) => {
      const count = g.count ?? g.paths.length;
      return count + " " + g.label + (count === 1 ? "" : "s");
    })
    .join(", ");
  if (summary.length && (other.length || skillPaths.length)) {
    const extras = [
      [skillFolders.size, "skill"],
      [other.length, "other file"],
    ] as const;
    const label = extras
      .filter(([n]) => n)
      .map(([n, label]) => n + " " + label + (n === 1 ? "" : "s"))
      .join(" and ");
    summary.push({ label: "and " + label, paths: [...skillPaths, ...other] });
    description += ". Comes with " + label;
  }
  const bundleHash = digest(Buffer.from(JSON.stringify(rows)));
  return {
    summary,
    description,
    bundleHash,
    fingerprint: summary.length ? bundleHash : null,
    entries: Object.fromEntries(entries),
  };
}
export function runningChanges(
  before: ReturnType<typeof runningCode>,
  after: ReturnType<typeof runningCode>,
) {
  if (
    (!before.fingerprint && !after.fingerprint) ||
    before.bundleHash === after.bundleHash
  )
    return [];
  return [
    ...new Set([...Object.keys(before.entries), ...Object.keys(after.entries)]),
  ]
    .sort()
    .flatMap((path) => {
      const old = Object.hasOwn(before.entries, path)
          ? before.entries[path]
          : undefined,
        next = Object.hasOwn(after.entries, path)
          ? after.entries[path]
          : undefined;
      return JSON.stringify(old) === JSON.stringify(next)
        ? []
        : [(old ? (next ? "Changed " : "Removed ") : "Added ") + path];
    });
}
export function changeGroups(
  changes: string[],
  before: ReturnType<typeof runningCode>,
  after: ReturnType<typeof runningCode>,
) {
  const groups = new Map<string, string[]>();
  for (const change of changes) {
    const path = change.slice(change.indexOf(" ") + 1);
    const labels = new Set(
      [...before.summary, ...after.summary]
        .filter((g) => !g.label.startsWith("and ") && g.paths.includes(path))
        .map((g) => g.label),
    );
    if (!labels.size) labels.add(isManifest(path) ? "Manifest" : "Other files");
    for (const label of labels) {
      const items = groups.get(label) ?? [];
      items.push(change);
      groups.set(label, items);
    }
  }
  return [...groups].map(([label, changes]) => ({ label, changes }));
}
export function pluginSummary(files: PluginFile[], serverCount?: number) {
  const paths = files
    .filter((f) => f.folder === undefined)
    .map((f) => f.path)
    .sort();
  const { summary, description, fingerprint } = runningCode(files, serverCount);
  const running = { summary, description, fingerprint };
  const configs = new Set(
    running.summary.find((g) => g.label === "hook")?.paths,
  );
  const counts = { hooks: 0, agents: 0, commands: 0, rules: 0, other: 0 };
  for (const path of paths) {
    if (configs.has(path)) counts.hooks++;
    else if (path.startsWith("agents/")) counts.agents++;
    else if (path.startsWith("commands/")) counts.commands++;
    else if (path.startsWith("rules/")) counts.rules++;
    else counts.other++;
  }
  return { running, ...counts, hasHooks: counts.hooks > 0, paths };
}

type BundleMember = {
  kind?: "skill" | "agent" | "mcp";
  name: string;
  folder?: string | null;
  files: { path: string; executable?: boolean; content: string }[];
  attachments?: Attachment[];
};
export function carriedMcpConfig(
  content: string | undefined,
  replaced: string[],
) {
  try {
    const value = JSON.parse(content ?? "{}");
    if (value && typeof value === "object" && !Array.isArray(value)) {
      if (
        value.mcpServers &&
        typeof value.mcpServers === "object" &&
        !Array.isArray(value.mcpServers)
      ) {
        for (const name of replaced) delete value.mcpServers[name];
      } else delete value.mcpServers;
      return value as { mcpServers?: Record<string, unknown> };
    }
  } catch {
    return {};
  }
  return {};
}
export async function pluginBundle(
  db: Db,
  stack: { id: string; name: string; description: string; createdAt: Date },
  members: BundleMember[],
  prefix = "",
) {
  const stored = (await storedPluginFiles(db, stack.id)).filter(
    (f) =>
      !marketplaceFile(f.path) &&
      !members.some((m) => m.kind === "agent" && m.folder === f.path),
  );
  const files = await resolveText(
    db,
    stored.filter((f) => !f.binary),
  );
  for (const file of files) {
    if (!pluginManifest.test(hostPath(file.path))) continue;
    let value: unknown;
    try {
      value = JSON.parse(file.content);
    } catch {
      continue;
    }
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const manifest = value as Record<string, unknown>;
    const agentFolders = paths(manifest.agents);
    const moved = agentFolders.filter(
      (dir) =>
        dir !== "agents" &&
        members.some(
          (m) =>
            m.kind === "agent" &&
            m.folder?.split("/").slice(0, -1).join("/") === dir,
        ),
    );
    if (moved.length) {
      const dirs = agentFolders.filter(
        (dir) =>
          !moved.includes(dir) ||
          stored.some((f) => f.path.startsWith(dir + "/")),
      );
      const refs = [...new Set([...dirs, "agents"])].map((dir) => "./" + dir);
      manifest.agents = refs.length === 1 ? refs[0] : refs;
    }
    if (manifest.name !== stack.name || moved.length)
      file.content =
        JSON.stringify({ ...manifest, name: stack.name }, null, 2) + "\n";
  }
  const attachments = stored.filter((f) => f.binary);
  const storedPaths = new Set(stored.map((f) => hostPath(f.path)));
  for (const { path, content } of manifests(stack))
    if (!storedPaths.has(path)) files.push({ path, content });
  const skills = members.filter((m) => !m.kind || m.kind === "skill");
  const servers = members
    .filter((m) => m.kind === "mcp")
    .map((m) => ({
      name: m.name,
      server: serverDocument(
        m.files.find((f) => f.path === "server.json")!.content,
      ),
    }));
  const needs = new Map<string, string>();
  if (
    servers.length ||
    (!stored.length && !skills.some((m) => m.folder != null))
  ) {
    for (const member of skills)
      for (const { name, mcp } of readNeeds(member.files))
        if (
          mcp?.startsWith("https://") &&
          !/\s/.test(mcp) &&
          URL.canParse(mcp) &&
          !needs.has(name)
        )
          needs.set(name, safeMcpUrl(mcp));
  }
  function replaceFile(path: string, content: string) {
    const index = files.findIndex((f) => hostPath(f.path) === path);
    if (index >= 0) files[index] = { path, content };
    else files.push({ path, content });
    const binary = attachments.findIndex((f) => hostPath(f.path) === path);
    if (binary >= 0) attachments.splice(binary, 1);
  }
  for (const m of members.filter((m) => m.kind === "agent"))
    replaceFile(
      "agents/" + m.name + ".md",
      m.files.find((f) => f.path === "AGENT.md")!.content,
    );
  if (servers.length || needs.size)
    for (const path of ["mcp.json", ".mcp.json"]) {
      const existing = files.find((f) => hostPath(f.path) === path);
      const standard = path === "mcp.json";
      const config = carriedMcpConfig(
        existing?.content,
        servers.map((s) => s.name),
      );
      const merged = {
        ...(standard && { $schema: schema + "mcp.schema.json" }),
        ...config,
        mcpServers: {
          ...Object.fromEntries(
            [...needs].map(([name, url]) => [
              name,
              { type: standard ? "streamable-http" : "http", url },
            ]),
          ),
          ...config?.mcpServers,
          ...Object.fromEntries(
            servers.map(({ name, server }) => [
              name,
              serverConfig(server, standard),
            ]),
          ),
        },
      };
      replaceFile(path, JSON.stringify(merged, null, 2) + "\n");
    }
  return [
    { name: prefix, files, attachments },
    ...skills.map((m) => ({
      ...m,
      name: [prefix, exportFolder(m)].filter(Boolean).join("/"),
    })),
  ];
}
