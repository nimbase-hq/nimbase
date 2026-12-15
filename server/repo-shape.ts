import { ignoredSkillFile } from "./uploads.js";
import { SkillError } from "./skills.js";
export { join, repoShape, skillDocument } from "../shared/repo-shape.js";
export function groupSkills<T extends { path: string; type: string }>(
  tree: T[],
  included?: Set<string>,
) {
  const entries = tree.filter(
    (e) => !e.path.split("/").some((s) => s === "node_modules" || s === ".git"),
  );
  const folders = entries
    .filter((e) => e.type === "blob" && e.path.split("/").at(-1) === "SKILL.md")
    .map((e) => e.path.split("/").slice(0, -1).join("/"))
    .sort();
  if ((included?.size ?? folders.length) > 200)
    throw new SkillError(400, "Use at most 200 skill folders.");
  const grouped = new Map(folders.map((folder) => [folder, [] as T[]]));
  for (const entry of entries) {
    if (entry.type !== "blob" || ignoredSkillFile(entry.path)) continue;
    const segments = entry.path.split("/");
    segments.pop();
    while (true) {
      const files = grouped.get(segments.join("/"));
      if (files) {
        if (!included || included.has(segments.join("/"))) files.push(entry);
        break;
      }
      if (!segments.length) break;
      segments.pop();
    }
  }
  return grouped;
}
