export const skillDocument = (path: string) =>
  path.split("/").at(-1) === "SKILL.md" &&
  !path.split("/").some((s) => s === "node_modules" || s === ".git");
function paths(value: unknown): string[] {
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
  entries: T[],
  folder: string,
  link: (folder: string) => string,
  read: (entry: T) => Uint8Array | Promise<Uint8Array>,
  selectedFolders?: Set<string>,
) {
  const files = new Map(entries.map((e) => [e.path, e]));
  async function manifests(root: string, filename: string) {
    const results: Record<string, unknown>[] = [];
    for (const dir of [
      ".claude-plugin",
      ".cursor-plugin",
      ".codex-plugin",
      "",
      ...(filename === "marketplace.json" ? [".agents/plugins"] : []),
    ]) {
      const entry = files.get(join(root, dir, filename));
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
    return options.find((m) => paths(m.skills).length) ?? options[0];
  }
  const docs = entries.filter((e) => skillDocument(e.path));
  function roots(
    root: string,
    manifest: Record<string, unknown>,
    field: string,
  ) {
    const declared = paths(manifest[field]);
    return (declared.length ? declared : [field]).map((p) => join(root, p));
  }
  if (docs.some((e) => e.path === join(folder, "SKILL.md"))) {
    const nested = new Set(
      docs.map((e) => e.path.split("/").slice(0, -1).join("/")),
    );
    nested.delete(folder);
    return {
      kind: "Skill" as const,
      entries: entries.filter((e) => {
        const parents = e.path.split("/");
        parents.pop();
        while (parents.length) {
          if (nested.has(parents.join("/"))) return false;
          parents.pop();
        }
        return true;
      }),
    };
  }
  const manifest = await pluginAt(folder);
  if (manifest) {
    const included = roots(folder, manifest, "skills");
    const selected = (e: T) => included.some((root) => inside(e.path, root));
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
      entries: entries.filter(selected),
      readPluginNeeds: async () => {
        async function servers(path: string) {
          const entry = files.get(join(folder, path));
          if (!entry) return;
          try {
            return JSON.parse(new TextDecoder().decode(await read(entry)))
              ?.mcpServers;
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
          path?.endsWith(".json") ? await servers(path) : declared,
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
            const mcp = url || (command && [command, ...args].join(" "));
            if (mcp)
              needs.set(name.toLowerCase(), { name, mcp: mcp.slice(0, 300) });
            if (needs.size === 20) return [...needs.values()];
          }
        }
        return [...needs.values()];
      },
      plugin: {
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
  if (markets.length) {
    const seen = new Set<string>();
    const plugins = [];
    for (const market of markets) {
      const base = paths(
        (market.metadata as { pluginRoot?: unknown } | null)?.pluginRoot ?? ".",
      )[0];
      for (const item of Array.isArray(market.plugins) ? market.plugins : []) {
        if (!item || typeof item.name !== "string" || seen.has(item.name))
          continue;
        seen.add(item.name);
        const path = paths(
          typeof item.source === "string"
            ? item.source
            : item.source?.source === "local" ||
                (item.source?.source === undefined &&
                  !item.source?.url &&
                  !item.source?.repo)
              ? item.source?.path
              : undefined,
        )[0];
        const root = join(folder, base ?? "", path ?? "");
        const local =
          base !== undefined && path !== undefined && root !== folder;
        if (selectedFolders && !selectedFolders.has(root)) continue;
        const manifest = local ? await pluginAt(root) : undefined;
        const included = manifest ? roots(root, manifest, "skills") : [root];
        const skillCount = local
          ? docs.filter((e) => included.some((r) => inside(e.path, r))).length
          : 0;
        if (local && !skillCount && !selectedFolders?.has(root)) continue;
        plugins.push({
          name: item.name as string,
          description:
            string(item.description) ?? string(manifest?.description) ?? "",
          folder: local ? root : "",
          skillCount,
          url: local ? link(root) : "",
          reason: local ? undefined : "In another repo",
        });
      }
    }

    return { kind: "Marketplace" as const, entries: [], plugins };
  }
  return { kind: "Folder of skills" as const, entries };
}
