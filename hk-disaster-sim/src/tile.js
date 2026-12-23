import { MeshoptDecoder } from "../lib/meshopt_decoder.js";
// One map tile: its buildings, ground heights and flags, and (with `shapes`) the buildings' real shapes:
// `v` = x, z from the tile's north-west corner and height in decimetres (4 numbers a vertex), `f` = triangles.
export const DATA = new URL("../data/", import.meta.url).href;

export const BRIDGE = 3; // building types: 0 podium, 1 tower, 2 shed or open structure, 3 bridge

export async function unzip(name) {
  const r = await fetch(DATA + name);
  if (!r.ok) throw new Error(`${name}: ${r.status}`);
  return new Response(r.body.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
}

// Meshes packed by tools/simplify.mjs, one for each of `list`
function shapesOf(buf, start, list) {
  const [n, nv, nf, ni] = new Uint32Array(buf, start, 4), sizes = new Uint32Array(buf, start + 16, n * 2), at = start + 16 + n * 8;
  const f = new Uint32Array(nf), v = new Int16Array(nv * 4);
  MeshoptDecoder.decodeIndexBuffer(new Uint8Array(f.buffer), nf, 4, new Uint8Array(buf, at, ni));
  MeshoptDecoder.decodeVertexBuffer(new Uint8Array(v.buffer), nv, 8, new Uint8Array(buf, at + ni));
  let a = 0, b = 0;
  list.forEach((q, k) => {
    q.v = v.subarray(a * 4, (a + sizes[k * 2]) * 4); q.f = f.subarray(b, b + sizes[k * 2 + 1]); q.first = a;
    a += sizes[k * 2]; b += sizes[k * 2 + 1];
  });
}

export async function readTile(id, shapes) {
  const T = 200, [buf, real] = await Promise.all([unzip(`tiles/${id}.tile`), shapes ? unzip(`shapes/${id}.shape`) : null, MeshoptDecoder.ready]);
  const len = new Uint32Array(buf, 0, 1)[0], list = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, len))), end = 4 + len + T * T * 3;
  if (real) shapesOf(real, 0, list.filter((q) => q.m));
  if (buf.byteLength > end) shapesOf(buf, end, list.filter((q) => q.t === BRIDGE)); // always in their real shape
  return { list, dm: new Int16Array(buf, 4 + len, T * T), flags: new Uint8Array(buf, 4 + len + T * T * 2, T * T) };
}
