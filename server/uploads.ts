import {
  rawAttachment,
  storeAttachments,
  storageLimits,
} from "./blob-store.js";
import {
  environmentFile,
  fileText,
  limitMessage,
} from "../shared/file-limits.js";
import { saveIntoStack } from "./stacks.js";
import { createHmac, timingSafeEqual } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { z } from "zod";
import {
  saveSkill,
  importedMetadata,
  SkillError,
  type Access,
  type Db,
} from "./skills.js";

function signature(secret: string, payload: string, purpose = "upload") {
  return createHmac("sha256", secret)
    .update(purpose + ":" + payload)
    .digest("base64url");
}
export function uploadToken(
  secret: string,
  access: Access,
  agent: string,
  stack?: string,
) {
  const payload = Buffer.from(
    JSON.stringify({ ...access, agent, stack, expires: Date.now() + 600000 }),
  ).toString("base64url");
  return payload + "." + signature(secret, payload);
}
function credential(secret: string, token: string) {
  const match = /^([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]{43})$/.exec(token);
  const invalidLink = new SkillError(404, "Invalid or expired upload link.");
  try {
    if (
      match &&
      timingSafeEqual(
        Buffer.from(match[2]),
        Buffer.from(signature(secret, match[1])),
      )
    ) {
      const claims = z
        .object({
          userId: z.string().min(1),
          workspaceId: z.string().min(1),
          agent: z.string(),
          stack: z.string().optional(),
          expires: z.int(),
        })
        .parse(JSON.parse(Buffer.from(match[1], "base64url").toString()));
      if (claims.expires > Date.now()) return claims;
    }
  } catch {
    throw invalidLink;
  }
  throw invalidLink;
}
function invalid(): never {
  throw new SkillError(400, "Send a valid gzipped tar archive.");
}
function field(data: Buffer) {
  const end = data.indexOf(0);
  return data.toString("utf8", 0, end < 0 ? data.length : end);
}
function paxPath(data: Buffer) {
  let path: string | undefined;
  for (let i = 0; i < data.length;) {
    const space = data.indexOf(32, i);
    if (space < 0 || space - i > 10) invalid();
    const digits = data.toString("ascii", i, space);
    if (!/^[1-9]\d*$/.test(digits)) invalid();
    const end = i + Number(digits);
    if (end <= space + 1 || end > data.length || data[end - 1] !== 10)
      invalid();
    const record = data.toString("utf8", space + 1, end - 1);
    if (record.startsWith("path=")) path = record.slice(5);
    i = end;
  }
  return path;
}
export function ignoredSkillFile(path: string) {
  const parts = path.split("/");
  const basename = parts.at(-1)!;
  return (
    environmentFile(path) ||
    basename.startsWith("._") ||
    basename === ".DS_Store" ||
    parts.includes(".git")
  );
}
export function* tarEntries(tar: Buffer, onGlobal?: (data: Buffer) => void) {
  let nextPath: string | undefined, globalPath: string | undefined;
  for (let i = 0; i < tar.length;) {
    const h = tar.subarray(i, i + 512);
    if (h.length !== 512) invalid();
    if (h.every((byte) => byte === 0)) break;
    const sum = h.reduce(
      (total, byte, index) => total + (index >= 148 && index < 156 ? 32 : byte),
      0,
    );
    if (sum !== parseInt(field(h.subarray(148, 156)), 8)) invalid();
    const sizeField = field(h.subarray(124, 136)).trim();
    if (!/^[0-7]+$/.test(sizeField)) invalid();
    const size = parseInt(sizeField, 8);
    const data = tar.subarray(i + 512, i + 512 + size);
    i += 512 + Math.ceil(size / 512) * 512;
    if (i > tar.length) invalid();
    const type = String.fromCharCode(h[156]);
    if (type === "g") {
      onGlobal?.(data);
      globalPath = paxPath(data) ?? globalPath;
      continue;
    }
    if (type === "x") {
      nextPath = paxPath(data) ?? nextPath;
      continue;
    }
    if (type === "L") {
      nextPath = field(data);
      continue;
    }
    const prefix =
      h.toString("ascii", 257, 263) === "ustar\0"
        ? field(h.subarray(345, 500))
        : "";
    const path = (
      nextPath ??
      globalPath ??
      (prefix ? prefix + "/" : "") + field(h.subarray(0, 100))
    ).replace(/^(?:\.\/)+/, "");
    nextPath = undefined;
    if (type !== "0" && type !== "\0") continue;
    yield {
      path,
      data,
      executable: !!(parseInt(field(h.subarray(100, 108)), 8) & 0o100),
    };
  }
}
function unpack(tar: Buffer) {
  const files: { path: string; executable?: boolean; content: string }[] = [];
  const attachments: ReturnType<typeof rawAttachment>[] = [];
  for (const { path, data, executable } of tarEntries(tar)) {
    const size = data.length;
    if (ignoredSkillFile(path)) continue;
    if (size > storageLimits.attachment)
      throw new SkillError(413, limitMessage("attachment", storageLimits));
    if (files.length + attachments.length >= storageLimits.files)
      throw new SkillError(400, limitMessage("files", storageLimits));
    const content = fileText(data);
    if (content === undefined)
      attachments.push(rawAttachment(path, data, executable));
    else files.push({ path, content, executable });
  }
  return { files, attachments };
}
async function archive(request: Request) {
  const reader = request.body?.getReader();
  if (!reader) invalid();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > 4 * 1024 * 1024) {
      await reader.cancel();
      throw new SkillError(
        413,
        "Keep the archive within 4 MB. Use the CLI for larger skills.",
      );
    }
    chunks.push(value);
  }
  try {
    return unpack(
      gunzipSync(Buffer.concat(chunks), { maxOutputLength: 16 * 1024 * 1024 }),
    );
  } catch (e) {
    if (e instanceof SkillError) throw e;
    if (e instanceof Error && "code" in e && e.code === "ERR_BUFFER_TOO_LARGE")
      throw new SkillError(
        413,
        "Keep the unpacked archive within 16 MB. Use the CLI for larger skills.",
      );
    invalid();
  }
}
export async function upload(
  db: Db,
  secret: string,
  origin: string,
  token: string,
  request: Request,
) {
  try {
    const { userId, workspaceId, agent, stack } = credential(secret, token);
    const { files, attachments } = await archive(request);
    const { name, notes } = importedMetadata(
      files,
      request.headers.get("x-folder") ?? "",
    );
    let unchanged = false;
    const { saved, added } = await saveIntoStack(
      db,
      { userId, workspaceId },
      name,
      stack,
      async (tx) =>
        saveSkill(
          tx,
          { userId, workspaceId },
          name,
          {
            kind: "files",
            attachments: await storeAttachments(tx, attachments),
            files,
            message:
              Buffer.from(request.headers.get("x-message") ?? "", "latin1")
                .toString()
                .trim() || "Upload skill folder",
          },
          agent,
          () => {
            unchanged = true;
          },
        ),
    );
    const line = unchanged
      ? `${name} is already up to date (v${saved.version}).`
      : `Saved ${name} v${saved.version} at ${origin}/skills/${name}`;
    return new Response(
      line +
        (added
          ? (unchanged ? " Added to " : " and added to ") + stack + "."
          : "") +
        (notes.length ? "\n" + notes.join(". ") : ""),
    );
  } catch (e) {
    return e instanceof SkillError
      ? new Response(e.message, { status: e.status })
      : new Response("Upload failed.", { status: 500 });
  }
}

const downloadClaims = z.object({
  userId: z.string(),
  workspaceId: z.string(),
  name: z.string(),
  skillId: z.string(),
  version: z.number(),
  hash: z.string(),
  expires: z.number(),
});
export function downloadToken(
  secret: string,
  claims: Omit<z.infer<typeof downloadClaims>, "expires">,
) {
  const payload = Buffer.from(
    JSON.stringify({ ...claims, expires: Date.now() + 600000 }),
  ).toString("base64url");
  return payload + "." + signature(secret, payload, "download");
}
export function downloadCredential(secret: string, token: string) {
  const match = /^([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]{43})$/.exec(token);
  if (
    match &&
    timingSafeEqual(
      Buffer.from(match[2]),
      Buffer.from(signature(secret, match[1], "download")),
    )
  ) {
    const claims = downloadClaims.parse(
      JSON.parse(Buffer.from(match[1], "base64url").toString()),
    );
    if (claims.expires > Date.now()) return claims;
  }
  throw new SkillError(404, "Invalid or expired download link.");
}
