import { z } from "zod";
const positive = z.number().int().positive();
export const limitsSchema = z.object({
  files: positive,
  text: positive,
  attachment: positive,
  total: positive,
});
export const megabyte = 1048576;
export const fileLimits = {
  files: 500,
  text: megabyte,
  attachment: 3 * megabyte,
  total: 25 * megabyte,
};
export function environmentFile(path: string) {
  return /(?:^|\/)\.env(?:\.|$)/i.test(path);
}
export function fileText(bytes: Uint8Array) {
  if (bytes.length > fileLimits.text || bytes.includes(0)) return;
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      bytes,
    );
  } catch {
    return;
  }
}

export function limitMessage(
  key: keyof typeof fileLimits,
  limits = fileLimits,
) {
  if (key === "files") return "Use at most " + limits.files + " files.";
  const subject = { text: "file", attachment: "attachment", total: "version" }[
    key
  ];
  return "Keep each " + subject + " within " + limits[key] / megabyte + " MB.";
}
