// A tsunami on the 80 m map of all Hong Kong: the same flow as in flood.js, on a coarser grid with an open rim.
// It carries the wave across the sea, and sets the sea level around the detailed area. No DOM or three.js here.
import { Flood } from "./flood.js";
const G = 9.81, EDGE = 1500; // the water changes over this many metres at the front of the wave

// Metres that an earthquake lifts the sea bed (slip: Wells & Coppersmith 1994, average over all faults) and over what radius
export function uplift(M, depthKm) {
  const height = 0.9 * 10 ** (0.69 * M - 4.8) * Math.exp(-Math.max(0, depthKm - 3) / 30);
  return { height, radius: Math.min(9000, Math.max(1500, 250 * 10 ** (0.59 * M - 2.44))) };
}

// Steps from every cell to the closest sea cell, and which one that is (or to land, with `want` = 0)
function closest(sea, nx, ny, want) {
  const from = new Int32Array(nx * ny).fill(-1), steps = new Uint16Array(nx * ny), todo = [];
  for (let i = 0; i < from.length; i++) if (sea[i] === want) { from[i] = i; todo.push(i); }
  for (let k = 0; k < todo.length; k++) {
    const i = todo[k], c = i % nx;
    for (const j of [c ? i - 1 : -1, c < nx - 1 ? i + 1 : -1, i - nx, i + nx]) if (j >= 0 && j < from.length && from[j] < 0) { from[j] = from[i]; steps[j] = steps[i] + 1; todo.push(j); }
  }
  return { from, steps };
}

// How deep the sea is. That is not in the data: it is guessed from the distance to land.
function depths(ground, nx, ny, cell) {
  const water = Uint8Array.from(ground, (v) => (v < 0 ? 1 : 0)), off = closest(water, nx, ny, 0).steps, z = Float32Array.from(ground);
  for (let i = 0; i < z.length; i++) if (water[i]) z[i] = -(8 + 20 * (1 - Math.exp((-off[i] * cell) / 3500)));
  return { water, off, z };
}

// How long a wave needs from any place in the sea to an area (x0, y0, x1, y1 in metres from the north-west corner)
export class Crossing {
  constructor(ground, nx, ny, cell, [x0, y0, x1, y1]) {
    const { water, off, z } = depths(ground, nx, ny, cell), time = new Float32Array(nx * ny).fill(Infinity), via = new Int32Array(nx * ny).fill(-1), todo = [];
    Object.assign(this, { nx, ny, cell, water, off, time, via });
    const start = (i) => { time[i] = 0; (todo[0] ??= []).push(i); };
    let best = -1, near = Infinity;
    for (let i = 0; i < water.length; i++) if (water[i]) {
      const x = (i % nx + 0.5) * cell, y = (((i / nx) | 0) + 0.5) * cell, d = Math.hypot(x - (x0 + x1) / 2, y - (y0 + y1) / 2);
      if (x > x0 && x < x1 && y > y0 && y < y1 && off[i] > 1) start(i);
      else if (d < near && off[i] > 2) { near = d; best = i; }
    }
    if (!todo.length && best >= 0) start(best); // no sea in the area: the closest there is
    for (let s = 0; s < todo.length; s++) for (const i of todo[s] ?? []) { // one list per second
      if (Math.floor(time[i]) < s) continue;
      const c = i % nx, r = (i / nx) | 0;
      for (let a = -1; a < 2; a++) for (let b = -1; b < 2; b++) {
        const j = i + a * nx + b;
        if ((!a && !b) || c + b < 0 || c + b >= nx || r + a < 0 || r + a >= ny || !water[j]) continue;
        const t = time[i] + (cell * Math.hypot(a, b)) / Math.sqrt(-G * z[j]);
        if (t < time[j]) { time[j] = t; via[j] = i; (todo[Math.floor(t)] ??= []).push(j); }
      }
    }
  }
  at(x, y) { const c = Math.floor(x / this.cell), r = Math.floor(y / this.cell); return c < 0 || r < 0 || c >= this.nx || r >= this.ny ? Infinity : this.time[r * this.nx + c]; }
  from([x0, y0, x1, y1]) { // seconds until a wave from this line arrives
    let t = Infinity;
    for (let k = 0; k <= 40; k++) t = Math.min(t, this.at(x0 + ((x1 - x0) * k) / 40, y0 + ((y1 - y0) * k) / 40));
    return Math.max(0, t * 0.85 - 100); // the front of the wave runs ahead of its crest, and a high wave is faster (tests/tsunami.test.mjs)
  }
  line() { // a good line close by: in open water, across the way to the area
    const { nx, ny, cell, time, off, via, water } = this;
    let best = -1, top = -1;
    for (let i = 0; i < time.length; i++) {
      const t = time[i];
      if (t === Infinity) continue;
      const s = Math.min(off[i], 30) - Math.max(0, 200 - t) * 0.3 - Math.max(0, t - 380) * 0.2 - 0.01 * Math.abs(t - 280);
      if (best < 0 || s > top) { top = s; best = i; }
    }
    if (best < 0) return null;
    let j = best;
    for (let k = 0; k < 22 && via[j] >= 0; k++) j = via[j];
    const c = best % nx, r = (best / nx) | 0, l = Math.hypot(j % nx - c, ((j / nx) | 0) - r) || 1, dx = (j % nx - c) / l, dy = (((j / nx) | 0) - r) / l;
    const end = (s) => { let k = 0; while (k < 32) { const x = Math.round(c - dy * s * (k + 1)), y = Math.round(r + dx * s * (k + 1)); if (x < 0 || y < 0 || x >= nx || y >= ny || !water[y * nx + x]) break; k++; } return [(c + 0.5 - dy * s * k) * cell, (r + 0.5 + dx * s * k) * cell]; };
    return { line: [...end(1), ...end(-1)], go: [dx, dy] };
  }
}

