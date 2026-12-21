# Detect local agents
```
$ nimbase agents
No coding agents detected.
Also work through ~/.agents/skills, not detected: goose, Zed, Warp.
```
```setup
agent .cline
agent .kiro
agent .hermes
```
```
$ nimbase agents
Cline: linked into ~/.cline/skills (Cline does not say whether it follows links)
Kiro: linked into ~/.kiro/skills (Kiro does not say whether it follows links). Shared folders require Kiro CLI 3.7.1 or later.
Hermes: linked into ~/.hermes/skills (Hermes does not say whether it follows links). If skills.external_dirs already includes ~/.agents/skills, Hermes sees each skill twice and ignores one copy.
Also work through ~/.agents/skills, not detected: goose, Zed, Warp.
```
```
$ nimbase agents --json
{"ok":true,"data":[{"id":"cline","name":"Cline","access":"linked into ~/.cline/skills (Cline does not say whether it follows links)"},{"id":"kiro","name":"Kiro","access":"linked into ~/.kiro/skills (Kiro does not say whether it follows links)","note":"Shared folders require Kiro CLI 3.7.1 or later."},{"id":"hermes","name":"Hermes","access":"linked into ~/.hermes/skills (Hermes does not say whether it follows links)","note":"If skills.external_dirs already includes ~/.agents/skills, Hermes sees each skill twice and ignores one copy."}]}
```
