<p align="center">
  <a href="https://nimbase.ai">
    <img src="web/public/mark.svg" width="72" height="72" alt="Nimbase logo" />
  </a>
</p>

<h1 align="center">Nimbase</h1>

<p align="center">The open-source registry for your team's agent skills.</p>

<p align="center">
  <a href="https://skills.nimbase.ai"><strong>Hosted app</strong></a> ·
  <a href="https://nimbase.ai">Website</a> ·
  <a href="#run-your-own">Run your own</a> ·
  <a href="CONTRIBUTING.md">Contributing</a>
</p>

<p align="center">
  <a href="https://github.com/nimbase-hq/nimbase/actions/workflows/ci.yml"><img src="https://github.com/nimbase-hq/nimbase/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/licence-AGPL--3.0-0f1319" alt="Licence: AGPL-3.0" /></a>
  <a href="CONTRIBUTING.md"><img src="https://img.shields.io/badge/PRs-welcome-0f1319" alt="Pull requests welcome" /></a>
</p>

<p align="center">
  <a href="https://skills.nimbase.ai">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset=".github/assets/history-dark.png" />
      <img src=".github/assets/history-light.png" width="100%" alt="The history of a code-review skill in Nimbase: six versions, each with its author, next to a diff of what the newest one changed" />
    </picture>
  </a>
</p>

Save a skill once and share it with your team. Every teammate's agent can then find and use it: Claude Code, Claude, ChatGPT, Codex, Cursor or any other MCP client. Each change is a numbered version with an author, so you can see what changed and go back.

## What you get

- **One home for skills.** A skill lives in Nimbase or in a GitHub repo you connect.
- **Stacks in repos.** Admins can send shared skills to repos through pull requests and keep each repo’s edits.
- **Every agent.** One MCP connector serves coding agents and chat apps. Agents look for a team skill before they start a task.
- **No install step.** Once a skill is shared with you, your connected agents can use it.
- **History.** Every save is a numbered version with its author, a person or their agent, and a diff. Undo or restore any of them.
- **Sharing.** Share with a person, a team or the whole workspace, to use or to edit. A link covers people outside.
- **Stacks.** Put skills in an ordered list and share them in one step.
- **GitHub.** Sync skills from a repo on every push, or import one from any public repo.
- **Your own models.** The server makes no model calls. All AI work runs on your agent.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/skills-dark.png" />
    <img src=".github/assets/skills-light.png" width="100%" alt="The skills list in Nimbase: each skill with its description, who it is shared with, its version and its last change" />
  </picture>
</p>

## Works with your agents

| Agent                    | How it connects                                                                      |
| ------------------------ | ------------------------------------------------------------------------------------ |
| Claude Code              | `claude mcp add --scope user --transport http nimbase https://skills.nimbase.ai/mcp` |
| Claude, web and desktop  | **Add to Claude** in the app                                                         |
| ChatGPT                  | A custom MCP server, with the steps in the app                                       |
| Codex                    | `codex mcp add nimbase --url https://skills.nimbase.ai/mcp`                          |
| Cursor                   | **Add to Cursor** in the app                                                         |
| Any other MCP client     | `https://skills.nimbase.ai/mcp` as a remote MCP server                               |

Claude Code, Codex and Cursor can also install the [plugin](plugins/nimbase).

## Get started

1. Sign in at [skills.nimbase.ai](https://skills.nimbase.ai) and name your workspace.
2. Connect an agent. The app has a step for each one.
3. Ask your agent to save a skill and share it with your team.
4. Invite your team.

## Run your own

Start Nimbase and Postgres with Docker Compose. From a fresh clone, generate a sign-in secret with OpenSSL and start the app:

```bash
git clone https://github.com/nimbase-hq/nimbase
cd nimbase
echo "BETTER_AUTH_SECRET=$(openssl rand -hex 32)" > .env
docker compose up
```

Open [localhost:4000](http://localhost:4000) and enter your email. Until you configure email delivery, the sign-in link appears in the Compose logs. See the [environment settings](.env.example) to configure your instance.

## Contributing

<details>
<summary><strong>Set up a development checkout</strong></summary>

With Node.js 22 installed, run these commands from the repository root:

```bash
corepack pnpm install
NIMBASE_AUTH_DISABLED=true corepack pnpm dev
```

Open [localhost:5173](http://localhost:5173). The development app signs you in as a sample user.

Before opening a pull request, run the formatter check, linter, type checker, tests and builds:

```bash
corepack pnpm check
```

</details>

Read the [contributing guide](CONTRIBUTING.md) before opening a pull request. On your first one, the bot will ask you to sign the [contributor agreement](CLA.md). To report a vulnerability privately, use the [security policy](SECURITY.md).

[Product decisions](DECISIONS.md) · [Roadmap](ROADMAP.md) · [Design guidelines](DESIGN.md) · [AGPL-3.0 licence](LICENSE)
