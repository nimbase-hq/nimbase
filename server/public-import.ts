import { unzipSync } from "fflate";
import { selectPluginFiles, pluginBytes } from "./plugin-files.js";
import { rawAttachment, storageLimits } from "./blob-store.js";
import { fileText, megabyte } from "../shared/file-limits.js";
import { omitCopies } from "../shared/repo-shape.js";
import { pluginNeedsFile } from "../shared/import-needs.js";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";
import { Parser } from "tar";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join as localPath } from "node:path";
import { SkillError, importedMetadata, validate } from "./skills.js";
import { groupSkills, repoShape, join } from "./repo-shape.js";

export function githubLink(input: string) {
  const match =
    /^(?:((?:https:\/\/)?github\.com\/))?([a-zA-Z0-9-]+\/[\w.-]+)(?:\/(tree|blob)\/([^/?#]+)(?:\/([^?#]*))?)?\/?$/.exec(
      input.trim().replace(/#plugin=[^#]*$/, ""),
    );
  const invalid = () =>
    new SkillError(400, "Paste a link to a GitHub repo or folder.");
  if (!match || (match[3] && !match[1])) throw invalid();
  if (match[5]?.includes("//")) throw invalid();
  let parts: string[];
  try {
    parts = [
      match[4] ?? "HEAD",
      ...(match[5]?.replace(/\/$/, "").split("/").filter(Boolean) ?? []),
    ].map(decodeURIComponent);
  } catch {
    throw invalid();
  }
  if (
    [...match[2].split("/"), ...parts].some(
      (p) =>
        !p ||
        p === "." ||
        p === ".." ||
        p.includes("/") ||
        p.includes("\\") ||
        Array.from(p).some((c) => c.charCodeAt(0) < 32),
    )
  )
    throw invalid();
  const ref = parts.shift()!;
  if (match[3] === "blob" && parts.pop() !== "SKILL.md") throw invalid();
  return { repo: match[2], ref, folder: parts.join("/") };
}
type Entry = { path: string; type: string; size: number; data: Buffer };

export async function publicArchive(url: string, fetcher: typeof fetch) {
  const { repo, ref, folder } = githubLink(url);
  const response = await fetcher(
    "https://codeload.github.com/" +
      repo +
      "/tar.gz/" +
      encodeURIComponent(ref),
    { redirect: "error" },
  );
  if (response.status === 404)
    throw new SkillError(
      404,
      "Could not find that repo or branch. It must be public.",
    );
  if (!response.ok || !response.body)
    throw new SkillError(400, "Could not download that repo.");
  if (Number(response.headers.get("content-length")) > 400 * megabyte) {
    await response.body.cancel();
    throw new SkillError(413, "Keep the download within 400 MB.");
  }
  const reader = response.body.getReader();
  async function* compressed() {
    let size = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) return;
        size += value.length;
        if (size > 400 * megabyte)
          throw new SkillError(413, "Keep the download within 400 MB.");
        yield value;
      }
    } finally {
      await reader.cancel();
    }
  }
  const dir = await mkdtemp(localPath(tmpdir(), "nimbase-import-"));
  const archive = localPath(dir, "repo.gz");
  try {
    await pipeline(compressed(), createWriteStream(archive));
    let sha = "";
    const entries: Entry[] = [];
    async function scan(wanted?: Set<Entry>) {
      const parser = new Parser({ strict: true });
      let index = 0;
      let target: Entry | undefined;
      let offset = 0;
      function drain() {
        for (let event = parser.next(); event; event = parser.next()) {
          if (event.type === "entry") {
            const e = event.entry;
            const comment = e.globalExtended?.comment;
            if (comment && /^[a-f0-9]{40}$/.test(comment)) sha ||= comment;
            target = undefined;
            if (e.type !== "File" && e.type !== "OldFile") continue;
            const segments = e.path.replace(/^(?:\.\/)+/, "").split("/");
            if (
              segments.some(
                (p) => !p || p === "." || p === ".." || p.includes("\\"),
              )
            )
              throw new SkillError(400, "Invalid repo archive path.");
            const path = segments.slice(1).join("/");
            const entry = wanted
              ? entries[index++]
              : { path, type: "blob", size: e.size, data: Buffer.alloc(0) };
            if (!wanted) entries.push(entry);
            if (
              wanted
                ? wanted.has(entry)
                : /(?:^|\/)(?:marketplace|plugin)\.json$/.test(path) &&
                  e.size <= storageLimits.text
            ) {
              target = entry;
              target.data = Buffer.alloc(e.size);
              offset = 0;
            }
          } else if (event.type === "body" && target) {
            target.data.set(event.data, offset);
            offset += event.data.length;
          }
        }
      }
      await pipeline(
        createReadStream(archive),
        createGunzip(),
        async (stream) => {
          for await (const chunk of stream) {
            parser.push(chunk);
            drain();
          }
          parser.end();
          drain();
        },
      );
    }
    await scan();
    if (!sha) throw new SkillError(400, "Missing repo commit.");
    return await parseEntries(entries, folder, repo, ref, sha, url, scan);
  } catch (e) {
    if (e instanceof SkillError) throw e;
    throw new SkillError(400, "Invalid repo archive.");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function parseEntries(
  entries: Entry[],
  folder: string,
  repo: string,
  ref: string,
  sha: string,
  url: string,
  scan?: (wanted: Set<Entry>) => Promise<void>,
) {
  const link = (path: string) =>
    "https://github.com/" +
    repo +
    "/tree/" +
    join(ref, path).split("/").map(encodeURIComponent).join("/");
  const wanted = new Set<Entry>();
  const catalog = await repoShape(
    entries,
    folder,
    link,
    (e) => {
      if (e.size <= storageLimits.text) wanted.add(e);
      return e.data;
    },
    undefined,
    repo,
  );
  const selector = /#plugin=([^#]*)$/.exec(url.trim());
  const plugin =
    (!scan ? catalog.plugins?.find((p) => p.rootPlugin) : undefined) ??
    catalog.plugins?.find(
      (p) => selector && p.rootPlugin && p.url.endsWith(selector[0]),
    );
  if (selector && !plugin) throw new SkillError(400, "Plugin not found.");
  const {
    entries: selected,
    readPluginNeeds,
    ...shape
  } = plugin?.rootPlugin?.() ?? catalog;
  if (shape.plugins && !shape.plugins.length)
    throw new SkillError(400, "No plugins with skills found.");
  await readPluginNeeds?.();
  const groups = groupSkills(selected);
  for (const blobs of groups.values()) {
    const eligible = blobs.filter((e) => e.size <= storageLimits.attachment);
    if (
      blobs.length <= storageLimits.files * 2 &&
      eligible.reduce((sum, e) => sum + e.size, 0) <= storageLimits.total
    )
      for (const e of eligible) wanted.add(e);
  }
  const carry = selectPluginFiles(
    shape.kind === "Plugin" ? entries : [],
    folder,
  );
  for (const { entry } of carry.files) wanted.add(entry);
  if (wanted.size) await scan?.(wanted);
  const pluginNeeds = await readPluginNeeds?.();
  const skills = Array.from(groups, ([folder, blobs]) => {
    const files: { path: string; content: string }[] = [],
      skipped: string[] = [];
    const attachments: ReturnType<typeof rawAttachment>[] = [];
    let notes: string[] = [];
    let name = folder.split("/").pop() || repo.split("/")[1],
      description = "",
      reason: string | undefined;
    try {
      if (blobs.length > storageLimits.files * 2)
        throw new SkillError(
          400,
          "Use at most " + storageLimits.files * 2 + " candidate files.",
        );
      if (
        blobs
          .filter((e) => e.size <= storageLimits.attachment)
          .reduce((sum, e) => sum + e.size, 0) > storageLimits.total
      )
        throw new SkillError(
          413,
          "Keep each version within " + storageLimits.total / megabyte + " MB.",
        );
      for (const blob of blobs) {
        const path = blob.path.slice(folder ? folder.length + 1 : 0);
        if (path === "SKILL.md" && blob.size > storageLimits.text)
          throw new SkillError(
            413,
            "Keep SKILL.md within " + storageLimits.text / megabyte + " MB.",
          );
        if (blob.size > storageLimits.attachment) {
          skipped.push(
            blob.path +
              " exceeds " +
              storageLimits.attachment / megabyte +
              " MB.",
          );
          continue;
        }
        const content = fileText(blob.data);
        if (content === undefined)
          attachments.push(rawAttachment(path, blob.data));
        else files.push({ path, content });
      }
      const inherited = pluginNeedsFile(files, pluginNeeds);
      if (inherited) files.push(inherited);
      ({ name, description, notes } = importedMetadata(
        files,
        name,
        repo.split("/")[1],
      ));
      validate(name, files, true, attachments);
    } catch (e) {
      if (!(e instanceof SkillError)) throw e;
      reason = e.message;
    }
    return {
      folder,
      name,
      description,
      files,
      attachments,
      skipped,
      notes,
      reason,
      reasonCode: !reason
        ? undefined
        : /^Use at most .*files/.test(reason)
          ? "tooManyFiles"
          : /within .* (MB|KB)/.test(reason)
            ? "tooLarge"
            : "invalid",
      url: link(folder),
    };
  });
  if (!scan) {
    const order = new Map(entries.map((e, i) => [e.path, i]));
    skills.sort(
      (a, b) =>
        order.get(join(a.folder, "SKILL.md"))! -
        order.get(join(b.folder, "SKILL.md"))!,
    );
  }
  return {
    pluginFiles: carry.files.flatMap(({ path, entry }) => {
      const bytes = pluginBytes(path, entry.data, carry.skipped);
      return bytes ? [{ path, bytes }] : [];
    }),
    pluginNotes: carry.skipped,
    url: plugin?.url ?? link(folder),
    repo,
    ref,
    sha,
    skills: omitCopies(
      skills,
      (row) => !row.reason,
      (path) => path.slice(folder ? folder.length + 1 : 0),
    ),
    folder,
    ...shape,
  };
}
export function zipArchive(bytes: Uint8Array, name: string) {
  let count = 0,
    total = 0;
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes, {
      filter(entry) {
        if (
          ++count > 10000 ||
          (total +=
            entry.compression === 0
              ? Math.max(entry.size, entry.originalSize)
              : entry.originalSize) >
            400 * megabyte
        )
          throw new SkillError(413, "Archive is too large.");
        if (entry.name.endsWith("/")) return false;
        if (
          entry.name.includes("\\") ||
          entry.name.split("/").some((p) => !p || p === "." || p === "..")
        )
          throw new SkillError(400, "Invalid archive path.");
        return true;
      },
    });
  } catch (error) {
    if (error instanceof SkillError) throw error;
    throw new SkillError(400, "Invalid zip archive.");
  }
  const entries = Object.entries(files).map(([path, data]) => ({
    path,
    data: Buffer.from(data.buffer, data.byteOffset, data.byteLength),
    size: data.length,
    type: "blob",
  }));
  const parts = (entries[0]?.path ?? "").split("/").slice(0, -1);
  while (
    parts.length &&
    !entries.every((e) => e.path.startsWith(parts.join("/") + "/"))
  )
    parts.pop();
  return parseEntries(entries, parts.join("/"), name, "", "", "");
}
