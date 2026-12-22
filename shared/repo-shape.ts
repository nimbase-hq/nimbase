export function hostPath(path: string) {
  return path
    .split("/")
    .map((part) =>
      part
        .replace(/[\u200c-\u200f\u202a-\u202e\u206a-\u206f\ufeff]/g, "")
        .normalize("NFKC")
        .toLowerCase()
        .replace(/[. ]+$/, ""),
    )
    .join("/");
}
export const runtimeManifest = (value: unknown) =>
  !!value &&
  typeof value === "object" &&
  ["hooks", "mcpServers", "lspServers"].some((key) => key in value);
export const runtimePluginPath = (path: string) =>
  /^(?:(?:hooks|bin|monitors)\/|(?:hooks|\.?mcp|\.?lsp)\.json$)/.test(
    hostPath(path),
  );
export const skillDocument = (path: string) =>
  path.split("/").at(-1) === "SKILL.md" &&
  !path.split("/").some((s) => s === "node_modules" || s === ".git");
const sensitive = /key|token|secret|auth|password/i;
export function safeMcpUrl(value: string, refuseCredentials = false) {
  try {
    const url = new URL(value);
    let changed = !!(url.username || url.password);
    url.username = url.password = "";
    for (const name of [...url.searchParams.keys()])
      if (sensitive.test(name)) {
        url.searchParams.set(name, "");
        changed = true;
      }
    return changed ? (refuseCredentials ? "" : url.href) : value;
  } catch {
    return "";
  }
}
export function safeMcpArgs(args: unknown[]) {
  const sensitiveFlag = (arg: unknown) =>
    typeof arg === "string" &&
    arg.startsWith("-") &&
    sensitive.test(arg.split("=")[0]);
  return args.map((arg, i) => {
    const previous = args[i - 1];
    if (
      typeof previous === "string" &&
      !previous.includes("=") &&
      sensitiveFlag(previous)
    )
      return "";
    if (typeof arg === "string" && arg.includes("=") && sensitiveFlag(arg))
      return arg.split("=")[0] + "=";
    return arg;
  });
}
export function paths(value: unknown): string[] {
  return (Array.isArray(value) ? value : [value])
    .filter(
      (p): p is string =>
        typeof p === "string" &&
        !!p &&
        !/^(?:\/|[a-z]+:)/i.test(p) &&
        !p.includes("\\") &&
        !p.split("/").includes(".."),
    )
    .map((p) =>
      p
        .split("/")
        .filter((segment) => segment && segment !== ".")
        .join("/"),
    );
}
export const join = (...parts: string[]) => parts.filter(Boolean).join("/");
const inside = (path: string, root: string) =>
  !root || path === root || path.startsWith(root + "/");
const string = (value: unknown) =>
  typeof value === "string" ? value : undefined;

