import {
  environmentFile,
  limitMessage,
  fileLimits,
  fileText,
} from "../shared/file-limits.js";
import * as fs from "node:fs/promises";
import { dirname, join, win32 } from "node:path";
import { createHash, randomUUID } from "node:crypto";
export type File = { path: string; executable?: boolean; content: string };
export type LocalFile =
  | File
  | {
      path: string;
      executable?: boolean;
      bytes: Buffer;
      hash: string;
      size: number;
    };
export function textFiles(files: LocalFile[]) {
  return files.filter((f) => "content" in f);
}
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
export async function readFiles(
  root: string,
  limited = false,
  limits = fileLimits,
  reportSkipped?: () => void,
  platform = process.platform,
  includeAll: boolean | "project" = false,
) {
  const files: LocalFile[] = [];
  let total = 0;
  let skippedEnvironment = false;
  async function walk(prefix: string) {
    if (!(await stat(join(root, prefix)))?.isDirectory())
      throw new Error("Expected a real skill folder.");
    for (const item of await fs.readdir(join(root, prefix), {
      withFileTypes: true,
    })) {
      if (!includeAll && environmentFile(item.name)) {
        skippedEnvironment = true;
        continue;
      }
      if (!includeAll && item.isFile() && item.name === ".DS_Store") continue;
      if (
        includeAll === "project" &&
        item.isFile() &&
        ([".DS_Store", "Thumbs.db", "desktop.ini"].includes(item.name) ||
          item.name.startsWith("._"))
      )
        continue;
      const path = prefix + item.name;
      if (item.isDirectory()) await walk(path + "/");
      else if (item.isFile()) {
        const { size, mode } = await fs.stat(join(root, path));
        const executable = platform === "win32" ? undefined : !!(mode & 0o100);
        if (limited) {
          if (files.length >= limits.files)
            throw new Error(limitMessage("files", limits));
          total += size;
          if (size > limits.attachment)
            throw new Error(limitMessage("attachment", limits));
          if (total > limits.total)
            throw new Error(limitMessage("total", limits));
        }
        const bytes = await fs.readFile(join(root, path));
        const content = fileText(bytes);
        if (content === undefined)
          files.push({
            path,
            bytes,
            executable,
            size: bytes.length,
            hash: createHash("sha256").update(bytes).digest("hex"),
          });
        else files.push({ path, content, executable });
      } else throw new Error("Unsupported file: " + path);
    }
  }
  await walk("");
  if (skippedEnvironment) reportSkipped?.();
  return files;
}
export function hash(
  files: (File | { path: string; executable?: boolean; hash: string })[],
  legacy = false,
  platform = process.platform,
  ignoreMode = false,
) {
  return (
    (legacy ? "" : "v2:") +
    createHash("sha256")
      .update(
        JSON.stringify(
          files
            .map((f) => [
              f.path,
              ...(!legacy && !ignoreMode && platform !== "win32" && f.executable
                ? ["100755"]
                : []),
              "hash" in f
                ? f.hash
                : legacy
                  ? f.content
                  : createHash("sha256").update(f.content).digest("hex"),
            ])
            .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
        ),
      )
      .digest("hex")
  );
}
export async function current(root: string, alias = false, replacing = false) {
  try {
    let skipped = false;
    const files = await readFiles(
      alias ? await fs.realpath(root) : root,
      false,
      fileLimits,
      () => {
        skipped = true;
      },
    );
    return replacing && skipped ? null : hash(files);
  } catch {
    return null;
  }
}
export async function writeFolder(root: string, files: LocalFile[]) {
  for (const file of files) {
    const { path } = file;
    if (
      win32.isAbsolute(path) ||
      path.includes("\\") ||
      /^[A-Za-z]:/.test(path) ||
      path.split("/").some((p) => !p || p === "." || p === "..")
    )
      throw new Error("Unsafe skill file path: " + path);
    const target = join(root, path);
    await fs.mkdir(dirname(target), { recursive: true });
    await fs.writeFile(target, "content" in file ? file.content : file.bytes, {
      flag: "wx",
      mode: file.executable ? 0o777 : 0o666,
    });
  }
}
export async function save(path: string, data: unknown) {
  const temp = path + "." + randomUUID();
  await fs.writeFile(temp, JSON.stringify(data), { mode: 0o600, flag: "wx" });
  await fs.rename(temp, path);
}
