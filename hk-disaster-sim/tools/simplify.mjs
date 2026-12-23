// Mesh work for shapes.py (needs `npm install meshoptimizer` in data-raw/)
//   node simplify.mjs simplify in out   thin out the building meshes, keeping their shape
//   node simplify.mjs encode in dir     write one compressed shape file per map tile (add "raw" for no gzip)
import { readFileSync, openSync, writeSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { gzipSync } from "node:zlib";
const lib = createRequire(new URL("../data-raw/", import.meta.url)).resolve("meshoptimizer").replace(/\\/g, "/");
const { MeshoptSimplifier: S, MeshoptEncoder: E } = await import("file:///" + lib);
await S.ready; await E.ready;
const [, , mode, from, to, extra] = process.argv, ERROR = +extra || 0.1; // metres
const file = readFileSync(from), b = file.buffer.slice(file.byteOffset, file.byteOffset + file.length);
let o = 4;
const count = new Uint32Array(b, 0, 1)[0], ints = (n) => { const r = new Uint32Array(b, o, n); o += n * 4; return r; };
const bytes = (a) => new Uint8Array(a.buffer, a.byteOffset, a.byteLength);

if (mode === "simplify") {
  const out = openSync(to, "w");
  for (let k = 0; k < count; k++) {
    const [nv, ni] = ints(2), v = new Float32Array(b, o, nv * 3); o += nv * 12;
    const f = ints(ni);
    let [r] = S.simplify(f, v, 3, 0, ERROR, ["ErrorAbsolute", "Prune"]);
    r = (r.length ? r : f).slice();
    const [map, n] = S.compactMesh(r), w = new Float32Array(n * 3);
    map.forEach((q, p) => { if (q !== 0xffffffff) w.set(v.subarray(p * 3, p * 3 + 3), q * 3); });
    writeSync(out, bytes(Uint32Array.of(n, r.length))); writeSync(out, bytes(w)); writeSync(out, bytes(r));
  }
} else {
  // file: buildings, vertices, indices, index bytes (uint32); vertices and indices of each building; the two streams
  for (let k = 0; k < count; k++) {
    const [e, n, m] = ints(3), sizes = [], V = [], F = [];
    let base = 0;
    for (let i = 0; i < m; i++) {
      const [nv, ni] = ints(2), v = new Int32Array(b, o, nv * 3); o += nv * 12;
      const f = ints(ni).slice(), [map, u] = E.reorderMesh(f, true, true), w = new Int16Array(u * 4);
      map.forEach((q, p) => { if (q !== 0xffffffff) for (let c = 0; c < 3; c++) w[q * 4 + c] = v[p * 3 + c]; });
      V.push(w); F.push(f.map((x) => x + base)); base += u; sizes.push(u, ni);
    }
    const nf = F.reduce((a, f) => a + f.length, 0), all = new Uint32Array(nf), pos = new Int16Array(base * 4);
    let p = 0, q = 0;
    F.forEach((f, i) => { all.set(f, p); p += f.length; pos.set(V[i], q); q += V[i].length; });
    const ix = E.encodeIndexBuffer(bytes(all), nf, 4), vx = E.encodeVertexBuffer(bytes(pos), base, 8);
    const packed = Buffer.concat([bytes(Uint32Array.of(m, base, nf, ix.length, ...sizes)), ix, vx]);
    writeFileSync(`${to}/${e}_${n}.shape`, extra === "raw" ? packed : gzipSync(packed, { level: 9 }));
  }
}
