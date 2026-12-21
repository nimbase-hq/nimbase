import {
  megabyte,
  limitMessage,
  fileText,
  environmentFile,
  fileLimits,
} from "../../shared/file-limits";
import {
  omitCopies,
  join,
  repoShape,
  skillDocument,
} from "../../shared/repo-shape";

export type ArchiveSkill = {
  folder: string;
  name: string;
  files: { path: string; executable?: boolean; content: string }[];
  attachments?: { path: string; executable?: boolean; bytes: Uint8Array }[];
  status: "New" | "Invalid" | "Name taken" | "Imported" | "Failed";
  reason?: string;
  notes?: string[];
  checked: boolean;
};

export async function readArchive(
  file: File,
  visible: readonly string[],
  limits = fileLimits,
) {
  const limit = limits.total + megabyte;
  if (file.size > limit)
    throw new Error("Keep the archive within " + limit / megabyte + " MB.");
  const [{ unzipSync }, { importDocument }, { pluginNeedsFile }, { zipModes }] =
    await Promise.all([
      import("fflate"),
      import("../../shared/skill-document"),
      import("../../shared/import-needs"),
      import("../../shared/zip-modes"),
    ]);
  let unpacked = 0,
    count = 0;
  const input = new Uint8Array(await file.arrayBuffer());
  const archive = unzipSync(input, {
    filter(entry) {
      if (++count > 10000)
        throw new Error("Use at most 10,000 archive entries.");
      const parts = entry.name.split("/");
      if (
        entry.name.endsWith("/") ||
        environmentFile(entry.name) ||
        parts.includes(".git") ||
        parts.includes("__MACOSX") ||
        parts.at(-1)?.startsWith("._") ||
        parts.at(-1) === ".DS_Store"
      )
        return false;
      unpacked +=
        entry.compression === 0
          ? Math.max(entry.size, entry.originalSize)
          : entry.originalSize;
      if (unpacked > limit)
        throw new Error(
          "Keep the unpacked archive within " + limit / megabyte + " MB.",
        );
      return true;
    },
  });
  const modes = zipModes(input);
  const entries = Object.keys(archive).map((path) => ({ path }));
  let root = "";
  for (const segment of (entries[0]?.path ?? "").split("/").slice(0, -1)) {
    const candidate = join(root, segment);
    if (!entries.every((e) => e.path.startsWith(candidate + "/"))) break;
    root = candidate;
  }
  const shapeAt = (folder: string) =>
    repoShape(
      entries.filter((e) => !folder || e.path.startsWith(folder + "/")),
      folder,
      (p) => p,
      (e) => archive[e.path],
    );
  const shape = await shapeAt(root);
  const parts = shape.plugins
    ? await Promise.all(
        shape.plugins
          .filter((p) => p.folder)
          .map((p) => p.rootPlugin?.() ?? shapeAt(p.folder)),
      )
    : [shape];
  const inheritedByFolder = new Map<string, { name: string; mcp: string }[]>();
  const folders = new Set<string>();

  for (const part of parts) {
    const needs = await part.readPluginNeeds?.();
    for (const { path } of part.entries) {
      if (!skillDocument(path)) continue;
      const folder = path.slice(0, -8);
      folders.add(folder);

      if (needs?.length) inheritedByFolder.set(folder, needs);
    }
  }
  if (!folders.size) throw new Error("No SKILL.md found in this archive.");
  const groups = new Map<string, [string, Uint8Array][]>();
  for (const [path, bytes] of Object.entries(archive)) {
    let prefix = "";
    let folder: string | undefined;
    for (const part of path.split("/")) {
      if (folders.has(prefix)) {
        folder = prefix;
      }
      prefix += part + "/";
    }
    if (folder !== undefined) {
      const entries = groups.get(folder) ?? [];
      entries.push([path.slice(folder.length), bytes]);
      groups.set(folder, entries);
    }
  }
  const rows = Array.from(groups, ([folder, entries]): ArchiveSkill => {
    const basename = folder.split("/").at(-2);
    const row: ArchiveSkill = {
      folder,
      name: basename || "SKILL.md",
      files: [],
      checked: false,
      status: "Invalid",
    };
    try {
      let total = 0;
      for (const [path, bytes] of entries) {
        total += bytes.length;
        if (total > limits.total)
          throw new Error(limitMessage("total", limits));
        if (row.files.length + (row.attachments?.length ?? 0) >= limits.files)
          throw new Error(limitMessage("files", limits));
        if (bytes.length > limits.attachment)
          throw new Error(limitMessage("attachment", limits));
        const executable = modes.get(folder + path);
        const content = fileText(bytes);
        if (content === undefined)
          (row.attachments ??= []).push({ path, bytes, executable });
        else row.files.push({ path, content, executable });
      }
      const inherited = pluginNeedsFile(
        row.files,
        inheritedByFolder.get(folder),
      );
      if (inherited) {
        if (row.files.length + (row.attachments?.length ?? 0) >= limits.files)
          throw new Error(limitMessage("files", limits));
        if (
          total + new TextEncoder().encode(inherited.content).length >
          limits.total
        )
          throw new Error(limitMessage("total", limits));
        row.files.push(inherited);
      }
      const fields = importDocument(
        row.files,
        basename ?? "",
        file.name.replace(/\.zip$/i, ""),
      );
      row.name = fields.name;
      row.notes = fields.notes;
      row.status = visible.includes(row.name) ? "Name taken" : "New";
      row.checked = row.status === "New";
    } catch (error) {
      row.reason = (error as Error).message;
    }
    return row;
  });
  return omitCopies(
    rows,
    (row) => row.status !== "Invalid",
    (p) => p.slice(root ? root.length + 1 : 0).replace(/\/$/, ""),
  ).sort((a, b) => a.name.localeCompare(b.name));
}