export class Tsunami extends Flood {
  // ground: 800 x 600 cells, below 0 = sea
  constructor(ground, nx, ny, cell, level) {
    const { water, z } = depths(ground, nx, ny, cell);
    super(z, new Uint8Array(nx * ny), nx, ny, cell);
    this.water = water; this.near = closest(water, nx, ny, 1).from;
    this.base = level; this.th = 0.86; this.n2 = 0.025 ** 2;
    for (let i = 0; i < z.length; i++) this.h[i] = Math.max(0, level - z[i]);
    this.hmax = 40;
    this.rim = [];
    for (let c = 0; c < nx; c++) this.rim.push([c, c + nx], [(ny - 1) * nx + c, (ny - 2) * nx + c]);
    for (let r = 1; r < ny - 1; r++) this.rim.push([r * nx, r * nx + 1], [r * nx + nx - 1, r * nx + nx - 2]);
    for (const [r, c, i] of [[1, 1, 0], [1, nx - 2, nx - 1], [ny - 2, 1, (ny - 1) * nx], [ny - 2, nx - 2, ny * nx - 1]]) this.rim = [...this.rim.filter((q) => q[0] !== i), [i, r * nx + c]]; // corners look inwards
    this.rim = this.rim.filter(([i, j]) => water[i] && water[j]);
    this.old = new Float32Array(this.rim.length);
  }

  // s: { height, line: [x0, y0, x1, y1], toward: [x, y] } a wave that leaves the line on one side, or
  //    { height, x, y, radius } sea lifted by an earthquake, which spreads out all round. Metres from the north-west corner.
  add(s) {
    const { nx, ny, cell, z, h, water } = this, up = new Float32Array(nx * ny);
    let nX = 0, nY = 0;
    // over 30 m the wave gets longer behind its front, or it would sink away long before it reaches the city
    const long = Math.max(1, s.height / 30) ** 0.55;
    if (s.line) {
      const [x0, y0, x1, y1] = s.line, l = Math.hypot(x1 - x0, y1 - y0) || 1, ax = (x1 - x0) / l, ay = (y1 - y0) / l;
      nX = -ay; nY = ax;
      if ((s.toward[0] - (x0 + x1) / 2) * nX + (s.toward[1] - (y0 + y1) / 2) * nY < 0) { nX = -nX; nY = -nY; }
      for (let i = 0; i < up.length; i++) if (water[i]) {
        const x = (i % nx + 0.5) * cell - x0, y = (((i / nx) | 0) + 0.5) * cell - y0, a = x * ax + y * ay, d = x * nX + y * nY, past = Math.max(0, -a, a - l);
        const w = EDGE * 0.7, tail = d < 0 ? w * long : w;
        up[i] = s.height * Math.exp(-((past / (900 * Math.sqrt(long))) ** 2)) * (Math.exp(-((d / tail) ** 2)) - (0.3 / long ** 2) * Math.exp(-(((d + 2.6 * w * long) / (w * long)) ** 2)));
      }
    } else for (let i = 0; i < up.length; i++) if (water[i]) up[i] = s.height * Math.exp(-(((i % nx + 0.5) * cell - s.x) ** 2 + ((((i / nx) | 0) + 0.5) * cell - s.y) ** 2) / s.radius ** 2);
    for (let i = 0; i < up.length; i++) if (water[i]) up[i] = Math.max(up[i], -0.6 * h[i]);
    if (s.line) for (let i = 0; i < up.length; i++) { // flow that goes with a wave moving one way
      const flow = (j) => { const e = (up[i] + up[j]) / 2, d = Math.max(0.1, this.base - (z[i] + z[j]) / 2); return water[i] && water[j] ? (d + e) * 2 * (Math.sqrt(G * (d + e)) - Math.sqrt(G * d)) : 0; };
      if (i % nx < nx - 1) this.qx[i] += nX * flow(i + 1);
      if (i + nx < up.length) this.qy[i] += nY * flow(i + nx);
    }
    for (let i = 0; i < up.length; i++) h[i] += up[i];
    this.quiet = 0;
    if (s.line && s.height > 30) (this.held ??= []).push({ ...s, nX, nY, long, t0: this.t, next: this.t });
  }

