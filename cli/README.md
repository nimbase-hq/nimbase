# nimbase

Keep your team's agent skills in step on your laptop.

[Nimbase](https://skills.nimbase.ai) is a registry for a team's agent skills. Agents that connect over MCP need nothing installed. This CLI is for coding agents that read skills as files: Claude Code, Codex and Cursor.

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

`login` opens your browser to sign in. `sync` shows what will change, waits for Enter, then writes your team's skills to `~/.agents/skills` and links them into `~/.claude/skills`. It never overwrites a local edit.

| Command                               | What it does                                      |
| ------------------------------------- | ------------------------------------------------- |
| `nimbase login [--url <address>]`     | Sign in. Use `--url` for a server you run.        |
| `nimbase logout`                      | Sign out on this laptop.                          |
| `nimbase status`                      | Show what differs between the laptop and the team |
| `nimbase sync [--yes] [--quiet]`      | Bring the laptop in step. `--yes` skips the wait. |
| `nimbase auto-sync [--off]`           | Toggle automatic updates.                         |
| `nimbase import [--dry-run] [--yes]`  | Import local skill folders.                       |
| `nimbase publish <name> [-m <text>]`  | Send a local skill up as a new version.           |

Automatic sync adds a session-start hook to installed coding agents and never overwrites a local edit. Turn it off with `nimbase auto-sync --off`.

Import scans the user-level skills folders for Agents, Claude, Codex and Cursor. It creates private skills and adopts identical registry copies in place. Use `--only <name,name>` to select skills. Identical copies in `~/.agents/skills` and `~/.claude/skills` become links to one folder.

`publish` stops if the team's copy changed since your last sync. Add `--force` to send it anyway.

## Project skills

Run `nimbase add <name>[@<version>]` or `nimbase add --stack <stack>`. Repeat `--target <dir>` to add installation folders. Commit `nimbase.json` and `nimbase.lock`. Use `nimbase install --frozen` on a signed-in laptop to install the locked versions. Run `nimbase outdated` to check for updates, `nimbase update` to advance floating versions and `nimbase remove <name>` to remove a skill.

## Connector commands

Every connector tool is also a command. Run `nimbase commands` to list them. Use `@file` to read a value from disk.

```bash
nimbase find-skills --query release
nimbase save-skill --name release-notes --description "Write release notes" --instructions @notes.md --message "Add guide"
```

## Licence

[AGPL-3.0](https://github.com/nimbase-hq/nimbase/blob/main/LICENSE). Source at [github.com/nimbase-hq/nimbase](https://github.com/nimbase-hq/nimbase).
