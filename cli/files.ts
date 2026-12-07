import * as fs from "node:fs/promises";
import { dirname, join, win32 } from "node:path";
import { createHash, randomUUID } from "node:crypto";
export type File = { path: string; content: string };
export async function stat(path: string) {
  try {
    return await fs.lstat(path);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
}
export async function directory(path: string) {
  const s = await stat(path);
  if (!s) await fs.mkdir(path, { mode: 0o700 });
  else if (!s.isDirectory())
    throw new Error("Expected a real directory at " + path);
}
export function name(value: string) {
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(value))
    throw new Error("Invalid skill name.");
  return value;
}
export async function readFiles(root: string, limited = false) {
  const files: File[] = [];
  let total = 0;
  async function walk(prefix: string) {
    if (!(await stat(join(root, prefix)))?.isDirectory())
      throw new Error("Expected a real skill folder.");
    for (const item of await fs.readdir(join(root, prefix), {
      withFileTypes: true,
    })) {
      if (item.isFile() && item.name === ".DS_Store") continue;
      const path = prefix + item.name;
      if (item.isDirectory()) await walk(path + "/");
      else if (item.isFile()) {
        if (limited) {
          if (files.length >= 200) throw new Error("Use at most 200 files.");
          const size = (await fs.stat(join(root, path))).size;
          total += size;
          if (size > 1024 * 1024)
            throw new Error("Keep each file within 1 MB.");
          if (total > 4 * 1024 * 1024)
            throw new Error("Keep each version within 4 MB.");
        }
        const bytes = await fs.readFile(join(root, path));
        let content: string;
        try {
          content = new TextDecoder("utf-8", {
            fatal: true,
            ignoreBOM: true,
          }).decode(bytes);
        } catch {
          throw new Error(path + " is not valid UTF-8 text.");
        }
        if (limited && content.includes("\0"))
          throw new Error(path + " contains null characters.");
        files.push({ path, content });
      } else throw new Error("Unsupported file: " + path);
    }
  }
  await walk("");
  return files;
}
export function hash(files: File[]) {
  return createHash("sha256")
    .update(
      JSON.stringify(
        files
          .map((f) => [f.path, f.content])
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
      ),
    )
    .digest("hex");
}
export async function current(root: string, alias = false) {
  try {
    return hash(await readFiles(alias ? await fs.realpath(root) : root));
  } catch {
    return null;
  }
}
export async function writeFolder(root: string, files: File[]) {
  for (const { path, content } of files) {
    if (
      win32.isAbsolute(path) ||
      path.includes("\\") ||
      /^[A-Za-z]:/.test(path) ||
      path.split("/").some((p) => !p || p === "." || p === "..")
    )
      throw new Error("Unsafe skill file path: " + path);
    const target = join(root, path);
    await fs.mkdir(dirname(target), { recursive: true });
    await fs.writeFile(target, content, { flag: "wx" });
  }
}
export async function save(path: string, data: unknown) {
  const temp = path + "." + randomUUID();
  await fs.writeFile(temp, JSON.stringify(data), { mode: 0o600, flag: "wx" });
  await fs.rename(temp, path);
}

export function validateImportName(n: string, files: File[]) {
  const content = files.find((f) => f.path === "SKILL.md")?.content;
  const header =
    content && /^---\r?\n([\s\S]*?)^---\r?$(?:\n|$)/m.exec(content);
  if (!header || header.index !== 0)
    throw new Error("Start SKILL.md with YAML front matter.");
  if (Buffer.byteLength(header[1]) > 8192)
    throw new Error("Keep front matter within 8 KB.");
  const field =
    /^(?:name|'name'|"name"):[ \t]+(?:'([^']*)'|"([^"]*)"|([^#\r\n]*?))[ \t]*(?:[ \t]+#.*)?\r?$/m.exec(
      header[1],
    );
  const found = field?.[1] ?? field?.[2] ?? field?.[3];
  if (!found) throw new Error("Include a name in SKILL.md front matter.");
  if (found !== n) throw new Error("SKILL.md names " + found + ".");
}
