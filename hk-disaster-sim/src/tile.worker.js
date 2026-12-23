import { ShapeUtils, Vector2 } from "../lib/three.core.js"; // import maps do not reach workers
import { BRIDGE, drawRoads, map, readTile, relief, seaWall } from "./tile.js";
// Builds the drawable meshes of one 1 km map tile, off the main thread.
const T = 200, G = 101, SH = 400; // ground cells, ground vertices and shadow pixels per side
const META = 8; // numbers per building: centre x, z, base, height, type, parent, tint (2 = carries a road), size
const SUN = [1600, 2600, 1500];

onmessage = async ({ data: { id, shapes, only, version } }) => {
  map.version = version;
  try {
    const { list, roads, dm, coast, lakes, shore } = await readTile(id, shapes), { top, ...b } = buildings(list), out = { id, shapes, ...b };
    if (!only) Object.assign(out, ground(dm), { shade: shadows(top, dm, roads, coast, lakes), relief: relief(dm, T, T), quay: quay(shore ? seaWall(coast, dm) : []) }); // `only`: just the buildings, in a finer or coarser form
    postMessage(out, Object.values(out).filter((v) => v.buffer).map((v) => v.buffer));
  } catch (e) { postMessage({ id, error: String(e.message ?? e) }); }
};

// A 10 m grid in decimetres from the tile's centre, plus a skirt that hides cracks between tiles
function ground(dm) {
  const n = G * G, land = new Int16Array((n + G * 4) * 4), normal = new Int8Array((n + G * 4) * 4), y = new Float32Array(n);
  const cl = (v) => (v < 0 ? 0 : v > T - 1 ? T - 1 : v);
  for (let r = 0; r < G; r++) for (let c = 0; c < G; c++) {
    const a = cl(r * 2 - 1) * T, b = cl(r * 2) * T, p = cl(c * 2 - 1), q = cl(c * 2);
    y[r * G + c] = (dm[a + p] + dm[a + q] + dm[b + p] + dm[b + q]) / 4;
  }
  const put = (k, r, c, drop) => {
    const i = r * G + c, l = Math.max(c - 1, 0), e = Math.min(c + 1, G - 1), u = Math.max(r - 1, 0), d = Math.min(r + 1, G - 1);
    const nx = (y[r * G + l] - y[r * G + e]) / ((e - l) * 100), nz = (y[u * G + c] - y[d * G + c]) / ((d - u) * 100), m = 127 / Math.hypot(nx, 1, nz);
    // the outer row reaches 3 m into the next tile
    land.set([c * 100 - 5000 + (c ? (c === G - 1 ? 30 : 0) : -30), y[i] - drop, r * 100 - 5000 + (r ? (r === G - 1 ? 30 : 0) : -30), 0], k * 4);
    normal.set([nx * m, m, nz * m, 0], k * 4);
  };
  let k = 0;
  for (let r = 0; r < G; r++) for (let c = 0; c < G; c++) put(k++, r, c, 0);
  for (let i = 0; i < G; i++) put(k++, 0, i, 200);
  for (let i = 0; i < G; i++) put(k++, G - 1, i, 200);
  for (let i = 0; i < G; i++) put(k++, i, 0, 200);
  for (let i = 0; i < G; i++) put(k++, i, G - 1, 200);
  return { land, normal };
}

// The sea wall, in decimetres from the tile's centre
function quay(q) {
  const out = new Int16Array((q.length / 6) * 18);
  for (let i = 0, k = 0; i < q.length; i += 6) {
    const [x0, z0, y0, x1, z1, y1] = q.slice(i, i + 6).map(Math.round), a = [x0 - 5000, y0, z0 - 5000], b = [x1 - 5000, y1, z1 - 5000], c = [a[0], -40, a[2]], d = [b[0], -40, b[2]];
    for (const v of [a, c, b, b, c, d]) { out.set(v, k); k += 3; }
  }
  return out;
}

