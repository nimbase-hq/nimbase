import { env } from "./env.js";
import { bucket } from "./s3.js";
import { createHash } from "node:crypto";
import { and, eq, inArray, or, sql, lt } from "drizzle-orm";
import { limitMessage, fileLimits, fileText } from "../shared/file-limits.js";
import type { Attachment } from "../shared/skills.js";
import {
  blob,
  pendingUpload,
  skillVersionFile,
  stackPluginFile,
  skill,
  stack,
  user as users,
} from "./db/schema.js";
import { access, SkillError, type Db, type Access } from "./skills.js";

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
function lockBlob(db: Db, hash: string) {
  return db.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${hash},0))`,
  );
}
async function visibleBlob(db: Db, caller: Access) {
  const skillPolicy = await access(db, caller);
  const stackPolicy = await access(db, caller, stack);
  return sql`(
    exists(select 1 from skill_version_file f
      join skill_version v on v.id=f.version_id
      join ${skill} on ${skill.id}=v.skill_id and ${skill.kind}='skill'
      where f.blob_hash=${blob.hash} and (v.review is null or v.review in ('warning','approved')) and ${skillPolicy.scope})
    or exists(select 1 from stack_plugin_file f join ${stack} on ${stack.id}=f.stack_id
      where f.blob_hash=${blob.hash} and ${stackPolicy.scope})
    or exists(select 1 from pending_upload p where p.hash=${blob.hash}
      and p.user_id=${caller.userId} and p.workspace_id=${caller.workspaceId}
      and p.verified and p.created_at > now() - interval '24 hours')
  )`;
}
function owner(a: Access) {
  return and(
    eq(pendingUpload.userId, a.userId),
    eq(pendingUpload.workspaceId, a.workspaceId),
  );
}
export function consumeUploads(db: Db, a: Access, hashes: string[]) {
  return db
    .delete(pendingUpload)
    .where(and(owner(a), inArray(pendingUpload.hash, hashes)));
}
export async function sweepUploads(db: Db) {
  const stale = await db
    .select()
    .from(pendingUpload)
    .where(lt(pendingUpload.createdAt, new Date(Date.now() - 86400000)))
    .orderBy(pendingUpload.hash)
    .limit(32);
  for (const row of stale) {
    await lockBlob(db, row.hash);
    const expired = await db
      .delete(pendingUpload)
      .where(
        and(
          owner(row),
          eq(pendingUpload.hash, row.hash),
          lt(pendingUpload.createdAt, new Date(Date.now() - 86400000)),
        ),
      )
      .returning();
    if (!expired.length) continue;
    const remaining = await db
      .select()
      .from(pendingUpload)
      .where(eq(pendingUpload.hash, row.hash));
    if (!remaining.some((r) => r.userId === row.userId))
      await attachmentBucket?.removeTemporary(row.userId, row.hash);
    if (expired[0].disposable && !remaining.length) {
      const deleted = await db
        .delete(blob)
        .where(
          and(
            eq(blob.hash, row.hash),
            sql`not exists(select 1 from ${skillVersionFile} where blob_hash=${blob.hash})`,
            sql`not exists(select 1 from ${stackPluginFile} where blob_hash=${blob.hash})`,
          ),
        )
        .returning({ storage: blob.storage });
      if (deleted[0]?.storage === "s3")
        await attachmentBucket?.removeBlob(row.hash);
    }
  }
}
export async function prepareUploads(
  db: Db,
  a: Access,
  refs: { hash: string; size: number }[],
) {
  await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.id, a.userId))
    .for("update");
  const store = blobStore(db, a);
  const stored = await store.has(refs.map((f) => f.hash));
  const results = [];
  for (const { hash, size } of refs) {
    if (size > store.limits.attachment)
      throw new SkillError(413, limitMessage("attachment", store.limits));
    if (stored.get(hash) === size) {
      results.push({ hash, stored: true });
      continue;
    }
    const [existing] = await db
      .select({ hash: blob.hash })
      .from(blob)
      .where(eq(blob.hash, hash));
    const [prior] = await db
      .select()
      .from(pendingUpload)
      .where(eq(pendingUpload.hash, hash));
    await db
      .insert(pendingUpload)
      .values({ ...a, hash, size, disposable: prior?.disposable ?? !existing })
      .onConflictDoUpdate({
        target: [
          pendingUpload.userId,
          pendingUpload.workspaceId,
          pendingUpload.hash,
        ],
        set: { size, verified: false, createdAt: new Date() },
      });
    results.push({ hash, target: await store.upload(hash, size) });
  }
  const [quota] = await db
    .select({ bytes: sql<number>`sum(${pendingUpload.size})` })
    .from(pendingUpload)
    .where(eq(pendingUpload.userId, a.userId));
  if (Number(quota.bytes) > 2 * store.limits.total)
    throw new SkillError(413, "Pending upload limit reached.");
  return results;
}
export async function receiveUpload(
  db: Db,
  a: Access,
  hash: string,
  bytes: Buffer,
) {
  await lockBlob(db, hash);
  const rows = await db
    .update(pendingUpload)
    .set({ verified: true })
    .where(
      and(
        owner(a),
        eq(pendingUpload.hash, hash),
        eq(pendingUpload.size, bytes.length),
        sql`created_at > now() - interval '24 hours'`,
      ),
    )
    .returning();
  if (!rows.length) throw new SkillError(400, "Prepare the upload first.");
  await blobStore(db).put(hash, bytes);
}
export async function verifyUploads(
  database: Db,
  caller: Access,
  hashes: string[],
) {
  const bucket = attachmentBucket;
  if (!bucket || !hashes.length) return;
  const pending = await database
    .select({ hash: pendingUpload.hash })
    .from(pendingUpload)
    .where(
      and(
        owner(caller),
        inArray(pendingUpload.hash, hashes),
        eq(pendingUpload.verified, false),
      ),
    );
  for (const { hash } of pending)
    await database.transaction(async (db) => {
      await lockBlob(db, hash);
      const [pending] = await db
        .select()
        .from(pendingUpload)
        .where(
          and(
            owner(caller),
            eq(pendingUpload.hash, hash),
            eq(pendingUpload.verified, false),
            sql`created_at > now() - interval '24 hours'`,
          ),
        )
        .for("update");
      if (!pending) return;
      const promoted = await bucket.promote(
        caller.userId,
        hash,
        storageLimits,
        pending.size,
      );
      if (!promoted) return;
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
      await db
        .update(pendingUpload)
        .set({ verified: true })
        .where(and(owner(caller), eq(pendingUpload.hash, hash)));
      await promoted.remove();
    });
}
export function blobStore(db: Db, caller?: Access): BlobStore {
  return {
    limits: storageLimits,
    async put(hash: string, bytes: Buffer) {
      if (bytes.length > this.limits.attachment)
        throw new SkillError(413, limitMessage("attachment", storageLimits));
      if (digest(bytes) !== hash)
        throw new SkillError(400, "Attachment hash mismatch.");
      const text = fileText(bytes);
      const external = text === undefined && !!attachmentBucket;
      const insert = (db: Db) =>
        db
          .insert(blob)
          .values({
            hash,
            size: bytes.length,
            binary: text === undefined,
            storage: external ? "s3" : "db",
            content: external ? "" : (text ?? bytes.toString("base64")),
          })
          .onConflictDoNothing();
      if (external && attachmentBucket) {
        const bucket = attachmentBucket;
        await db.transaction(async (tx) => {
          await lockBlob(tx, hash);
          await insert(tx);
          await bucket.put(hash, bytes);
        });
      } else await insert(db);
    },
    async has(hashes: string[], binaryOnly = false) {
      if (binaryOnly)
        for (const hash of [...new Set(hashes)].sort())
          await lockBlob(db, hash);
      const rows = await db
        .select({ hash: blob.hash, size: blob.size })
        .from(blob)
        .where(
          and(
            caller ? await visibleBlob(db, caller) : undefined,
            binaryOnly ? eq(blob.binary, true) : undefined,
            inArray(blob.hash, hashes),
          ),
        );
      return new Map(rows.map((row) => [row.hash, row.size]));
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
    upload(hash: string, size: number) {
      if (caller && attachmentBucket)
        return attachmentBucket.upload(caller.userId, hash, size);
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
export function rawAttachment(
  path: string,
  bytes: Buffer,
  executable?: boolean,
) {
  return { path, executable, hash: digest(bytes), size: bytes.length, bytes };
}
export async function storeAttachments(
  db: Db,
  files: ReturnType<typeof rawAttachment>[],
) {
  for (const { hash, bytes } of files) await blobStore(db).put(hash, bytes);
  return files.map(({ path, hash, size, executable }) => ({
    path,
    hash,
    size,
    executable,
  }));
}

export async function resolveText(
  db: Db,
  files: (
    { path: string; executable?: boolean; content: string } | Attachment
  )[],
  caller?: Access,
) {
  const refs = files.filter((f) => "hash" in f);
  if (!refs.length) return files.filter((f) => "content" in f);
  if (files.length > fileLimits.files)
    throw new SkillError(400, limitMessage("files", storageLimits));
  if (refs.reduce((sum, f) => sum + f.size, 0) > blobStore(db).limits.total)
    throw new SkillError(413, limitMessage("total", storageLimits));
  if (caller)
    for (const hash of [...new Set(refs.map((f) => f.hash))].sort())
      await lockBlob(db, hash);
  const rows = await db
    .select({ hash: blob.hash, content: blob.content, size: blob.size })
    .from(blob)
    .where(
      and(
        eq(blob.binary, false),
        caller ? await visibleBlob(db, caller) : undefined,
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
    return { path: f.path, executable: f.executable, content: row.content };
  });
}
