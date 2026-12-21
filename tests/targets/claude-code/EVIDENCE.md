| Claim | Exact quote | Source | Date read | Status |
| --- | --- | --- | --- | --- |
| home ~/.claude/skills | Personal \| `~/.claude/skills/<skill-name>/SKILL.md` | https://code.claude.com/docs/en/skills.md | 2026-12-21 | confirmed |
| project .claude/skills | Claude Code loads project skills from `.claude/skills/` in the directory where you start it and in every parent directory up to the repository root | https://code.claude.com/docs/en/skills.md | 2026-12-21 | confirmed |
| sharedHome false | claude-code \| user ~/.claude/skills (CLAUDE_CONFIG_DIR relocates config dir; inferred for skills) \| project .claude/skills \| reads ~/.agents/skills: no (absent from docs, inferred) \| symlinks: yes confirmed \| detect ~/.claude | Research summary for https://code.claude.com/docs/en/skills.md | 2026-12-21 | inferred |
| sharedProject false | claude-code \| user ~/.claude/skills (CLAUDE_CONFIG_DIR relocates config dir; inferred for skills) \| project .claude/skills \| reads ~/.agents/skills: no (absent from docs, inferred) \| symlinks: yes confirmed \| detect ~/.claude | Research summary for https://code.claude.com/docs/en/skills.md | 2026-12-21 | inferred |
| config ~/.claude | Personal \| `~/.claude/skills/<skill-name>/SKILL.md` | https://code.claude.com/docs/en/skills.md | 2026-12-21 | inferred |
| variable CLAUDE_CONFIG_DIR | `CLAUDE_CONFIG_DIR` \| Override the configuration directory (default: `~/.claude`). | https://code.claude.com/docs/en/env-vars.md | 2026-12-21 | confirmed |
| symlinks true | a `<skill-name>` entry in the enterprise, personal, or project location can be a symlink to a directory elsewhere on disk. | https://code.claude.com/docs/en/skills.md | 2026-12-21 | confirmed |
