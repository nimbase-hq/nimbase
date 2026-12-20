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
