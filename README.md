<p align="center">
  <a href="https://nimbase.ai">
    <img src=".github/assets/banner.png" width="100%" alt="Nimbase. Your team’s agent skills in one place." />
  </a>
</p>

<p align="center">
  <a href="https://github.com/nimbase-hq/nimbase/actions/workflows/ci.yml"><img src="https://github.com/nimbase-hq/nimbase/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/licence-AGPL--3.0-0f1319" alt="Licence: AGPL-3.0" /></a>
  <a href="https://skills.nimbase.ai"><img src="https://img.shields.io/badge/open-Nimbase-0288D1" alt="Open Nimbase" /></a>
  <a href="CONTRIBUTING.md"><img src="https://img.shields.io/badge/PRs-welcome-0f1319" alt="Pull requests welcome" /></a>
</p>

**[Nimbase](https://nimbase.ai) is an open-source registry for your team's agent skills.** Save a skill in Claude Code, improve it in Codex and share it with a teammate who uses ChatGPT. Each connected agent can fetch the latest version through MCP.

Say your team keeps catching the same mistake in code review. Add the check to your shared `code-review` skill once. The next time a teammate's agent loads the skill, it gets the new check. You can see who changed it, review the diff and restore an earlier version.

<p align="center">
  <a href="https://skills.nimbase.ai">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset=".github/assets/history-dark.png" />
      <img src=".github/assets/history-light.png" width="100%" alt="The history of a code-review skill in Nimbase: six versions, each with its author, next to a diff of what the newest one changed" />
    </picture>
  </a>
</p>

## Try it with your agent

[Open Nimbase](https://skills.nimbase.ai), name your workspace and connect an agent. Try this prompt in a project you know.

> Save a private skill called code-review. When reviewing a change, find one caller that might break, explain why and suggest a test. Cite the file and line.

Then ask your agent to improve it.

> Update code-review to check whether the suggested test already exists. Show me the diff.

Share the skill with a teammate or connect a second agent. Ask it to use `code-review` on a change and tell you which version it used.

## What you can share

- **Skills.** Write a `SKILL.md` in Nimbase, import one from GitHub or sync a repository on every push.
- **Stacks.** Group skills for a workflow and share them together. Admins can send a stack to multiple repositories through pull requests and preserve local edits.
- **Access.** Give a person, team or workspace permission to use or edit a skill. Create a link to share outside your workspace.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/skills-dark.png" />
    <img src=".github/assets/skills-light.png" width="100%" alt="The skills list in Nimbase: each skill with its description, who it is shared with, its version and its last change" />
  </picture>
</p>

## Connect an agent

Nimbase serves skills through MCP. Your agent runs the instructions using its own model. Nimbase makes no model calls.

| Agent                    | How it connects                                                                      |
| ------------------------ | ------------------------------------------------------------------------------------ |
| Claude Code              | `claude mcp add --scope user --transport http nimbase https://skills.nimbase.ai/mcp` |
| Claude, web and desktop  | **Add to Claude** in the app                                                         |
| ChatGPT                  | A custom MCP server, with the steps in the app                                       |
| Codex                    | `codex mcp add nimbase --url https://skills.nimbase.ai/mcp`                          |
| Cursor                   | **Add to Cursor** in the app                                                         |
| Any other MCP client     | `https://skills.nimbase.ai/mcp` as a remote MCP server                               |

Claude Code, Codex and Cursor can also install the [plugin](plugins/nimbase).

For agents that read local skill folders, the [CLI](cli/README.md) can preview an import and sync skills to your laptop.

## Local development

With Node.js 22 and Corepack installed, run the following commands.

```bash
git clone https://github.com/nimbase-hq/nimbase
cd nimbase
corepack pnpm install
NIMBASE_AUTH_DISABLED=true corepack pnpm dev
```

Open [localhost:5173](http://localhost:5173). The local development session signs you in as a sample user. Without `DATABASE_URL`, Nimbase stores data in embedded Postgres under `.data/pglite`.

<details>
<summary>Run the production build with Docker Compose</summary>

Start Nimbase, Postgres and the skill scanner with Docker Compose. From a fresh clone, generate a sign-in secret with OpenSSL and start the app.

```bash
git clone https://github.com/nimbase-hq/nimbase
cd nimbase
echo "BETTER_AUTH_SECRET=$(openssl rand -hex 32)" > .env
docker compose up
```

Open [localhost:4000](http://localhost:4000) and enter your email. Until you configure email delivery, the sign-in link appears in the Compose logs. See the [environment settings](.env.example) to configure your instance.

</details>

## Explore the code

- [Web app](web/pages) · Edit skills, compare versions and manage stacks.
- [MCP server](server/mcp) and [operations](server/operations) · See how agents find, use and update skills.
- [Skill documents](shared/skill-document.ts) · Read and update `SKILL.md` files.
- [CLI](cli) · Import and sync local skills.
- [Tests](tests) and [agent evaluations](evals) · Check the product and exercise agent workflows.

## Contributing

Read the [contributing guide](CONTRIBUTING.md) and run `corepack pnpm check` before opening a pull request. On your first one, the bot will ask you to sign the [contributor agreement](CLA.md). To report a vulnerability privately, use the [security policy](SECURITY.md).

[Product decisions](DECISIONS.md) · [Roadmap](ROADMAP.md) · [Design guidelines](DESIGN.md) · [AGPL-3.0 licence](LICENSE)
