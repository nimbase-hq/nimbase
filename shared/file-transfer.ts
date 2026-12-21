import { z } from "zod";
import { blobRef } from "./skills.js";
import { fileLimits } from "./file-limits.js";

export const uploadTargets = z.array(
  z.union([
    z.object({ hash: z.string(), stored: z.literal(true) }),
    z.object({
      hash: z.string(),
      target: z.object({
        method: z.string(),
        url: z.string(),
        headers: z.record(z.string(), z.string()),
      }),
    }),
  ]),
);
type UploadTarget = Extract<
  z.infer<typeof uploadTargets>[number],
  { target: unknown }
>["target"];
type TextFile = { path: string; executable?: boolean; content: string };
export async function prepareFiles(
  files: TextFile[],
  attachments: { path: string; executable?: boolean; bytes: Uint8Array }[],
  prepare: (refs: z.infer<typeof blobRef>[]) => Promise<unknown>,
  upload: (target: UploadTarget, bytes: Uint8Array) => Promise<void>,
) {
  const encoder = new TextEncoder();
  const separateText =
    encoder.encode(JSON.stringify(files)).length > fileLimits.attachment;
  const payloads = new Map<string, Uint8Array>();
  async function ref({
    path,
    bytes,
    executable,
  }: {
    path: string;
    executable?: boolean;
    bytes: Uint8Array;
  }) {
    const digest = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes));
    const hash = Array.from(new Uint8Array(digest), (b) =>
      b.toString(16).padStart(2, "0"),
    ).join("");
    payloads.set(hash, bytes);
    return { path, executable, hash, size: bytes.length };
  }
  const manifest = {
    files: separateText
      ? await Promise.all(
          files.map((f) =>
            ref({
              executable: f.executable,
              path: f.path,
              bytes: encoder.encode(f.content),
            }),
          ),
        )
      : files,
    attachments: await Promise.all(attachments.map(ref)),
  };
  if (payloads.size) {
    const targets = uploadTargets.parse(
      await prepare(
        Array.from(payloads, ([hash, bytes]) => ({ hash, size: bytes.length })),
      ),
    );
    for (const row of targets) {
      if ("target" in row) await upload(row.target, payloads.get(row.hash)!);
    }
  }
  return manifest;
}
