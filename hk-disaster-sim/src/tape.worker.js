// Keeps the recording, compressed, and works out how things looked at any moment of it.
// Each channel is a list of { t, z } in order of time; what does not change is not recorded again.
let limit = 220e6; // bytes; above this every second frame is dropped
const N = 9, SCALE = [1, 500, 500, 30000, 500, 20000, 20000, 100, 20000]; // buildings: see pack.b
let tracks = {}, base = {}, bytes = 0, sent = {}, run = 0, cache = new Map(), queue = Promise.resolve();

const short = (v) => (v > 32767 ? 32767 : v < -32768 ? -32768 : Math.round(v));
const pack = {
  // 5 cm steps, so that 1.6 km fit
  water(a) { const g = base.ground, o = new Int16Array(a.length); for (let i = 0; i < o.length; i++) o[i] = short((a[i] - g[i]) * 20); return o; },
  map(a) { const g = base.sea, n = g.length, o = new Int16Array(n * 2); for (let i = 0; i < n; i++) { o[i] = short((a[i * 2] - g[i]) * 20); o[n + i] = short(a[i * 2 + 1] * 100); } return o; },
  b(a) { const n = a.length / 16, o = new Int16Array(n * N); for (let i = 0; i < n; i++) for (let k = 0; k < N; k++) o[k * n + i] = k ? short(a[i * 16 + 3 + k] * SCALE[k]) : a[i * 16 + 3] > 0 ? 1 : 0; return o; },
  blocks: (a) => a, dust: (a) => a, far: (a) => a,
};
const KIND = { water: Int16Array, map: Int16Array, b: Int16Array, blocks: Float32Array, dust: Float32Array, far: Uint8Array };
const DELTA = { water: 1, map: 1 }; // neighbours are alike: store the differences
const pipe = async (data, s) => new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(s)).arrayBuffer());

async function put({ name, t, data }) {
  const o = pack[name](data);
  if (DELTA[name]) for (let i = o.length - 1; i > 0; i--) o[i] -= o[i - 1];
  const z = await pipe(o, new CompressionStream("deflate-raw"));
  (tracks[name] ??= []).push({ t, z }); bytes += z.length;
  if (bytes > limit) for (const l of Object.values(tracks)) for (let k = l.length - 2; k > 0; k -= 2) { bytes -= l[k].z.length; l.splice(k, 1); }
}
async function open(name, f) {
  let o = cache.get(f);
  if (!o) {
    o = new KIND[name]((await pipe(f.z, new DecompressionStream("deflate-raw"))).buffer);
    if (DELTA[name]) for (let i = 1; i < o.length; i++) o[i] += o[i - 1];
    if (cache.size > 24) cache.delete(cache.keys().next().value);
    cache.set(f, o);
  }
  return o;
}
const build = { // a, b = the frames before and after, f = how far between them
  water(a, b, f) { const g = base.ground, o = new Float32Array(a.length); for (let i = 0; i < o.length; i++) o[i] = g[i] + (a[i] < 0 || b[i] < 0 ? (f < 0.5 ? a[i] : b[i]) : a[i] + (b[i] - a[i]) * f) / 20; return o; },
  map(a, b, f) {
    const g = base.sea, n = g.length, o = new Float32Array(n * 2), q = (i) => a[i] + (b[i] - a[i]) * f;
    for (let i = 0; i < n; i++) { o[i * 2] = g[i] + (Math.abs(a[i] - b[i]) > 240 ? a[i] : q(i)) / 20; o[i * 2 + 1] = q(n + i) / 100; }
    return o;
  },
  b(a, b, f) { const o = new Float32Array(a.length), n = a.length / N; for (let k = 0; k < N; k++) for (let i = k * n; i < (k + 1) * n; i++) o[i] = (k ? a[i] + (b[i] - a[i]) * f : a[i]) / SCALE[k]; return o; },
  blocks(a, b, f) {
    const o = a.slice(), S = 15;
    for (let k = 0; k < Math.min(a.length, b.length); k += S) {
      if (a[k + 7] !== b[k + 7] || a[k + 11] !== b[k + 11] || a[k + 12] !== b[k + 12]) continue; // another block by then
      const s = a[k + 3] * b[k + 3] + a[k + 4] * b[k + 4] + a[k + 5] * b[k + 5] + a[k + 6] * b[k + 6] < 0 ? -1 : 1;
      let l = 0;
      for (let j = 0; j < 3; j++) o[k + j] += (b[k + j] - a[k + j]) * f;
      for (let j = 3; j < 7; j++) { o[k + j] += (b[k + j] * s - a[k + j]) * f; l += o[k + j] ** 2; }
      l = Math.sqrt(l) || 1; for (let j = 3; j < 7; j++) o[k + j] /= l;
    }
    return o;
  },
  dust(a, b, f) { // x, y, z, size, alpha, shade, heat; a puff only ever grows, so a smaller one is a new one
    const o = a.slice();
    for (let k = 0; k < o.length; k += 7) if (b[k + 3] >= a[k + 3] && b[k + 4] > 0 && a[k + 4] > 0) for (let j = 0; j < 7; j++) o[k + j] += (b[k + j] - a[k + j]) * f;
    return o;
  },
  far: (a) => a.slice(),
};
async function show(t) {
  const out = {}, move = [];
  for (const name of Object.keys(KIND)) {
    const l = tracks[name] ?? [];
    let a = 0, b = l.length;
    while (a < b) { const m = (a + b) >> 1; if (l[m].t <= t) a = m + 1; else b = m; }
    const p = l[a - 1], q = l[a], f = p && q && q.t - p.t < 1.2 ? (t - p.t) / (q.t - p.t) : 0, key = p ? `${p.t}/${f.toFixed(3)}` : "none";
    if (sent[name] === key) continue;
    sent[name] = key;
    if (!p) { out[name] = null; continue; }
    const x = await open(name, p);
    out[name] = build[name](x, f ? await open(name, q) : x, f);
    move.push(out[name].buffer);
  }
  postMessage({ run, t, out }, move);
}
onmessage = ({ data: m }) => { // one after the other, in order
  queue = queue.then(async () => {
    if (m.reset) { run = m.reset; limit = m.limit; tracks = {}; sent = {}; bytes = 0; cache.clear(); if (m.base) base = m.base; }
    if (m.fresh) sent = {}; // the screen shows something else now: send everything
    if (m.put) await put(m.put);
    if (m.show !== undefined) await show(m.show);
  }).catch((e) => { console.error("recording:", e); if (m.show !== undefined) postMessage({ run, t: m.show, out: {} }); });
};
