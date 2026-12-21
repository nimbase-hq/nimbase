import { merge } from "node-diff3";
import type { Attachment } from "../skills.js";
type Files = { path: string; executable?: boolean; content: string }[];
type RepoFile = Files[number] | Attachment;
export type Copy = RepoFile[];
export function withoutEnding(content: string) {
  return content.endsWith("\n") ? content.slice(0, -1) : content;
}
export function fileKey(f: RepoFile | undefined) {
  return !f
    ? undefined
    : "hash" in f
      ? "binary:" + f.hash
      : "text:" + withoutEnding(f.content);
}
export function sameCopy(a: RepoFile[], b: RepoFile[]) {
  return (
    a.length === b.length &&
    a.every((f) => {
      const other = b.find((g) => g.path === f.path);
      return (
        fileKey(f) === fileKey(other) && !!f.executable === !!other?.executable
      );
    })
  );
}
export function mergeCopy(
  base: RepoFile[],
  theirs: RepoFile[],
  ours: RepoFile[],
  labels: { remote: string; nimbase: string },
) {
  const opaque = new Set(
    [...base, ...ours, ...theirs].filter((f) => "hash" in f).map((f) => f.path),
  );
  const text = (list: RepoFile[]) =>
    list.filter((f) => "content" in f).filter((f) => !opaque.has(f.path));
  const merged = mergeFiles(
    text(base),
    text(ours),
    text(theirs),
    labels.remote,
    labels.nimbase,
  );
  const files: RepoFile[] = [...merged.files];
  const paths = merged.paths;
  for (const path of opaque) {
    const before = base.find((f) => f.path === path),
      local = ours.find((f) => f.path === path),
      remote = theirs.find((f) => f.path === path);
    const changed = fileKey(local) !== fileKey(before);
    const overlap =
      changed &&
      fileKey(remote) !== fileKey(before) &&
      fileKey(local) !== fileKey(remote);
    if (overlap) paths.push(path);
    const chosen =
      changed && !overlap ? local : (remote ?? (overlap ? local : undefined));
    if (chosen) files.push(chosen);
  }
  for (const original of base) {
    const local = ours.find((f) => f.path === original.path);
    const remote = theirs.find((f) => f.path === original.path);
    const survivor = local ?? remote;
    if (
      (!local || !remote) &&
      survivor &&
      original.executable !== undefined &&
      !!survivor.executable !== !!original.executable &&
      !paths.includes(original.path)
    ) {
      paths.push(original.path);
      files.push(survivor);
    }
  }
  for (const [i, file] of files.entries()) {
    const mode = (copy: Copy) =>
      copy.find((f) => f.path === file.path)?.executable;
    const local = mode(ours),
      remote = mode(theirs);
    const executable = paths.includes(file.path)
      ? local || remote
      : !!local === !!mode(base)
        ? (remote ?? local)
        : (local ?? remote);
    if (executable !== undefined) files[i] = { ...file, executable };
  }
  return { files, conflict: paths.length > 0, paths };
}
function mergeFiles(
  base: Files,
  ours: Files,
  theirs: Files,
  repo: string,
  name: string,
) {
  const files: Files = [];
  const paths: string[] = [];
  for (const path of new Set([...ours, ...theirs].map((f) => f.path))) {
    const at = (list: Files) => list.find((f) => f.path === path)?.content;
    const original = at(ours) ?? at(theirs)!;
    const normalized = (list: Files) => {
      const content = at(list);
      return content === undefined ? undefined : withoutEnding(content);
    };
    const a = normalized(ours),
      o = normalized(base),
      b = normalized(theirs);
    if (
      o !== undefined &&
      a !== b &&
      a !== o &&
      b !== o &&
      (a === undefined || b === undefined)
    ) {
      paths.push(path);
      files.push({ path, content: original });
      continue;
    }
    if (a === o || a === b) {
      if (b !== undefined) files.push({ path, content: at(theirs)! });
      continue;
    }
    if (o === b) {
      if (a !== undefined) files.push({ path, content: at(ours)! });
      continue;
    }
    const lines = (s: string | undefined) =>
      s === undefined ? [] : s.split("\n");
    const result = merge(lines(a), lines(o), lines(b), {
      label: { a: repo, b: name },
    });
    if (result.conflict) paths.push(path);
    files.push({
      path,
      content: result.result.join("\n") + (original.endsWith("\n") ? "\n" : ""),
    });
  }
  return { files, conflict: paths.length > 0, paths };
}