export async function repoShape<T extends { path: string }>(
  allEntries: T[],
  folder: string,
  link: (folder: string) => string,
  read: (entry: T) => Uint8Array | Promise<Uint8Array>,
  selectedFolders?: Set<string>,
  repo?: string,
  includeAgents = false,
) {
  const files = new Map(allEntries.map((e) => [e.path, e]));
  const hostFiles = new Map(allEntries.map((e) => [hostPath(e.path), e]));
  function hostFile(root: string, path: string) {
    const exact = files.get(join(root, path));
    const variant = hostFiles.get(hostPath(join(root, path)));
    return (
      exact ?? (variant && inside(variant.path, root) ? variant : undefined)
    );
  }
  async function manifests(root: string, filename: string) {
    const results: Record<string, unknown>[] = [];
    for (const dir of [
      ".claude-plugin",
      ".cursor-plugin",
      ".codex-plugin",
      "",
      ...(filename === "marketplace.json" ? [".agents/plugins"] : []),
    ]) {
      const entry = hostFile(root, join(dir, filename));
      if (!entry) continue;
      const data = await read(entry);
      try {
        const value = JSON.parse(new TextDecoder().decode(data));
        if (value && typeof value === "object" && !Array.isArray(value))
          results.push(value);
      } catch {
        continue;
      }
    }
    return results;
  }
  async function pluginAt(root: string) {
    const options = await manifests(root, "plugin.json");
    const declared = options.find((m) => paths(m.skills).length);
    if (
      declared &&
      options.some(
        (m) =>
          m.$schema ===
          "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json",
      )
    )
      return { ...declared, skills: [...paths(declared.skills), "skills"] };
    return declared ?? options[0];
  }
  const repoDocs = allEntries.filter((e) => skillDocument(e.path));
  const entries = folder
    ? allEntries.filter((e) => inside(e.path, folder))
    : allEntries;
  const docs = folder
    ? repoDocs.filter((e) => inside(e.path, folder))
    : repoDocs;
  function roots(
    root: string,
    manifest: Record<string, unknown>,
    field: string,
  ) {
    const declared = paths(manifest[field]);
    return (declared.length ? declared : [field]).map((p) => join(root, p));
  }
  if (docs.some((e) => e.path === join(folder, "SKILL.md"))) {
    if (docs.length === 1) return { kind: "Skill" as const, entries };
    return { kind: "Folder of skills" as const, entries };
  }
  const manifest = await pluginAt(folder);
  function skillSelection(root: string, manifest: Record<string, unknown>) {
    const included = roots(root, manifest, "skills");
    const declared = (e: T) => included.some((dir) => inside(e.path, dir));
    return repoDocs.some(declared) ? declared : (e: T) => inside(e.path, root);
  }
  function runsCode(root: string, definition?: Record<string, unknown>) {
    return (
      runtimeManifest(definition) ||
      allEntries.some(
        (e) =>
          inside(e.path, root) &&
          runtimePluginPath(e.path.slice(root ? root.length + 1 : 0)),
      )
    );
  }
  function pluginShape(manifest: Record<string, unknown>) {
    const selected = skillSelection(folder, manifest);
    const leftOut: Record<string, number> = {};
    for (const field of ["agents", "rules", "hooks", "commands"]) {
      const directories = roots(folder, manifest, field);
      const count = entries.filter((e) =>
        directories.some((dir) =>
          field === "hooks"
            ? inside(e.path, dir)
            : e.path === dir ||
              e.path.split("/").slice(0, -1).join("/") === dir,
        ),
      ).length;
      if (count) leftOut[field] = field === "hooks" ? 1 : count;
    }
    const outside = docs.filter((e) => !selected(e)).length;
    if (outside) leftOut.skills = outside;
    return {
      kind: "Plugin" as const,
      runsCode: runsCode(folder, manifest),
      plugins: undefined,
      entries: entries.filter(selected),
      readPluginNeeds: async () => {
        async function servers(path: string) {
          const entry = hostFile(folder, path);
          if (!entry) return;
          try {
            const value = JSON.parse(
              new TextDecoder().decode(await read(entry)),
            );
            return value?.mcpServers ?? value;
          } catch {
            return;
          }
        }
        const declared = manifest.mcpServers;
        const path =
          typeof declared === "string" ? paths(declared)[0] : undefined;
        const sources = [
          await servers(".mcp.json"),
          await servers("mcp.json"),
          path ? await servers(path) : declared,
        ];
        const needs = new Map<string, { name: string; mcp: string }>();
        for (const source of sources) {
          if (!source || typeof source !== "object" || Array.isArray(source))
            continue;
          for (const [key, server] of Object.entries(source)) {
            const name = key.trim();
            if (
              !name ||
              name.length > 64 ||
              needs.has(name.toLowerCase()) ||
              !server ||
              typeof server !== "object"
            )
              continue;
            const url = "url" in server && string(server.url)?.trim();
            const command =
              "command" in server && string(server.command)?.trim();
            const args =
              "args" in server && Array.isArray(server.args)
                ? server.args.filter((arg) => typeof arg === "string")
                : [];
            const mcp =
              (url && safeMcpUrl(url)) ||
              (command && [command, ...safeMcpArgs(args)].join(" "));
            if (mcp)
              needs.set(name.toLowerCase(), { name, mcp: mcp.slice(0, 300) });
            if (needs.size === 20) return [...needs.values()];
          }
        }
        return [...needs.values()];
      },
      plugin: {
        ...(includeAgents && { agentFolders: paths(manifest.agents) }),
        name: string(manifest.name),
        description: string(manifest.description),
        version: string(manifest.version),
      },
      leftOut,
    };
  }
  const markets = (await manifests(folder, "marketplace.json")).filter((m) =>
    Array.isArray(m.plugins),
  );
  function pluginRoot(
    market: Record<string, unknown>,
    item: Record<string, unknown>,
    marketFolder = folder,
  ) {
    const base = paths(
      (market.metadata as { pluginRoot?: unknown } | null)?.pluginRoot ?? ".",
    )[0];
    const source = item.source;
    if (repo && source && typeof source === "object" && "source" in source) {
      const target =
        source.source === "github" && "repo" in source
          ? string(source.repo)
          : (source.source === "url" || source.source === "git-subdir") &&
              "url" in source
            ? /^https:\/\/github\.com\/([^/]+\/[^/?#]+?)(?:\.git)?\/?$/i.exec(
                string(source.url) ?? "",
              )?.[1]
            : undefined;
      if (target?.toLowerCase() === repo.toLowerCase())
        return paths("path" in source ? source.path : ".")[0];
    }
    const localSource =
      source &&
      typeof source === "object" &&
      "path" in source &&
      (("source" in source && source.source === "local") ||
        (!("source" in source) && !("url" in source) && !("repo" in source)));
    const path = paths(
      typeof source === "string"
        ? source
        : localSource
          ? source.path
          : undefined,
    )[0];
    return base !== undefined && path !== undefined
      ? join(marketFolder, base, path)
      : undefined;
  }
  const ownEntries = markets.flatMap((market) =>
    (market.plugins as Record<string, unknown>[]).map(
      (item) => item && pluginRoot(market, item),
    ),
  );
  if (
    folder &&
    ((!manifest && !markets.length) ||
      (ownEntries.length > 0 && ownEntries.every((root) => root === folder)))
  ) {
    const parts = folder.split("/");
    while (parts.length) {
      parts.pop();
      const parent = parts.join("/");
      for (const market of await manifests(parent, "marketplace.json")) {
        if (!Array.isArray(market.plugins)) continue;
        const item = market.plugins.find(
          (item) =>
            item &&
            typeof item.name === "string" &&
            pluginRoot(market, item, parent) === folder,
        );
        if (item) return pluginShape(manifest ?? item);
      }
    }
  }
  if (
    manifest &&
    !markets.some(
      (market) =>
        Array.isArray(market.plugins) &&
        market.plugins.some(
          (item) =>
            item &&
            typeof item.name === "string" &&
            pluginRoot(market, item) === folder,
        ),
    )
  ) {
    const { kind, entries, plugin, readPluginNeeds, leftOut, runsCode } =
      pluginShape(manifest);
    return { kind, entries, plugin, readPluginNeeds, leftOut, runsCode };
  }
  if (markets.length) {
    const seen = new Set<string>();
    const plugins = [];
    for (const market of markets) {
      for (const item of Array.isArray(market.plugins) ? market.plugins : []) {
        if (!item || typeof item.name !== "string" || seen.has(item.name))
          continue;
        seen.add(item.name);
        const root = pluginRoot(market, item);
        const local = root !== undefined;
        const sameFolder = local && root === folder;
        const key = sameFolder ? "./" + item.name : (root ?? "");
        if (selectedFolders && (!local || !selectedFolders.has(key))) continue;
        const nested = sameFolder
          ? manifest
          : local
            ? await pluginAt(root)
            : undefined;
        const effective = sameFolder
          ? { ...nested, ...item, skills: item.skills ?? nested?.skills }
          : nested;
        const skillCount = local
          ? repoDocs.filter(
              effective
                ? skillSelection(root, effective)
                : (e) => inside(e.path, root),
            ).length
          : 0;
        const directories =
          local &&
          !skillCount &&
          includeAgents &&
          roots(root, effective ?? item, "agents");
        const hasAgents = !!(
          directories &&
          allEntries.some(
            (e) =>
              /\.md$/i.test(e.path) &&
              directories.includes(e.path.split("/").slice(0, -1).join("/")),
          )
        );
        const running = local && runsCode(root, effective ?? item);
        plugins.push({
          name: item.name as string,
          description:
            string(item.description) ?? string(nested?.description) ?? "",
          folder: local ? key : "",
          skillCount,
          runsCode: running,
          hasAgents,
          url: local
            ? link(root) +
              (sameFolder ? "#plugin=" + encodeURIComponent(item.name) : "")
            : "",
          rootPlugin: sameFolder ? () => pluginShape(effective!) : undefined,
          reason: !local
            ? "In another repo"
            : !skillCount && !hasAgents && !running && !selectedFolders
              ? "Nothing to import"
              : undefined,
        });
      }
    }

    return { kind: "Marketplace" as const, entries: [], plugins };
  }
  return { kind: "Folder of skills" as const, entries };
}
export function folderOrder(a: string, b: string) {
  function rank(folder: string) {
    if (folder.startsWith("skills/")) return 0;
    if (!folder) return 1;
    if (folder.startsWith(".agents/skills/")) return 2;
    if (folder.startsWith(".claude/skills/")) return 3;
    return 4;
  }
  return rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0);
}
export function omitCopies<
  T extends { name: string; folder: string; notes?: string[] },
>(rows: T[], valid: (row: T) => boolean, relative: (folder: string) => string) {
  const kept = new Map<string, T>();
  for (const row of rows
    .filter(valid)
    .sort((a, b) => folderOrder(relative(a.folder), relative(b.folder)))) {
    const first = kept.get(row.name);
    if (first)
      (first.notes ??= []).push("Skipped copy at " + (row.folder || "."));
    else kept.set(row.name, row);
  }
  return rows.filter((row) => !valid(row) || kept.get(row.name) === row);
}
