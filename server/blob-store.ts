import { env } from "./env.js";
import { bucket } from "./s3.js";
import { createHash } from "node:crypto";
import { and, eq, inArray, or } from "drizzle-orm";
import { limitMessage, fileLimits, fileText } from "../shared/file-limits.js";
import type { Attachment } from "../shared/skills.js";
import { blob } from "./db/schema.js";
import { SkillError, type Db } from "./skills.js";

export function digest(bytes: Uint8Array) {
  return createHash("sha256").update(bytes).digest("hex");
}
type TransferTarget = {
  method: string;
  url: string;
  headers: Record<string, string>;
};
const attachmentBucket = bucket(env);
export const storageLimits = attachmentBucket
  ? { ...fileLimits, attachment: 50 * 1048576, total: 250 * 1048576 }
  : fileLimits;
interface BlobStore {
  limits: typeof fileLimits;
  put(hash: string, bytes: Buffer): Promise<void>;
  has(hashes: string[], binaryOnly?: boolean): Promise<Map<string, number>>;
  get(hash: string): Promise<Buffer>;
  upload(hash: string, size: number): TransferTarget | Promise<TransferTarget>;
  stream(hash: string): Promise<Response>;
  download(hash: string, filename: string): Promise<Response>;
}
export function blobStore(db: Db, user?: string): BlobStore {
  return {
    limits: storageLimits,
    async put(hash: string, bytes: Buffer) {
      if (bytes.length > this.limits.attachment)
        throw new SkillError(413, limitMessage("attachment", storageLimits));
      if (digest(bytes) !== hash)
        throw new SkillError(400, "Attachment hash mismatch.");
      const text = fileText(bytes);
      const external = text === undefined && !!attachmentBucket;
      if (external && attachmentBucket) await attachmentBucket.put(hash, bytes);
      await db
        .insert(blob)
        .values({
          hash,
          size: bytes.length,
          binary: text === undefined,
          storage: external ? "s3" : "db",
          content: external ? "" : (text ?? bytes.toString("base64")),
        })
        .onConflictDoNothing();
    },
    async has(hashes: string[], binaryOnly = false) {
      const rows = await db
        .select({ hash: blob.hash, size: blob.size })
        .from(blob)
        .where(
          and(
            binaryOnly ? eq(blob.binary, true) : undefined,
            inArray(blob.hash, hashes),
          ),
        );
      const sizes = new Map(rows.map((row) => [row.hash, row.size]));
      if (user && attachmentBucket)
        for (const hash of new Set(hashes)) {
          if (sizes.has(hash)) continue;
          const promoted = await attachmentBucket.promote(
            user,
            hash,
            storageLimits,
          );
          if (!promoted) continue;
          const { size, text } = promoted;
          await db
            .insert(blob)
            .values({
              hash,
              size,
              binary: text === undefined,
              storage: text === undefined ? "s3" : "db",
              content: text ?? "",
            })
            .onConflictDoNothing();
          await promoted.remove();
          if (!binaryOnly || text === undefined) sizes.set(hash, size);
        }
      return sizes;
    },
    async get(hash: string) {
      return Buffer.from(await (await this.stream(hash)).arrayBuffer());
    },
    async stream(hash: string) {
      const [row] = await db
        .select()
        .from(blob)
        .where(and(eq(blob.hash, hash), eq(blob.binary, true)));
      if (!row) throw new SkillError(404, "Attachment not found.");
      if (row.storage === "s3") {
        if (!attachmentBucket)
          throw new SkillError(
            503,
            "Configure the attachment bucket to read this file.",
          );
        return attachmentBucket.get(hash);
      }
      return new Response(Buffer.from(row.content, "base64"));
    },
    upload(hash: string) {
      if (user && attachmentBucket) return attachmentBucket.upload(user, hash);
      return {
        method: "PUT",
        url: "/api/blobs/" + hash,
        headers: { "Content-Type": "application/octet-stream" },
      };
    },
    async download(hash: string, filename: string) {
      const [row] = await db
        .select({ storage: blob.storage })
        .from(blob)
        .where(eq(blob.hash, hash));
      if (row?.storage === "s3" && attachmentBucket)
        return attachmentBucket.download(hash, filename);
      return new Response(
        new Blob([new Uint8Array(await this.get(hash))]).stream(),
        {
          headers: {
            "Content-Type": "application/octet-stream",
            "Content-Disposition": "attachment",
            "X-Content-Type-Options": "nosniff",
          },
        },
      );
    },
  };
}
export function rawAttachment(path: string, bytes: Buffer) {
  return { path, hash: digest(bytes), size: bytes.length, bytes };
}
export async function storeAttachments(
  db: Db,
  files: ReturnType<typeof rawAttachment>[],
) {
  for (const { hash, bytes } of files) await blobStore(db).put(hash, bytes);
  return files.map(({ path, hash, size }) => ({ path, hash, size }));
}

export async function resolveText(
  db: Db,
  files: ({ path: string; content: string } | Attachment)[],
) {
  const refs = files.filter((f) => "hash" in f);
  if (!refs.length) return files.filter((f) => "content" in f);
  if (files.length > fileLimits.files)
    throw new SkillError(400, limitMessage("files", storageLimits));
  if (refs.reduce((sum, f) => sum + f.size, 0) > blobStore(db).limits.total)
    throw new SkillError(413, limitMessage("total", storageLimits));
  const rows = await db
    .select({ hash: blob.hash, content: blob.content, size: blob.size })
    .from(blob)
    .where(
      and(
        eq(blob.binary, false),
        or(
          ...refs.map((f) => and(eq(blob.hash, f.hash), eq(blob.size, f.size))),
        ),
      ),
    );
  const stored = new Map(rows.map((r) => [r.hash, r]));
  return files.map((f) => {
    if ("content" in f) return f;
    const row = stored.get(f.hash);
    if (!row || row.size !== f.size)
      throw new SkillError(
        400,
        "Prepare and upload missing text files before saving.",
      );
    return { path: f.path, content: row.content };
  });
}
