import { strFromU8 } from "fflate";
export function zipModes(bytes: Uint8Array) {
  const modes = new Map<string, boolean>();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const short = (i: number) => view.getUint16(i, true);
  const word = (i: number) => view.getUint32(i, true);
  for (
    let end = bytes.length - 22;
    end >= Math.max(0, bytes.length - 65557);
    end--
  ) {
    if (word(end) !== 0x06054b50 || end + 22 + short(end + 20) !== bytes.length)
      continue;
    let offset = word(end + 16);
    let count = short(end + 10);
    if (end >= 20 && word(end - 20) === 0x07064b50) {
      const record = Number(view.getBigUint64(end - 12, true));
      if (record + 56 > end || word(record) !== 0x06064b50) break;
      offset = Number(view.getBigUint64(record + 48, true));
      count = Number(view.getBigUint64(record + 32, true));
    }
    for (let i = 0; i < count; i++) {
      if (offset + 46 > end || word(offset) !== 0x02014b50) break;
      const length = short(offset + 28);
      const name = bytes.subarray(offset + 46, offset + 46 + length);
      const mode = word(offset + 38) >>> 16;
      if (bytes[offset + 5] === 3 && (mode & 0o170000) === 0o100000)
        modes.set(
          strFromU8(name, !(short(offset + 8) & 0x800)),
          !!(mode & 0o100),
        );
      offset += 46 + length + short(offset + 30) + short(offset + 32);
    }
    break;
  }
  return modes;
}
