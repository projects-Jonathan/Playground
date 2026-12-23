import { MeshoptDecoder } from "../lib/meshopt_decoder.js";
// One map tile: its buildings, ground heights and flags, and (with `shapes`) the buildings' real shapes:
// `v` = x, z from the tile's north-west corner and height in decimetres (4 numbers a vertex), `f` = triangles.
export const DATA = new URL("../data/", import.meta.url).href;

export const BRIDGE = 3; // building types: 0 podium, 1 tower, 2 shed or open structure, 3 bridge

// Goes into every address, so that a browser never mixes saved files of an older map with newer ones
export const map = { version: "" };

export async function unzip(name) {
  const get = () => fetch(`${DATA}${name}?v=${map.version}`, { signal: AbortSignal.timeout(60000) });
  const r = await get().catch(get);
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
  const len = new Uint32Array(buf, 0, 1)[0], { b: list, r: roads, c: shore, w: wet } = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, len))), at = 4 + len + T * T * 3, mid = at + (shore ? 160000 : 0), end = mid + (wet ? 160000 : 0);
  if (real) shapesOf(real, 0, list.filter((q) => q.m));
  if (buf.byteLength > end) shapesOf(buf, end, list.filter((q) => q.t === BRIDGE)); // always in their real shape
  const dm = new Int16Array(buf, 4 + len, T * T), flags = new Uint8Array(buf, 4 + len + T * T * 2, T * T);
  // distance to the coastline, coded like the roads below; without one the tile is all land or all sea
  const coast = shore ? new Uint8Array(buf, at, 160000) : new Uint8Array(160000).fill(flags[0] & 1 ? 0 : 255);
  const lakes = wet ? new Uint8Array(buf, mid, 160000) : null; // likewise, 128 and up in the water
  return { list, roads, dm, flags, coast, lakes, shore: !!shore };
}

// Draws roads into a raster of 2.5 m pixels as the distance to the road's edge: 128 on the edge, 16 a metre.
// `at` = index of the tile's first pixel, `row` = pixels in a row, `step` = bytes in a pixel.
export const ROAD_PIXELS = 400;
export function drawRoads(roads, out, at, row, step) {
  const N = ROAD_PIXELS;
  for (const q of roads) {
    const half = q[0] / 20;
    let x0 = q[1] / 10, y0 = q[2] / 10;
    for (let k = 3; k < q.length; k += 2) {
      const x1 = x0 + q[k] / 10, y1 = y0 + q[k + 1] / 10, dx = x1 - x0, dy = y1 - y0, l = dx * dx + dy * dy || 1e-9, m = half + 8;
      const c0 = Math.max(0, Math.floor((Math.min(x0, x1) - m) / 2.5)), c1 = Math.min(N - 1, Math.ceil((Math.max(x0, x1) + m) / 2.5));
      const r0 = Math.max(0, Math.floor((Math.min(y0, y1) - m) / 2.5)), r1 = Math.min(N - 1, Math.ceil((Math.max(y0, y1) + m) / 2.5));
      for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) {
        const x = (c + 0.5) * 2.5 - x0, y = (r + 0.5) * 2.5 - y0, t = Math.max(0, Math.min(1, (x * dx + y * dy) / l));
        const v = Math.min(255, 128 - (Math.hypot(x - t * dx, y - t * dy) - half) * 16), i = (at + r * row + c) * step;
        if (v > out[i]) out[i] = v;
      }
      x0 = x1; y0 = y1;
    }
  }
}

// Upright quads along the coastline, from the land's edge down into the sea: x, z in dm from the tile's corner, height in dm
export function seaWall(coast, dm) {
  const N = ROAD_PIXELS, out = [], h = (x, y) => {
    const a = Math.max(0, Math.min(198.999, x / 5 - 0.5)), b = Math.max(0, Math.min(198.999, y / 5 - 0.5)), c = a | 0, r = b | 0, u = a - c, v = b - r, i = r * 200 + c;
    const q = [dm[i], dm[i + 1], dm[i + 200], dm[i + 201]], m = Math.max(...q); // never down to the sea bed
    for (let k = 0; k < 4; k++) if (q[k] < 0) q[k] = m;
    return (q[0] * (1 - u) + q[1] * u) * (1 - v) + (q[2] * (1 - u) + q[3] * u) * v;
  };
  const px = (k) => (k + 0.5) * 2.5;
  for (let r = -1; r < N; r++) for (let c = -1; c < N; c++) { // where the line crosses each square of four pixels
    const r0 = Math.max(r, 0), r1 = Math.min(r + 1, N - 1), c0 = Math.max(c, 0), c1 = Math.min(c + 1, N - 1);
    const v = [coast[r0 * N + c0] - 128, coast[r0 * N + c1] - 128, coast[r1 * N + c1] - 128, coast[r1 * N + c0] - 128];
    const s = v.map((q) => q >= 0);
    if (s[0] === s[1] && s[1] === s[2] && s[2] === s[3]) continue;
    const X = [px(c), px(c + 1), px(c + 1), px(c)], Y = [px(r), px(r), px(r + 1), px(r + 1)], p = [];
    for (let k = 0; k < 4; k++) { const l = (k + 1) % 4; if (s[k] !== s[l]) { const f = v[k] / (v[k] - v[l]); p.push([X[k] + (X[l] - X[k]) * f, Y[k] + (Y[l] - Y[k]) * f]); } }
    for (let k = 0; k + 1 < p.length; k += 2) { const [a, b] = [p[k], p[k + 1]]; out.push(a[0] * 10, a[1] * 10, h(...a), b[0] * 10, b[1] * 10, h(...b)); }
  }
  return out;
}

// For shading hills: the slope (in the finer 5 m grid) and whether a place lies in a hollow or on a ridge
export function relief(dm, nx, ny, out = new Uint8Array(nx * ny * 4)) {
  const y = (r, c) => dm[(r < 0 ? 0 : r >= ny ? ny - 1 : r) * nx + (c < 0 ? 0 : c >= nx ? nx - 1 : c)];
  for (let r = 0, i = 0; r < ny; r++) for (let c = 0; c < nx; c++, i++) {
    const h = dm[i], l = c ? 1 : 0, e = c < nx - 1 ? 1 : 0, u = r ? 1 : 0, d = r < ny - 1 ? 1 : 0;
    const gx = (dm[i + e] - dm[i - l]) / ((e + l) * 50), gz = (dm[i + d * nx] - dm[i - u * nx]) / ((d + u) * 50), m = 1 / Math.hypot(gx, 1, gz);
    let k = 0;
    for (const s of [3, 7]) { // near the tile's edge the far neighbour is missing on both sides, so that nothing shows there
      const a = Math.min(s, c, nx - 1 - c), b = Math.min(s, r, ny - 1 - r);
      k += (2 * h - y(r, c - a) - y(r, c + a)) / s + (2 * h - y(r - b, c) - y(r + b, c)) / s;
    }
    out[i * 4] = 127.5 - gx * m * 127; out[i * 4 + 1] = 127.5 - gz * m * 127; out[i * 4 + 2] = 128 + (120 * k) / (45 + Math.abs(k)); out[i * 4 + 3] = 255;
  }
  return out;
}