  // Water this high would sink to less than half on its way. For show, a wave over 30 m is topped up where it has arrived,
  // until it has passed the place it was sent to; then it runs out by itself.
  hold() {
    const { nx, cell, z, h, base, t } = this;
    for (const s of this.held) {
      if (t < s.next) continue;
      s.next = t + 1;
      const [x0, y0, x1, y1] = s.line, l = Math.hypot(x1 - x0, y1 - y0) || 1, ax = (x1 - x0) / l, ay = (y1 - y0) / l, w = EDGE * 0.7, tail = w * s.long, side = 900 * Math.sqrt(s.long);
      const way = (s.toward[0] - (x0 + x1) / 2) * s.nX + (s.toward[1] - (y0 + y1) / 2) * s.nY, crest = (t - s.t0) * Math.sqrt(G * (s.height + 20)) * 0.8;
      if (crest > way + 2500) { s.over = true; continue; }
      const few = s.height * 0.12;
      for (let i = 0; i < h.length; i++) {
        const e = z[i] + h[i] - base;
        if (h[i] < 1 || e < few || e > s.height) continue; // not there yet
        const x = (i % nx + 0.5) * cell - x0, y = (((i / nx) | 0) + 0.5) * cell - y0, a = x * ax + y * ay, d = x * s.nX + y * s.nY - crest, past = Math.max(0, -a, a - l);
        const want = s.height * Math.exp(-((past / side) ** 2) - (d / (d < 0 ? tail : w)) ** 2);
        if (want > e) h[i] += (want - e) * 0.3;
      }
    }
    this.held = this.held.filter((s) => !s.over);
  }

  step(maxDt) {
    const { h, z, rim, old, cell } = this;
    for (let k = 0; k < rim.length; k++) old[k] = h[rim[k][0]] + z[rim[k][0]];
    const dt = super.step(maxDt);
    if (this.held?.length) this.hold();
    for (let k = 0; k < rim.length; k++) { // waves leave the map
      const [i, j] = rim[k], a = Math.min(1, (Math.sqrt(G * Math.max(0.1, h[j])) * dt) / cell);
      h[i] = Math.max(0, old[k] + a * (h[j] + z[j] - old[k]) - z[i]);
    }
    return dt;
  }

  // The sea level at a cell; on land, that of the closest sea
  eta(i) { const j = this.near[i]; return this.h[j] + this.z[j]; }

  // For drawing, two values a cell: the surface (far below ground where dry), and how much the sea there has risen
  picture(out) {
    const { h, z, nx, ny, base } = this;
    let most = 0;
    for (let r = 0, i = 0; r < ny; r++) for (let c = 0; c < nx; c++, i++) {
      const d = this.eta(i) - base;
      out[i * 2 + 1] = d; if (d > most || -d > most) most = Math.abs(d);
      if (h[i] > 0.05) { out[i * 2] = z[i] + h[i]; continue; }
      let s = 0, n = 0;
      if (c && h[i - 1] > 0.05) { s += z[i - 1] + h[i - 1]; n++; }
      if (c < nx - 1 && h[i + 1] > 0.05) { s += z[i + 1] + h[i + 1]; n++; }
      if (r && h[i - nx] > 0.05) { s += z[i - nx] + h[i - nx]; n++; }
      if (r < ny - 1 && h[i + nx] > 0.05) { s += z[i + nx] + h[i + nx]; n++; }
      out[i * 2] = n ? Math.min(s / n, z[i] - 0.3) : z[i] - 30;
    }
    this.most = most;
    return out;
  }
}
