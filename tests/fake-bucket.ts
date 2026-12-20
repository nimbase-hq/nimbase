import { AwsClient } from "aws4fetch";
import { createServer } from "node:http";
import { once } from "node:events";
export async function fakeBucket() {
  const objects = new Map<string, Buffer>();
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, "http://localhost");
    if (
      !req.headers.authorization &&
      !url.searchParams.has("X-Amz-Signature")
    ) {
      res.writeHead(403).end();
      return;
    }
    const path = url.pathname;
    const key = path + url.search;
    if (req.method === "PUT" && url.searchParams.has("X-Amz-Signature")) {
      const signed = new URL(req.url!, "http://" + req.headers.host);
      const signature = signed.searchParams.get("X-Amz-Signature");
      signed.searchParams.delete("X-Amz-Signature");
      const client = new AwsClient({
        accessKeyId: "fixture-access",
        secretAccessKey: "fixture-secret-key",
        service: "s3",
        region: "auto",
      });
      const checked = await client.sign(signed, {
        method: "PUT",
        headers: {
          "content-type": req.headers["content-type"] ?? "",
          "content-length": req.headers["content-length"] ?? "",
        },
        aws: {
          datetime: signed.searchParams.get("X-Amz-Date")!,
          signQuery: true,
          allHeaders: true,
        },
      });
      if (
        new URL(checked.url).searchParams.get("X-Amz-Signature") !== signature
      ) {
        res.writeHead(403).end();
        return;
      }
    }
    if (req.method === "PUT") {
      const parts = [];
      for await (const part of req) parts.push(part);
      const copy = req.headers["x-amz-copy-source"];
      objects.set(
        url.searchParams.has("X-Amz-Signature") ? path : key,
        copy ? objects.get(String(copy))! : Buffer.concat(parts),
      );
      res.end();
      return;
    }
    if (req.method === "DELETE") {
      objects.delete(path);
      res.end();
      return;
    }
    const data = objects.get(
      url.searchParams.has("X-Amz-Signature") ? path : key,
    );
    if (!data) {
      res.writeHead(404).end();
      return;
    }
    res.setHeader("etag", '"fixture"');
    res.setHeader("Content-Length", data.length);
    res.end(data);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw Error();
  return {
    endpoint: "http://127.0.0.1:" + address.port,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
