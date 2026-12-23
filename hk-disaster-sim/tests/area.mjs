// Loads the Central area (833000-837000 E, 814000-817000 N) from the map tiles, for the tests
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
export const nx = 800, ny = 600, n = nx * ny;
export const z = new Float32Array(n).fill(-8), flags = new Uint8Array(n).fill(1), raw = [];
for (let j = 0; j < 3; j++) for (let i = 0; i < 4; i++) {
  const b = gunzipSync(readFileSync(new URL(`../data/tiles/${833 + i}_${816 - j}.tile`, import.meta.url)));
  const len = b.readUInt32LE(0), first = raw.length;
  for (const q of JSON.parse(b.subarray(4, 4 + len).toString()).b) {
    raw.push({ ...q, p: q.p === undefined ? -1 : q.p + first, x: i * 1000 + q.r[0][0] / 10 - 2000, y: j * 1000 + q.r[0][1] / 10 - 1500 });
  }
  for (let r = 0; r < 200; r++) for (let c = 0; c < 200; c++) {
    const k = (j * 200 + r) * nx + i * 200 + c, o = r * 200 + c;
    flags[k] = b[4 + len + 80000 + o]; z[k] = flags[k] & 1 ? -8 : b.readInt16LE(4 + len + o * 2) / 10;
  }
}
