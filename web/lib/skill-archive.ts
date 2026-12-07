import { createSkill } from "../../shared/skills";

export type ArchiveSkill = {
  folder: string;
  name: string;
  files: { path: string; content: string }[];
  status: "New" | "Invalid" | "Name taken" | "Imported" | "Failed";
  reason?: string;
  skipped: string[];
  checked: boolean;
};

export async function readArchive(file: File, visible: readonly string[]) {
  const limit = 16 * 1048576;
  if (file.size > limit) throw new Error("Keep the archive within 16 MB.");
  const [{ unzipSync }, { parse }] = await Promise.all([
    import("fflate"),
    import("yaml"),
  ]);
  let unpacked = 0,
    count = 0;
  const archive = unzipSync(new Uint8Array(await file.arrayBuffer()), {
    filter(entry) {
      if (++count > 10000)
        throw new Error("Use at most 10,000 archive entries.");
      const parts = entry.name.split("/");
      if (
        entry.name.endsWith("/") ||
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
        throw new Error("Keep the unpacked archive within 16 MB.");
      return true;
    },
  });
  const folders = new Set(
    Object.keys(archive)
      .filter((p) => p === "SKILL.md" || p.endsWith("/SKILL.md"))
      .map((p) => p.slice(0, -8)),
  );
  if (!folders.size) throw new Error("No SKILL.md found in this archive.");
  const groups = new Map<string, [string, Uint8Array][]>();
  for (const [path, bytes] of Object.entries(archive)) {
    let prefix = "";
    for (const part of path.split("/")) {
      if (folders.has(prefix)) {
        const entries = groups.get(prefix) ?? [];
        entries.push([path.slice(prefix.length), bytes]);
        groups.set(prefix, entries);
        break;
      }
      prefix += part + "/";
    }
  }
  return Array.from(groups, ([folder, entries]): ArchiveSkill => {
    const basename = folder.split("/").at(-2);
    const row: ArchiveSkill = {
      folder,
      name: basename || "SKILL.md",
      files: [],
      skipped: [],
      checked: false,
      status: "Invalid",
    };
    try {
      let total = 0;
      for (const [path, bytes] of entries) {
        let content;
        try {
          content = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
          if (content.includes("\0")) throw new Error();
        } catch {
          if (groups.size > 1) throw new Error(path + " is not UTF-8 text.");
          row.skipped.push(folder + path);
          continue;
        }
        total += bytes.length;
        if (bytes.length > 1048576)
          throw new Error("Keep each file within 1 MB.");
        if (total > 4 * 1048576)
          throw new Error("Keep each skill within 4 MB.");
        if (row.files.length >= 200) throw new Error("Use at most 200 files.");
        row.files.push({ path, content });
      }
      const document =
        row.files.find((f) => f.path === "SKILL.md")?.content ?? "";
      const header = /^---\r?\n([\s\S]*?)^---\r?$(?:\n|$)/m.exec(document);
      if (!header || header.index)
        throw new Error("Start SKILL.md with YAML front matter.");
      if (new TextEncoder().encode(header[1]).length > 8192)
        throw new Error("Keep front matter within 8 KB.");
      const fields = createSkill
        .pick({ name: true, description: true })
        .safeParse(parse(header[1]));
      if (!fields.success) throw new Error(fields.error.issues[0].message);
      if (groups.size > 1 && basename !== fields.data.name)
        throw new Error("The name must match its folder.");
      row.name = fields.data.name;
      row.status = visible.includes(row.name) ? "Name taken" : "New";
      row.checked = row.status === "New";
    } catch (error) {
      row.reason = (error as Error).message;
    }
    return row;
  }).sort((a, b) => a.name.localeCompare(b.name));
}
