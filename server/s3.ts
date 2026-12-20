import { AwsClient } from "aws4fetch";
import { createHash } from "node:crypto";
import type { env } from "./env.js";
import { SkillError } from "./skills.js";
import { fileText, fileLimits, limitMessage } from "../shared/file-limits.js";

export function bucket(settings: typeof env) {
  const {
    S3_ENDPOINT: endpoint,
    S3_BUCKET: name,
    S3_ACCESS_KEY_ID: accessKeyId,
    S3_SECRET_ACCESS_KEY: secretAccessKey,
  } = settings;
  if (!endpoint || !name || !accessKeyId || !secretAccessKey) return;
  const client = new AwsClient({
    accessKeyId,
    secretAccessKey,
    service: "s3",
    region: settings.S3_REGION,
  });
  const root = new URL(endpoint);
  if (!settings.S3_FORCE_PATH_STYLE) root.hostname = name + "." + root.hostname;
  root.pathname =
    root.pathname.replace(/\/$/, "") +
    (settings.S3_FORCE_PATH_STYLE ? "/" + encodeURIComponent(name) : "") +
    "/";
  async function checked(response: Response) {
    if (!response.ok)
      throw new SkillError(
        502,
        "Bucket request failed (" + response.status + ").",
      );
    return response;
  }
  async function setup() {
    const head = await client.fetch(root, { method: "HEAD" });
    if (head.status === 404) {
      const region = settings.S3_REGION;
      const body = ["auto", "us-east-1"].includes(region)
        ? undefined
        : '<CreateBucketConfiguration xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><LocationConstraint>' +
          region +
          "</LocationConstraint></CreateBucketConfiguration>";
      const created = await client.fetch(root, { method: "PUT", body });
      if (created.status === 409)
        await checked(await client.fetch(root, { method: "HEAD" }));
      else await checked(created);
    } else if (head.status !== 403) await checked(head);
    const origin = new URL(settings.APP_URL).origin;
    for (const [key, rootTag, rule, id] of [
      [
        "cors",
        "CORSConfiguration",
        "CORSRule",
        "nimbase-" +
          createHash("sha256").update(origin).digest("hex").slice(0, 16),
      ],
      ["lifecycle", "LifecycleConfiguration", "Rule", "nimbase-expire-uploads"],
    ]) {
      try {
        const url = new URL("?" + key, root);
        const response = await client.fetch(url);
        const existing =
          response.status === 404 ? "" : await (await checked(response)).text();
        const marker = "<ID>" + id + "</ID>";
        if (existing.includes(marker)) continue;
        const end = "</" + rootTag + ">";
        if (existing && !existing.trimEnd().endsWith(end)) throw Error();
        const body =
          key === "cors"
            ? "<AllowedOrigin>" +
              origin +
              "</AllowedOrigin><AllowedMethod>GET</AllowedMethod><AllowedMethod>HEAD</AllowedMethod><AllowedMethod>PUT</AllowedMethod><AllowedHeader>Content-Type</AllowedHeader><ExposeHeader>ETag</ExposeHeader>"
            : "<Filter><Prefix>uploads/</Prefix></Filter><Status>Enabled</Status><Expiration><Days>1</Days></Expiration>";
        const xml =
          (existing
            ? existing.trimEnd().slice(0, -end.length)
            : "<" +
              rootTag +
              ' xmlns="http://s3.amazonaws.com/doc/2006-03-01/">') +
          "<" +
          rule +
          ">" +
          marker +
          body +
          "</" +
          rule +
          ">" +
          end;
        await checked(
          await client.fetch(url, {
            method: "PUT",
            headers: {
              "Content-MD5": createHash("md5").update(xml).digest("base64"),
            },
            body: xml,
          }),
        );
      } catch {
        console.warn("Could not configure bucket " + key + ".");
      }
    }
  }
  let ready: Promise<void> | undefined;
  async function init() {
    await (ready ??= setup().catch((e) => {
      ready = undefined;
      throw e;
    }));
  }
  async function request(key: string, options?: RequestInit) {
    await init();
    return client.fetch(new URL(key, root), options);
  }
  async function signed(
    key: string,
    method: string,
    filename?: string,
    size?: number,
  ) {
    await init();
    const url = new URL(key, root);
    url.searchParams.set("X-Amz-Expires", method === "PUT" ? "900" : "300");
    if (filename)
      url.searchParams.set(
        "response-content-disposition",
        "attachment; filename*=UTF-8''" +
          encodeURIComponent(filename).replace(
            /['()*]/g,
            (c) => "%" + c.charCodeAt(0).toString(16),
          ),
      );
    const headers: Record<string, string> =
      method === "PUT" ? { "Content-Type": "application/octet-stream" } : {};
    if (size !== undefined) headers["Content-Length"] = String(size);
    return {
      method,
      headers,
      url: (
        await client.sign(url, {
          method,
          headers,
          aws: { signQuery: true, allHeaders: true },
        })
      ).url.replaceAll("+", "%20"),
    };
  }
  const temporary = (user: string, hash: string) =>
    "uploads/" + encodeURIComponent(user) + "/" + hash;
  return {
    upload: (user: string, hash: string, size: number) =>
      signed(temporary(user, hash), "PUT", undefined, size),
    download: async (hash: string, filename: string) =>
      Response.redirect(
        (await signed("blobs/" + hash, "GET", filename)).url,
        302,
      ),
    get: async (hash: string) => checked(await request("blobs/" + hash)),
    put: async (hash: string, bytes: Buffer) =>
      checked(
        await request("blobs/" + hash, {
          method: "PUT",
          body: new Uint8Array(bytes),
        }),
      ),
    removeTemporary: async (user: string, hash: string) =>
      checked(await request(temporary(user, hash), { method: "DELETE" })),
    removeBlob: async (hash: string) =>
      checked(await request("blobs/" + hash, { method: "DELETE" })),
    async promote(
      user: string,
      hash: string,
      limits: typeof fileLimits,
      expectedSize?: number,
    ) {
      const key = temporary(user, hash);
      const remove = async () =>
        checked(await request(key, { method: "DELETE" }));
      const head = await request(key, { method: "HEAD" });
      if (head.status === 404) return;
      await checked(head);
      const oversized = async () => {
        await remove();
        throw new SkillError(
          413,
          limitMessage("attachment", limits) + " Prepare and upload again.",
        );
      };
      if (Number(head.headers.get("content-length")) > limits.attachment)
        await oversized();
      const response = await checked(await request(key));
      const etag = response.headers.get("etag");
      if (!etag || !response.body)
        throw new SkillError(502, "Missing bucket object metadata.");
      const digest = createHash("sha256");
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const part of response.body as unknown as AsyncIterable<Uint8Array>) {
        size += part.length;
        if (size > limits.attachment) await oversized();
        digest.update(part);
        if (size <= limits.text) chunks.push(Buffer.from(part));
      }
      if (expectedSize !== undefined && size !== expectedSize) {
        await remove();
        throw new SkillError(400, "Upload size mismatch.");
      }
      if (digest.digest("hex") !== hash) {
        await remove();
        throw new SkillError(
          400,
          "Attachment hash mismatch. Prepare and upload again.",
        );
      }
      const text =
        size <= limits.text ? fileText(Buffer.concat(chunks)) : undefined;
      if (text === undefined) {
        const copy = await checked(
          await request("blobs/" + hash, {
            method: "PUT",
            headers: {
              "x-amz-copy-source": "/" + name + "/" + key,
              "x-amz-copy-source-if-match": etag,
            },
          }),
        );
        if (/<Error(?:\s|>)/.test(await copy.text()))
          throw new SkillError(502, "Bucket copy failed. Try again.");
      }
      return { size, text, remove };
    },
  };
}
