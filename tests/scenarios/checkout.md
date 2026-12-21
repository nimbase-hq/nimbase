# Install and update a clean checkout
```setup
create fern
```
```
$ nimbase add fern
fern@0.1.0 -> <home>/project/.claude/skills/fern
```
```setup
checkout
```
```
$ nimbase install --frozen
fern@0.1.0 -> <home>/fresh/.claude/skills/fern
```
```setup
revise fern
```
```
$ nimbase outdated
fern outdated 0.1.0 0.1.1
? 3
$ nimbase update --json
{"ok":true,"data":[{"name":"fern","version":"0.1.1","previous":"0.1.0","action":"installed"}]}
```
```file .claude/skills/fern/SKILL.md
---
name: fern
description: Guide
---

Revised
```
