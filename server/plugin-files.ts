import { environmentFile, fileText } from "../shared/file-limits.js";
import { paths, safeMcpArgs, safeMcpUrl } from "../shared/repo-shape.js";
import { and, eq, inArray } from "drizzle-orm";
import { resolveText, blobStore, digest, storageLimits } from "./blob-store.js";
import { blob, stack as stackTable, stackPluginFile } from "./db/schema.js";
import { discardUnused } from "./settings.js";
import type { Attachment } from "../shared/skills.js";
import { readNeeds, type Db } from "./skills.js";

export function credentialFile(path: string) {
  return (
    environmentFile(path) ||
    /^(?:\.envrc|\.env-.*|\.npmrc|\.netrc|\.pypirc|id_rsa|id_ed25519)$|\.(?:pem|key|p12|pfx)$/i.test(
      path.split("/").at(-1)!,
    )
  );
}
export const marketplaceFile =
  /^(?:(?:\.(?:claude|codex|cursor)-plugin\/)?marketplace\.json$|\.agents\/plugins\/)/;
const pluginManifest = /^(?:\.(?:claude|codex|cursor)-plugin\/)?plugin\.json$/;
function category(path: string) {
  if (/(^|\/)(plugin|marketplace)\.json$/.test(path)) return 0;
  if (path === "hooks.json" || /(^|\/)hooks\//.test(path)) return 1;
  if (/(^|\/)\.?mcp\.json$/.test(path)) return 2;
  const group = ["agents", "commands", "rules", "bin"].indexOf(
    path.split("/")[0],
  );
  return group < 0 ? 7 : group + 3;
}

export async function selectPluginFiles<
  T extends { path: string; size?: number },
>(
  entries: T[],
  root: string,
  read: (entries: T[]) => Promise<Buffer[]>,
  selectedPaths = new Set<string>(),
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
            d !== "node_modules" &&
            (!d.startsWith(".") ||
              (i === 0 &&
                ([".claude-plugin", ".codex-plugin", ".cursor-plugin"].includes(
                  d,
                ) ||
                  path.startsWith(".agents/plugins/")))),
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
  const roots = new Set(components);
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
      path,
    );
  function matches(path: string, set: Set<string>) {
    return path
      .split("/")
      .some((_, i, parts) => set.has(parts.slice(0, i + 1).join("/")));
  }
  const available = new Set(candidates.map((f) => f.path));
  const folders = new Set<string>();
  for (const path of available) {
    const parts = path.split("/");
    while (parts.pop() && parts.length) folders.add(parts.join("/"));
  }
  const referenced = new Set<string>();
  function reference(value: string) {
    for (const path of paths(value)) {
      if (available.has(path)) referenced.add(path.split("/")[0]);
      else if (folders.has(path)) referenced.add(path);
    }
  }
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
        if (command)
          for (const match of value.matchAll(
            /(?:^|\s)(?:"(\.\/[^"]+)"|'(\.\/[^']+)'|(\.\/[^\s"';&|)]+))/g,
          ))
            reference(match[1] ?? match[2] ?? match[3]);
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
    if (!batch.length) return;
    const data = await read(batch.map((f) => f.entry));
    batch.forEach((f, i) => {
      const source = fileText(data[i]);
      if (source) inspect(f.path, source);
    });
  }
  await scan(manifest, (path, source) => {
    references(source);
    try {
      const value = JSON.parse(source);
      for (const key of [
        ...components,
        "outputStyles",
        "mcpServers",
        "lspServers",
      ]) {
        for (const ref of paths(value?.[key])) {
          roots.add(ref);
          if (
            ["agents", "commands", "rules", "hooks", "mcpServers"].includes(key)
          )
            configs.add(ref);
        }
      }
      if (path === "plugin.json")
        for (const key of Object.keys(value?.extensions ?? {})) {
          if (/^(?:[a-z][a-z0-9-]*\.)+[a-z][a-z0-9-]*$/i.test(key))
            roots.add(key);
        }
    } catch {
      return;
    }
  });
  await scan(
    (path) =>
      matches(path, configs) ||
      (path.startsWith("hooks/") && path.endsWith(".json")) ||
      (matches(path, roots) && /(?:^|\/)(?:hooks|\.?mcp)\.json$/.test(path)),
    (_, source) => references(source),
  );
  const first = new Set(referenced);
  await scan(
    (path) => matches(path, first) && !/\.(?:json|md|ya?ml|txt)$/i.test(path),
    (_, source) => rootReferences(source),
  );
  const included = (path: string) =>
    selectedPaths.has(path) ||
    manifest(path) ||
    matches(path, roots) ||
    matches(path, referenced) ||
    exact.has(path) ||
    /^(?:LICEN[CS]E|NOTICE|COPYING)[^/]*$/i.test(path);
  const nodeFiles = new Set([
    "package.json",
    "package-lock.json",
    "npm-shrinkwrap.json",
    "bun.lock",
  ]);
  const nodeScript = (file: { path: string }) =>
    /\.(?:[cm]?js|ts)$/.test(file.path);
  function limit(node: boolean) {
    const overflow = [];
    const files = [];
    let total = 0;
    let omitted = 0;
    for (const file of candidates) {
      if (marketplaceFile.test(file.path)) continue;
      if (!(nodeFiles.has(file.path) ? node : included(file.path))) {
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
    (f) => !marketplaceFile.test(f.path) && nodeScript(f) && included(f.path),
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
  if (!declared.has(path) && !path.endsWith(".json")) return bytes;
  let changed = false;
  try {
    const value = JSON.parse(bytes.toString());
    if (category(path) === 0)
      for (const ref of paths(value?.mcpServers)) declared.add(ref);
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
    redact(value, declared.has(path) || category(path) === 2);
    if (changed) {
      notes.push(path + ": Removed env or header values.");
      return Buffer.from(JSON.stringify(value));
    }
  } catch {
    if (
      declared.has(path) ||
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

export async function replacePluginFiles(
  db: Db,
  id: string,
  files: { path: string; executable?: boolean; bytes: Buffer }[],
  notes?: string[],
  preview = false,
  backfill = false,
) {
  if (notes) {
    const [stack] = await db
      .select()
      .from(stackTable)
      .where(eq(stackTable.id, id));
    const missing = manifests(stack)
      .filter((m) => !files.some((f) => f.path === m.path))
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
    );
    files = selected.files.map((f) => f.entry);
    notes.push(...selected.skipped);
  }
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
          !!prior.get(f.path)?.executable === !!f.executable,
      )
      .map((f) => f.path),
  );
  const removed = old.filter((f) => !kept.has(f.path));
  const added = current.filter((f) => !kept.has(f.path));
  if (!preview) {
    if (backfill) {
      const paths = current
        .filter(
          (f) =>
            kept.has(f.path) &&
            prior.get(f.path)?.executable === undefined &&
            f.executable === false,
        )
        .map((f) => f.path);
      if (paths.length)
        await db
          .update(stackPluginFile)
          .set({ modeKnown: true })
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
export async function storedPluginSummary(db: Db, id: string) {
  const refs = await storedPluginFiles(db, id);
  const manifests = await resolveText(
    db,
    refs.filter((f) => category(f.path) === 0 && !f.binary),
  );
  return pluginSummary(
    refs.map((f) => ({
      path: f.path,
      content: manifests.find((m) => m.path === f.path)?.content,
    })),
  );
}
export function pluginSummary(
  files: { path: string; content?: string; bytes?: Buffer }[],
) {
  const paths = files.map((f) => f.path).sort();
  const configs = new Set(["hooks.json", "hooks/hooks.json"]);
  for (const f of files.filter((f) => category(f.path) === 0)) {
    try {
      const hooks = JSON.parse(f.content ?? f.bytes?.toString() ?? "{}").hooks;
      if (hooks && typeof hooks === "object" && !Array.isArray(hooks))
        configs.add(f.path);
      for (const path of Array.isArray(hooks) ? hooks : [hooks])
        if (typeof path === "string") configs.add(path.replace(/^\.\//, ""));
    } catch {
      continue;
    }
  }
  const counts = { hooks: 0, agents: 0, commands: 0, rules: 0, other: 0 };
  for (const path of paths) {
    if (configs.has(path)) counts.hooks++;
    else if (path.startsWith("agents/")) counts.agents++;
    else if (path.startsWith("commands/")) counts.commands++;
    else if (path.startsWith("rules/")) counts.rules++;
    else counts.other++;
  }
  return { ...counts, hasHooks: counts.hooks > 0, paths };
}

type BundleMember = {
  name: string;
  folder?: string | null;
  files: { path: string; executable?: boolean; content: string }[];
  attachments?: Attachment[];
};
export async function pluginBundle(
  db: Db,
  stack: { id: string; name: string; description: string; createdAt: Date },
  members: BundleMember[],
  prefix = "",
) {
  const stored = (await storedPluginFiles(db, stack.id)).filter(
    (f) => !marketplaceFile.test(f.path),
  );
  const files = await resolveText(
    db,
    stored.filter((f) => !f.binary),
  );
  for (const file of files) {
    if (!pluginManifest.test(file.path)) continue;
    let value: unknown;
    try {
      value = JSON.parse(file.content);
    } catch {
      continue;
    }
    if (
      value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      (!("name" in value) || value.name !== stack.name)
    )
      file.content =
        JSON.stringify({ ...value, name: stack.name }, null, 2) + "\n";
  }
  const attachments = stored.filter((f) => f.binary);
  const paths = new Set(stored.map((f) => f.path));
  function add(path: string, value: unknown) {
    if (!paths.has(path))
      files.push({ path, content: JSON.stringify(value, null, 2) + "\n" });
  }
  for (const { path, content } of manifests(stack))
    if (!paths.has(path)) files.push({ path, content });
  if (!stored.length && !members.some((m) => m.folder != null)) {
    const servers = new Map<string, string>();
    for (const member of members)
      for (const { name, mcp } of readNeeds(member.files))
        if (
          mcp?.startsWith("https://") &&
          !/\s/.test(mcp) &&
          URL.canParse(mcp) &&
          !servers.has(name)
        )
          servers.set(name, safeMcpUrl(mcp));
    if (servers.size) {
      const config = (type: string) =>
        Object.fromEntries(
          [...servers].map(([name, url]) => [name, { type, url }]),
        );
      add("mcp.json", {
        $schema: schema + "mcp.schema.json",
        mcpServers: config("streamable-http"),
      });
      add(".mcp.json", { mcpServers: config("http") });
    }
  }
  return [
    { name: prefix, files, attachments },
    ...members.map((m) => ({
      ...m,
      name: [prefix, m.folder ?? "skills/" + m.name].filter(Boolean).join("/"),
    })),
  ];
}
