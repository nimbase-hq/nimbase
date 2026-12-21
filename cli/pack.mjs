import {
  cpSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";

const root = JSON.parse(readFileSync("package.json", "utf8"));
rmSync("dist/npm", { recursive: true, force: true });
mkdirSync("dist/npm/cli", { recursive: true });
for (const file of readdirSync("dist/cli"))
  if (file.endsWith(".js")) cpSync("dist/cli/" + file, "dist/npm/cli/" + file);
mkdirSync("dist/npm/shared", { recursive: true });
for (const file of [
  "file-transfer.js",
  "file-limits.js",
  "skills.js",
  "skill-document.js",
])
  cpSync("dist/shared/" + file, "dist/npm/shared/" + file);
cpSync("dist/shared/sync", "dist/npm/shared/sync", { recursive: true });
cpSync("tests/schemas/cli.schema.json", "dist/npm/cli/schema.json");
cpSync("LICENSE", "dist/npm/LICENSE");
cpSync("cli/README.md", "dist/npm/README.md");
writeFileSync(
  "dist/npm/package.json",
  JSON.stringify(
    {
      name: "nimbase",
      version: root.version,
      description:
        "Keep your team's agent skills in step on your laptop, for Claude Code, Codex and Cursor.",
      license: root.license,
      homepage: "https://skills.nimbase.ai",
      repository: {
        type: "git",
        url: "git+https://github.com/nimbase-hq/nimbase.git",
      },
      bugs: "https://github.com/nimbase-hq/nimbase/issues",
      keywords: ["agent-skills", "claude-code", "codex", "cursor", "mcp"],
      type: "module",
      bin: { nimbase: "cli/index.js" },
      engines: { node: ">=22" },
      dependencies: {
        "node-diff3": root.dependencies["node-diff3"],
        yaml: root.dependencies.yaml,
        zod: root.dependencies.zod,
      },
      files: ["shared", "cli", "LICENSE", "README.md"],
    },
    null,
    2,
  ) + "\n",
);
