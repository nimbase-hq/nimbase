# nimbase

Keep your team's agent skills in step on your laptop.

[Nimbase](https://skills.nimbase.ai) is a registry for a team's agent skills. Agents that connect over MCP need nothing installed. This CLI syncs skills for coding agents that read local files.

Reads the shared folder: Codex, Cursor, GitHub Copilot, Gemini CLI, OpenCode, Antigravity, Devin Desktop, Roo Code, Amp, goose, Zed, Qwen Code, Pi, Grok, Droid, Warp.

Linked: Claude Code, Cline, Kiro, Hermes.

Cline, Kiro and Hermes do not document whether they follow skill links. Nimbase creates the links, but discovery by these agents is untested. Kiro CLI reads the shared folder starting with 3.7.1. Hermes can also read it through `skills.external_dirs`. Run `nimbase agents` to see which agents the CLI detects.

## Install

Needs Node 22.

```bash
npm install -g nimbase
```

## Use

```bash
nimbase login
nimbase sync
```

`login` opens your browser to sign in. `sync` shows what will change, waits for Enter, then writes your team's skills to `~/.agents/skills` and links them into the skills folders for Claude Code, Cline, Kiro and Hermes when installed. It never overwrites a local edit.

Append `--json` for machine output: `{"ok":true,"data":...}` or `{"ok":false,"error":{"code":...,"message":...}}`. Run `nimbase --map --help` for machine-output help. The package includes the contract in `cli/schema.json`. Exit 0 means success, 1 means failure, and 3 means changes found or an unsatisfied frozen install.

Use `--yes` to apply changes without prompting. Applying changes with `sync --json` or `import --json` requires `--yes`. Use `--url` to select the registry address. `login --json` only reports the session. When signed out or offline, `sync --quiet --json` reports `ok:false` and exits 0.

| Command | Purpose | Exit |
| --- | --- | --- |
| `nimbase login [--url <address>]` | Sign in or report the current session | 0, 1 |
| `nimbase logout` | Sign out | 0, 1 |
| `nimbase agents` | List detected coding agents | 0, 1 |
| `nimbase status` | Compare local and team skills | 0, 1 |
| `nimbase sync [--yes] [--quiet]` | Sync local files | 0, 1 |
| `nimbase auto-sync [--off]` | Configure automatic sync | 0, 1 |
| `nimbase import [--dry-run] [--yes] [--only <names>]` | Import local skills | 0, 1 |
| `nimbase publish <name> [-m <message>] [--bump <level>] [--force]` | Publish a version | 0, 1 |
| `nimbase commands` | List connector commands | 0, 1 |
| `nimbase <command> [--flag value]` | Run a connector tool. Bare `--json` requests machine output. `--json <object>` supplies tool input. | 0, 1 |
| `nimbase add <names> [--stack <stack>] [--target <dir> | --agent <id>]` | Add project dependencies | 0, 1 |
| `nimbase install [--frozen] [--force]` | Install project dependencies | 0, 1, 3 |
| `nimbase outdated` | Find newer project versions | 0, 1, 3 |
| `nimbase update [names] [--force]` | Update floating versions | 0, 1 |
| `nimbase remove <names> [--force]` | Remove dependencies | 0, 1 |
| `nimbase --map [json]` | Show the command tree | 0, 1 |
| `nimbase --help` | Show usage | 0 |
| `nimbase --version` | Show the CLI version | 0 |

Automatic sync adds a session-start hook to installed coding agents and never overwrites a local edit. Turn it off with `nimbase auto-sync --off`.

Import scans the user-level skills folders for Agents, Claude, Codex and Cursor. It creates private skills and adopts identical registry copies in place. Use `--only <name,name>` to select skills. Identical copies in `~/.agents/skills` and `~/.claude/skills` become links to one folder.

`publish` stops if the team's copy changed since your last sync. Add `--force` to send it anyway.

## Project skills

Run `nimbase add <name>[@<version>]` or `nimbase add --stack <stack>`. Repeat `--target <dir>` to add installation folders. Commit `nimbase.json` and `nimbase.lock`. Use `nimbase install --frozen` on a signed-in laptop to install the locked versions. For CI, create a read-only access token in Settings, set `NIMBASE_TOKEN` to its value and run `nimbase install --frozen`. Run `nimbase outdated` to check for updates, `nimbase update` to advance floating versions and `nimbase remove <name>` to remove a skill.

## Connector commands

Every connector tool is also a command. Run `nimbase commands` to list them. Use `@file` to read a value from disk.

```bash
nimbase find-skills --query release
nimbase save-skill --name release-notes --description "Write release notes" --instructions @notes.md --message "Add guide"
```

## Licence

[AGPL-3.0](https://github.com/nimbase-hq/nimbase/blob/main/LICENSE). Source at [github.com/nimbase-hq/nimbase](https://github.com/nimbase-hq/nimbase).
