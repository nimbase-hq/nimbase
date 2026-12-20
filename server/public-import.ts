import { rawAttachment, storageLimits } from "./blob-store.js";
import { fileText, megabyte } from "../shared/file-limits.js";
import { omitCopies } from "../shared/repo-shape.js";
import { pluginNeedsFile } from "../shared/import-needs.js";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";
import { tarEntries } from "./uploads.js";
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
type Entry = { path: string; type: string; data: Buffer };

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
  const reader = response.body.getReader(),
    chunks: Buffer[] = [];
  async function* compressed() {
    let size = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) return;
        size += value.length;
        if (size > 25 * 1048576)
          throw new SkillError(413, "Keep the download within 25 MB.");
        yield value;
      }
    } finally {
      await reader.cancel();
    }
  }
  try {
    await pipeline(compressed(), createGunzip(), async (stream) => {
      let size = 0;
      for await (const chunk of stream) {
        size += chunk.length;
        if (size > 100 * 1048576)
          throw new SkillError(413, "Keep the unpacked archive within 100 MB.");
        chunks.push(chunk);
      }
    });
  } catch (e) {
    if (e instanceof SkillError) throw e;
    throw new SkillError(400, "Invalid repo archive.");
  }
  const tar = Buffer.concat(chunks);
  let sha = "";
  const entries: Entry[] = [];
  for (const { path, data } of tarEntries(tar, (global) => {
    sha ||= /\d+ comment=([a-f0-9]{40})\n/.exec(global.toString())?.[1] ?? "";
  })) {
    const segments = path.split("/");
    if (segments.some((p) => !p || p === "." || p === ".." || p.includes("\\")))
      throw new SkillError(400, "Invalid repo archive path.");
    segments.shift();
    const relative = segments.join("/");
    entries.push({ path: relative, type: "blob", data });
  }
  if (!sha) throw new SkillError(400, "Missing repo commit.");
  const link = (path: string) =>
    "https://github.com/" +
    repo +
    "/tree/" +
    join(ref, path).split("/").map(encodeURIComponent).join("/");
  const catalog = await repoShape(
    entries,
    folder,
    link,
    (e) => e.data,
    undefined,
    repo,
  );
  const selector = /#plugin=([^#]*)$/.exec(url.trim());
  const plugin = catalog.plugins?.find(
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
  const pluginNeeds = await readPluginNeeds?.();
  const skills = Array.from(groupSkills(selected), ([folder, blobs]) => {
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
      for (const blob of blobs) {
        const path = blob.path.slice(folder ? folder.length + 1 : 0);
        if (path === "SKILL.md" && blob.data.length > storageLimits.text)
          throw new SkillError(
            413,
            "Keep SKILL.md within " + storageLimits.text / megabyte + " MB.",
          );
        if (blob.data.length > storageLimits.attachment) {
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
  return {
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
