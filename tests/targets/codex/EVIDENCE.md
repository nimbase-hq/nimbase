| Claim | Exact quote | Source | Date read | Status |
| --- | --- | --- | --- | --- |
| home ~/.agents/skills | `USER` \| `$HOME/.agents/skills` | https://learn.chatgpt.com/docs/build-skills.md | 2026-12-21 | confirmed |
| home $CODEX_HOME/skills | Deprecated user skills location (`$CODEX_HOME/skills`), kept for backward compatibility. | openai/codex codex-rs/ext/skills/src/host_roots.rs commit 6d5485746bb95778e985fd7045971805cf0fa73e | 2026-12-21 | confirmed |
| project .agents/skills | For repositories, Codex scans `.agents/skills` in every directory from your current working directory up to the repository root. | https://learn.chatgpt.com/docs/build-skills.md | 2026-12-21 | confirmed |
| sharedHome true | `USER` \| `$HOME/.agents/skills` | https://learn.chatgpt.com/docs/build-skills.md | 2026-12-21 | confirmed |
| sharedProject true | For repositories, Codex scans `.agents/skills` in every directory from your current working directory up to the repository root. | https://learn.chatgpt.com/docs/build-skills.md | 2026-12-21 | confirmed |
| config ~/.codex | detect ~/.codex or $CODEX_HOME | Research summary for https://learn.chatgpt.com/docs/build-skills.md | 2026-12-21 | inferred |
| variable CODEX_HOME | Deprecated user skills location (`$CODEX_HOME/skills`), kept for backward compatibility. | openai/codex codex-rs/ext/skills/src/host_roots.rs commit 6d5485746bb95778e985fd7045971805cf0fa73e | 2026-12-21 | confirmed |
| symlinks true | Codex supports symlinked skill folders and follows the symlink target when scanning these locations. | https://learn.chatgpt.com/docs/build-skills.md | 2026-12-21 | confirmed |
