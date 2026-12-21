| Claim | Exact quote | Source | Date read | Status |
| --- | --- | --- | --- | --- |
| home ~/.hermes/skills | All skills live in **`~/.hermes/skills/`** | https://hermes-agent.nousresearch.com/docs/user-guide/features/skills.md | 2026-12-21 | confirmed |
| home ~/.agents/skills | a shared `~/.agents/skills/` directory used by multiple AI tools — you can tell Hermes to scan those directories too. Add `external_dirs` | https://hermes-agent.nousresearch.com/docs/user-guide/features/skills.md | 2026-12-21 | confirmed |
| project .hermes/skills | project .hermes/skills and .agents/skills | Research summary for https://hermes-agent.nousresearch.com/docs/user-guide/features/skills.md | 2026-12-21 | inferred |
| project .agents/skills | `<project-root>/.agents/skills/` # cross-tool convention | https://hermes-agent.nousresearch.com/docs/user-guide/features/skills.md | 2026-12-21 | confirmed |
| sharedHome false | a shared `~/.agents/skills/` directory used by multiple AI tools — you can tell Hermes to scan those directories too. Add `external_dirs` | https://hermes-agent.nousresearch.com/docs/user-guide/features/skills.md | 2026-12-21 | confirmed |
| sharedProject true | `<project-root>/.agents/skills/` # cross-tool convention | https://hermes-agent.nousresearch.com/docs/user-guide/features/skills.md | 2026-12-21 | confirmed |
| config ~/.hermes | All skills live in **`~/.hermes/skills/`** | https://hermes-agent.nousresearch.com/docs/user-guide/features/skills.md | 2026-12-21 | inferred |
| variable HERMES_HOME | user ~/.hermes/skills (HERMES_HOME inferred); ~/.agents/skills only if added to skills.external_dirs | Research summary for https://hermes-agent.nousresearch.com/docs/user-guide/features/skills.md | 2026-12-21 | inferred |
| symlinks assumed | symlinks not documented | Research summary for https://hermes-agent.nousresearch.com/docs/user-guide/features/skills.md | 2026-12-21 | assumed |
| note If skills.external_dirs already includes ~/.agents/skills, Hermes sees each skill twice and ignores one copy. | If the same skill name exists in more than one directory, the higher-precedence directory wins everywhere | https://hermes-agent.nousresearch.com/docs/user-guide/features/skills.md | 2026-12-21 | confirmed |