function buildings(list) {
  const top = new Float32Array(SH * SH).fill(-1e4), all = [], meta = new Float32Array(list.length * META);
  let seed = 12345;
  list.forEach((b, i) => {
    const rings = b.r.map((q) => { let x = 0, y = 0; const o = []; for (let k = 0; k < q.length; k += 2) o.push(new Vector2((x += q[k]), (y += q[k + 1]))); return o; });
    let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
    for (const p of rings[0]) { x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y); }
    const h = Math.max(2, b.h);
    seed = (seed * 16807) % 2147483647;
    if (b.t !== BRIDGE) fill(top, rings[0], b.b + h, x0, x1, y0, y1);
    meta.set([(x0 + x1) / 20 - 500, (y0 + y1) / 20 - 500, b.b, h, b.t, b.p ?? -1, b.d ? 2 : (seed % 100) / 100, Math.hypot(x1 - x0, y1 - y0) / 20], i * META);
    all.push({ i, rings, v: b.v, f: b.f, at: b.first, lo: (b.p === undefined ? b.b - 4 : b.b - 0.5) * 10, hi: (b.b + h) * 10, size: Math.max(h, Math.min(60, Math.hypot(x1 - x0, y1 - y0) / (b.t === BRIDGE ? 80 : 30))) });
  });
  all.sort((a, b) => b.size - a.size); // biggest first: far away only the start of the list is drawn
  const pos = [], idx = [], sizes = new Float32Array(all.length), ends = new Uint32Array(all.length);
  let v = 0;
  all.forEach((b, k0) => {
    const first = v;
    if (b.f) { // its real shape
      for (let k = 0; k < b.v.length; k += 4) {
        pos.push(b.v[k] - 5000, b.v[k + 2], b.v[k + 1] - 5000, b.i); v++;
      }
      for (const k of b.f) idx.push(first + k - b.at);
      sizes[k0] = b.size; ends[k0] = idx.length;
      return;
    }
    for (const ring of b.rings) {
      const s = v, m = ring.length;
      for (const p of ring) { pos.push(p.x - 5000, b.lo, p.y - 5000, b.i, p.x - 5000, b.hi, p.y - 5000, b.i); v += 2; }
      for (let k = 0; k < m; k++) { const a = s + k * 2, c = s + ((k + 1) % m) * 2; idx.push(a, c, a + 1, a + 1, c, c + 1); }
    }
    for (const f of ShapeUtils.triangulateShape(b.rings[0], b.rings.slice(1))) idx.push(first + f[0] * 2 + 1, first + f[1] * 2 + 1, first + f[2] * 2 + 1);
    sizes[k0] = b.size; ends[k0] = idx.length;
  });
  return { walls: Int16Array.from(pos), index: v < 65536 ? Uint16Array.from(idx) : Uint32Array.from(idx), sizes, ends, meta, top };
}

function fill(top, q, hi, x0, x1, y0, y1) {
  const s = 10000 / SH, m = q.length;
  for (let r = Math.max(0, (y0 / s) | 0); r <= Math.min(SH - 1, (y1 / s) | 0); r++) for (let c = Math.max(0, (x0 / s) | 0); c <= Math.min(SH - 1, (x1 / s) | 0); c++) {
    const x = (c + 0.5) * s, y = (r + 0.5) * s;
    let inside = false;
    for (let k = 0, l = m - 1; k < m; l = k++) if (q[k].y > y !== q[l].y > y && x < ((q[l].x - q[k].x) * (y - q[k].y)) / (q[l].y - q[k].y) + q[k].x) inside = !inside;
    if (inside && hi > top[r * SH + c]) top[r * SH + c] = hi;
  }
}

// Shadows of the buildings on the ground: from each point walk towards the sun
function shadows(top, dm, roads, coast, lakes) { // four bytes a pixel: light, road, coast, lake
  const out = new Uint8Array(SH * SH * 4), cell = 1000 / SH, l = Math.hypot(SUN[0], SUN[2]), dx = SUN[0] / l, dz = SUN[2] / l, up = (SUN[1] / l) * cell;
  for (let i = 0; i < out.length; i += 4) { out[i] = 255; out[i + 3] = lakes ? lakes[i >> 2] : 0; out[i + 2] = coast[i >> 2]; }
  drawRoads(roads, out.subarray(1), 0, SH, 4);
  let max = -1e4;
  for (const v of top) if (v > max) max = v;
  for (let r = 0; r < SH; r++) for (let c = 0; c < SH; c++) {
    let y = dm[(r >> 1) * T + (c >> 1)] / 10;
    if (y < 0) continue;
    for (let k = 1; (y += up) < max; k++) {
      const q = Math.round(c + dx * k), p = Math.round(r + dz * k);
      if (q >= SH || p >= SH) break;
      if (top[p * SH + q] > y) { out[(r * SH + c) * 4] = 0; break; }
    }
  }
  return out;
}
