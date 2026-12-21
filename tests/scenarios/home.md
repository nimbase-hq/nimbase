# Sync a new laptop and publish an edit
```setup
create fern
```
```
$ nimbase sync --yes
new   fern
1 skill synced.
```
```setup
edit fern
```
```
$ nimbase status
Automatic sync: off.
changed here   fern
0 up to date.
changed here: nimbase publish <name>
$ nimbase publish fern --bump minor
Published fern v0.2.0.
$ nimbase status --json
{"ok":true,"data":[{"name":"fern","state":"up to date","local":"0.2.0","team":"0.2.0"}]}
```
