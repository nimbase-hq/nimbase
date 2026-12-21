import { gzipSync } from "node:zlib";
export function gzipTar(entries: [string, string, string?, number?][]) {
  const blocks = entries.flatMap(([path, content, type, mode = 0o644]) => {
    const header = Buffer.alloc(512);
    header.write(path);
    header.write(mode.toString(8), 100);
    const data = Buffer.from(content);
    header.write(data.length.toString(8).padStart(11, "0"), 124);
    header.fill(32, 148, 156);
    header.write(type ?? "0", 156);
    header.write(
      header
        .reduce((a, b) => a + b, 0)
        .toString(8)
        .padStart(6, "0") + "\0",
      148,
    );
    return [header, data, Buffer.alloc((512 - (data.length % 512)) % 512)];
  });
  return new Uint8Array(
    gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)])),
  );
}
