import { createHash } from "node:crypto";
import { SkillError } from "./skills.js";
export const catalogs = [
  ".claude-plugin/marketplace.json",
  ".agents/plugins/marketplace.json",
  ".cursor-plugin/marketplace.json",
];
export function readCatalog(path: string, existing: string | undefined) {
  let value;
  try {
    value = existing === undefined ? { plugins: [] } : JSON.parse(existing);
  } catch {
    throw new SkillError(409, "Invalid marketplace file: " + path);
  }
  if (
    !Array.isArray(value?.plugins) ||
    value.plugins.some(
      (p: { name?: unknown } | null) => typeof p?.name !== "string",
    )
  )
    throw new SkillError(409, "Invalid marketplace file: " + path);
  return value;
}
export function catalog(
  path: string,
  existing: string | undefined,
  workspace: string,
  owned: string[],
  stacks: { name: string; description: string }[],
  updated: Set<string>,
) {
  const codex = path === catalogs[1];
  const value = readCatalog(path, existing);
  const plugins = value.plugins.filter(
    (entry: {
      name: string;
      source?: string | { source?: string; path?: string };
    }) => {
      const source =
        typeof entry.source === "string"
          ? entry.source
          : entry.source?.source === "local"
            ? entry.source.path
            : undefined;
      return (
        !owned.includes(entry.name) || source !== "./plugins/" + entry.name
      );
    },
  );
  for (const { name, description } of stacks) {
    if (plugins.some((p: { name: string }) => p.name === name))
      throw new SkillError(409, "Marketplace entry already exists: " + name);
    const source = "./plugins/" + name;
    const entry = codex
      ? {
          name,
          description,
          source: { source: "local", path: source },
          policy: { installation: "AVAILABLE", authentication: "ON_INSTALL" },
          category: "Productivity",
        }
      : { name, description, source };
    const previous = value.plugins.find(
      (p: { name: string }) => p.name === name,
    );
    if (
      owned.includes(name) &&
      JSON.stringify(previous) !== JSON.stringify(entry)
    )
      updated.add(name);
    plugins.push(entry);
  }
  const slug =
    workspace
      .normalize("NFKD")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "workspace";
  const reserved =
    /claude|anthropic|^(?:constructor|inline|builtin|skills-dir|synced|agent-skills|life-sciences|knowledge-work-plugins|financial-services-plugins|first-party-plugins|healthcare)$/;
  const name = reserved.test(slug)
    ? "workspace-" +
      createHash("sha256").update(workspace).digest("hex").slice(0, 12)
    : slug;
  return (
    JSON.stringify(
      {
        ...value,
        ...(existing === undefined && {
          name,
          ...(codex
            ? { interface: { ...value.interface, displayName: workspace } }
            : { owner: { ...value.owner, name: workspace } }),
        }),
        plugins,
      },
      null,
      2,
    ) + "\n"
  );
}
export function connections(repo: string) {
  return [
    [
      "person",
      "Claude Code",
      "/plugin marketplace add " + repo,
      "https://code.claude.com/docs/en/discover-plugins",
    ],
    [
      "person",
      "Codex",
      "codex plugin marketplace add " + repo,
      "https://developers.openai.com/plugins/build/plugins",
    ],
    [
      "team",
      "Claude",
      "An Owner adds " +
        repo +
        " in Organization settings → Plugins & skills → Marketplaces.",
      "https://support.claude.com/en/articles/13837433-manage-plugins-for-your-organization",
    ],
    [
      "team",
      "ChatGPT",
      "In Admin → Plugins → Add → Import marketplace, enter https://github.com/" +
        repo,
      "https://learn.chatgpt.com/docs/enterprise/plugin-management",
    ],
    [
      "team",
      "Cursor",
      "Import https://github.com/" +
        repo +
        " in Dashboard → Plugins & MCPs → Team Marketplaces.",
      "https://cursor.com/docs/plugins",
    ],
    [
      "person",
      "Copilot",
      "copilot plugin marketplace add " + repo,
      "https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/plugins-finding-installing",
    ],
  ].map(([audience, platform, instruction, docs]) => ({
    audience,
    platform,
    instruction,
    docs,
  }));
}
