import { fakeBucket } from "./fake-bucket.js";
import { randomUUID, createHash } from "node:crypto";
import { test, expect } from "vitest";
import { bucket } from "../server/s3.js";
import { env } from "../server/env.js";
import { fileLimits } from "../shared/file-limits.js";
const accessKeyId = "fixture-access",
  secretAccessKey = "fixture-secret-key";
async function exercise(endpoint: string, real = false) {
  const store = bucket({
    ...env,
    S3_ENDPOINT: endpoint,
    S3_BUCKET: "test-" + randomUUID(),
    S3_ACCESS_KEY_ID: real
      ? (process.env.S3_TEST_ACCESS_KEY_ID ?? accessKeyId)
      : accessKeyId,
    S3_SECRET_ACCESS_KEY: real
      ? (process.env.S3_TEST_SECRET_ACCESS_KEY ?? secretAccessKey)
      : secretAccessKey,
    S3_REGION: process.env.S3_TEST_REGION ?? "auto",
  })!;
  const bytes = new Uint8Array([0, 1, 2, 3]);
  const hash = createHash("sha256").update(bytes).digest("hex");
  const target = await store.upload("fern", hash, bytes.length);
  expect(new URL(target.url).pathname).toMatch(
    new RegExp("/uploads/fern/" + hash + "$"),
  );
  expect(new URL(target.url).searchParams.get("X-Amz-Expires")).toBe("900");
  expect(
    (
      await fetch(target.url, {
        method: "PUT",
        headers: { ...target.headers, "Content-Length": "1" },
        body: new Uint8Array([7]),
      })
    ).ok,
  ).toBe(false);
  const send = async (body: Uint8Array) =>
    expect(
      (await fetch(target.url, { ...target, body: new Uint8Array(body) })).ok,
    ).toBe(true);
  expect(
    new URL(target.url).searchParams.get("X-Amz-SignedHeaders")?.split(";"),
  ).toContain("content-length");
  await send(new Uint8Array([7, 7, 7, 7]));
  await expect(store.promote("fern", hash, fileLimits)).rejects.toThrow(
    "hash mismatch",
  );
  expect(await store.promote("fern", hash, fileLimits)).toBeUndefined();
  await send(bytes);
  await expect(
    store.promote("fern", hash, { ...fileLimits, attachment: 2 }),
  ).rejects.toThrow("Prepare and upload again");
  expect(await store.promote("fern", hash, fileLimits)).toBeUndefined();
  await send(bytes);
  expect(await store.promote("moss", hash, fileLimits)).toBeUndefined();
  const result = await store.promote("fern", hash, fileLimits);
  expect(result?.size).toBe(4);
  await result!.remove();
  const redirect = await store.download(hash, "icon.bin");
  expect(redirect.status).toBe(302);
  const url = new URL(redirect.headers.get("location")!);
  expect(url.searchParams.get("X-Amz-Expires")).toBe("300");
  expect(new Uint8Array(await (await fetch(url)).arrayBuffer())).toEqual(bytes);
}
test.skipIf(!process.env.S3_TEST_ENDPOINT)(
  "promotes and downloads against a configured bucket",
  () => exercise(process.env.S3_TEST_ENDPOINT!, true),
);
test("promotes only a verified object from the caller's upload folder", async () => {
  const fake = await fakeBucket();
  try {
    await exercise(fake.endpoint);
  } finally {
    await fake.close();
  }
});
