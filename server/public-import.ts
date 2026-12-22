import { importAgent } from "../shared/skill-document.js";
import { agentMetadata } from "../shared/item-document.js";
import { zipModes } from "../shared/zip-modes.js";
import { unzipSync, Unzip, UnzipInflate } from "fflate";
import {
  runningCode,
  isManifest,
  selectPluginFiles,
  pluginBytes,
} from "./plugin-files.js";
import { rawAttachment, storageLimits } from "./blob-store.js";
import { fileText, megabyte } from "../shared/file-limits.js";
import { hostPath, paths, omitCopies } from "../shared/repo-shape.js";
import { pluginNeedsFile } from "../shared/import-needs.js";
import { Writable } from "node:stream";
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
type Entry = {
  executable?: boolean;
  path: string;
  type: string;
  size: number;
  data: Buffer;
};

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
    let unpacked = 0,
      held = 0;
    async function scan(wanted?: Set<Entry>) {
      const parser = new Parser({ strict: true });
      let index = 0,
        count = 0;
      let target: Entry | undefined;
      let offset = 0;
      function drain() {
        for (let event = parser.next(); event; event = parser.next()) {
          if (event.type === "entry") {
            if (++count > 50000)
              throw new SkillError(413, "Use at most 50000 archive entries.");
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
              : {
                  path,
                  executable: !!((e.mode ?? 0) & 0o100),
                  type: "blob",
                  size: e.size,
                  data: Buffer.alloc(0),
                };
            if (!wanted) entries.push(entry);
            if (
              wanted
                ? wanted.has(entry)
                : /(?:^|\/)(?:marketplace|plugin)\.json$/.test(path) &&
                  e.size <= storageLimits.text
            ) {
              if (entry.data.length === e.size) continue;
              if ((held += e.size) > storageLimits.total * 2)
                throw new SkillError(
                  413,
                  "Selected import files are too large.",
                );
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
        new Writable({
          write(chunk: Buffer, _encoding, callback) {
            try {
              if ((unpacked += chunk.length) > 1024 * megabyte)
                throw new SkillError(
                  413,
                  "Unpacked repo archive is too large.",
                );
              parser.push(chunk);
              drain();
              callback();
            } catch (error) {
              callback(error as Error);
            }
          },
        }),
      );
      parser.end();
      drain();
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
    true,
  );
  const selector = /#plugin=([^#]*)$/.exec(url.trim());
  const plugin =
    (!scan
      ? catalog.plugins?.find(
          (p) => p.rootPlugin && (p.skillCount || p.hasAgents),
        )
      : undefined) ??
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
    throw new SkillError(400, "No plugins found.");
  await readPluginNeeds?.();
  const agentRoots = new Set(["agents", ...(shape.plugin?.agentFolders ?? [])]);
  const relative = (path: string) => path.slice(folder ? folder.length + 1 : 0);
  for (const entry of entries) {
    if (
      !shape.plugin ||
      (folder && !entry.path.startsWith(folder + "/")) ||
      !isManifest(relative(entry.path))
    )
      continue;
    try {
      for (const root of paths(JSON.parse(entry.data.toString()).agents))
        agentRoots.add(root);
    } catch {
      continue;
    }
  }
  const inAgents = (path: string) =>
    [...agentRoots].some((root) => path.startsWith(root + "/"));
  const groups = groupSkills(selected);

  for (const blobs of groups.values()) {
    const eligible = blobs.filter((e) => e.size <= storageLimits.attachment);
    if (
      blobs.length <= storageLimits.files * 2 &&
      eligible.reduce((sum, e) => sum + e.size, 0) <= storageLimits.total
    )
      for (const e of eligible) wanted.add(e);
  }
  const carry = await selectPluginFiles(
    shape.kind === "Plugin" ? entries : [],
    folder,
    async (batch) => {
      const missing = batch.filter((e) => e.data.length !== e.size);
      if (missing.length) await scan?.(new Set(missing));
      return batch.map((e) => e.data);
    },
    undefined,
    undefined,
    agentRoots,
  );
  for (const { entry } of carry.files) wanted.add(entry);
  if (wanted.size) await scan?.(wanted);
  const pluginNeeds = await readPluginNeeds?.();
  const skills = Array.from(groups, ([folder, blobs]) => {
    const files: { path: string; executable?: boolean; content: string }[] = [],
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
          attachments.push(rawAttachment(path, blob.data, blob.executable));
        else files.push({ path, content, executable: blob.executable });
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
      kind: "skill" as "skill" | "agent",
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
  const declared = new Set<string>();
  const pluginFiles = carry.files.flatMap(({ path, entry }) => {
    const bytes = pluginBytes(path, entry.data, carry.skipped, declared);
    return bytes ? [{ path, bytes, executable: entry.executable }] : [];
  });
  const agentPaths = new Set<string>();
  const running = new Set(
    runningCode(pluginFiles)
      .summary.filter((g) => !g.label.startsWith("and "))
      .flatMap((g) => g.paths),
  );
  for (const file of pluginFiles) {
    if (!inAgents(file.path)) continue;
    try {
      if (running.has(file.path)) throw new Error("Runs code.");
      const parts = file.path.split("/");
      const filename = parts.pop()!;
      if (!agentRoots.has(parts.join("/")) || !/\.md$/i.test(filename))
        throw new Error("Expected a direct Markdown file.");
      const source = fileText(file.bytes);
      if (source === undefined || file.bytes.length > storageLimits.text)
        throw new Error("Outside the text limit.");
      const { name, description, notes, content } = importAgent(
        source,
        filename.slice(0, -3),
      );
      if (Buffer.byteLength(content) > storageLimits.text)
        throw new Error("Outside the text limit.");
      agentMetadata(content);
      const location = join(folder, file.path);
      skills.push({
        kind: "agent",
        name,
        description,
        notes,
        folder: location,
        url: link(location),
        attachments: [],
        skipped: [],
        reason: undefined,
        reasonCode: undefined,
        files: [{ path: "AGENT.md", content, executable: file.executable }],
      });
      agentPaths.add(file.path);
    } catch (error) {
      const reason =
        error instanceof Error && error.constructor === Error
          ? error.message.replace("in SKILL.md", "in the front matter")
          : "Invalid subagent front matter.";
      carry.skipped.push(file.path + " kept as a plugin file: " + reason);
    }
  }
  const sourcePaths = new Set(pluginFiles.map((f) => hostPath(f.path)));
  const agentByPath = new Map(
    skills
      .filter((s) => s.kind === "agent")
      .map((s) => [hostPath(relative(s.folder)), s]),
  );
  const winners = new Map<string, string>();
  for (const agent of skills
    .filter((s) => s.kind === "agent")
    .sort(
      (a, b) =>
        Number(b.folder.endsWith("/" + b.name + ".md")) -
          Number(a.folder.endsWith("/" + a.name + ".md")) ||
        (a.folder < b.folder ? -1 : 1),
    )) {
    const destination = "agents/" + agent.name + ".md";
    const source = relative(agent.folder);
    const occupant = agentByPath.get(destination);
    const swapped =
      occupant && "agents/" + occupant.name + ".md" === hostPath(source);
    if (
      hostPath(source) !== destination &&
      sourcePaths.has(destination) &&
      !swapped
    ) {
      agentPaths.delete(source);
      carry.skipped.push(
        source + " kept as a plugin file: export path already exists.",
      );
    } else if (!winners.has(agent.name)) winners.set(agent.name, agent.folder);
    else {
      agentPaths.delete(relative(agent.folder));
      carry.skipped.push(
        relative(agent.folder) +
          " kept as a plugin file: duplicate subagent name.",
      );
    }
  }
  return {
    agentRoots,
    agentPaths,
    pluginFiles,
    pluginNotes: carry.skipped,
    url: plugin?.url ?? link(folder),
    repo,
    ref,
    sha,
    skills: [
      ...omitCopies(
        skills.filter((s) => s.kind === "skill"),
        (row) => !row.reason,
        (path) => path.slice(folder ? folder.length + 1 : 0),
      ),
      ...skills.filter(
        (s) => s.kind === "agent" && winners.get(s.name) === s.folder,
      ),
    ],
    folder,
    ...shape,
  };
}
export function zipArchive(bytes: Uint8Array, name: string) {
  let count = 0,
    total = 0;
  const files = new Map<string, Buffer>();
  const declared = new Map<string, number>();
  try {
    unzipSync(bytes, {
      filter(entry) {
        if (
          ++count > 10000 ||
          (total += Math.max(
            entry.originalSize,
            entry.compression === 0 ? entry.size : 0,
          )) >
            2 * storageLimits.total
        )
          throw new SkillError(413, "Archive is too large.");
        const path = entry.name.replace(/\/$/, "");
        if (
          entry.name.includes("\\") ||
          path.split("/").some((p) => !p || p === "." || p === "..") ||
          declared.has(entry.name)
        )
          throw new SkillError(400, "Invalid archive path.");
        declared.set(entry.name, entry.originalSize);
        return false;
      },
    });
    const unzip = new Unzip((entry) => {
      const size = declared.get(entry.name);
      if (size === undefined) throw new SkillError(400, "Invalid zip archive.");
      declared.delete(entry.name);
      const data = Buffer.alloc(size);
      let offset = 0;
      entry.ondata = (error, chunk, final) => {
        if (error) throw error;
        if (offset + chunk.length > size)
          throw new SkillError(400, "Invalid archive size.");
        data.set(chunk, offset);
        offset += chunk.length;
        if (final) {
          if (offset !== size)
            throw new SkillError(400, "Invalid archive size.");
          if (!entry.name.endsWith("/")) files.set(entry.name, data);
        }
      };
      entry.start();
    });
    unzip.register(UnzipInflate);
    for (let offset = 0; offset < bytes.length; offset += 4096)
      unzip.push(
        bytes.subarray(offset, offset + 4096),
        offset + 4096 >= bytes.length,
      );
    if (declared.size) throw new SkillError(400, "Invalid zip archive.");
  } catch (error) {
    if (error instanceof SkillError) throw error;
    throw new SkillError(400, "Invalid zip archive.");
  }
  const modes = zipModes(bytes);
  const entries = Array.from(files).map(([path, data]) => ({
    path,
    executable: modes.get(path),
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
