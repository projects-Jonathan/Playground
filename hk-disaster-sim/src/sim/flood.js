// Shallow-water flood on a regular grid ("local inertial" scheme, Bates et al. 2010).
// Heights are metres above Hong Kong Principal Datum (mPD). No DOM or three.js here.
export const MEAN_SEA = 1.3; // approximate mean sea level, mPD
const G = 9.81, N2 = 0.04 * 0.04, DRY = 0.01, TH = 0.8;

export class Flood {
  // edge: { cells, spill } = cells on the rim, and the sea level from which the land outside them is flooded
  constructor(ground, flags, nx, ny, cell, edge = { cells: [], spill: [] }) {
    Object.assign(this, { z: ground, nx, ny, cell, edge, open: new Uint8Array(edge.cells.length) });
    const n = nx * ny;
    this.sea = new Uint8Array(n);
    this.wall = new Uint8Array(n);
    for (let i = 0; i < n; i++) { this.sea[i] = flags[i] & 1; this.wall[i] = (flags[i] >> 1) & 1; }
    this.h = new Float32Array(n);
    this.qx = new Float32Array(n); // flow between cell i and i+1, m2/s
    this.qy = new Float32Array(n); // flow between cell i and i+nx
    this.th = TH; this.n2 = N2;
    this.z0 = ground.slice(); this.wall0 = this.wall.slice();
    this.reset();
  }

  // A crater: new heights of the ground, open to water within r metres of x, y (from the north-west corner)
  dig(ground, x, y, r) {
    const { z, h, sea, wall, nx, cell } = this;
    for (let i = 0; i < z.length; i++) {
      if (sea[i]) continue;
      if (wall[i] && Math.hypot((i % nx + 0.5) * cell - x, (((i / nx) | 0) + 0.5) * cell - y) < r) wall[i] = 0;
      if (h[i] > 0) h[i] = Math.max(0, h[i] + z[i] - ground[i]);
      z[i] = ground[i];
    }
    if (this.t > 0) { this.running = true; this.most = this.calm = 0; }
  }

  // A mass of water of so many m3 comes down on a circle, highest in the middle. Buildings under it are crushed: they no longer hold it back
  pour(x, y, r, volume) {
    const { h, sea, wall, nx, ny, cell } = this, at = [], c0 = Math.max(0, Math.floor((x - r) / cell)), c1 = Math.min(nx - 1, Math.floor((x + r) / cell));
    let all = 0;
    for (let j = Math.max(0, Math.floor((y - r) / cell)); j <= Math.min(ny - 1, Math.floor((y + r) / cell)); j++) for (let c = c0; c <= c1; c++) {
      const q = r * r - ((c + 0.5) * cell - x) ** 2 - ((j + 0.5) * cell - y) ** 2, i = j * nx + c;
      if (q <= 0) continue;
      wall[i] = 0; all += Math.sqrt(q);
      if (!sea[i]) at.push(i, Math.sqrt(q));
    }
    for (let k = 0; k < at.length; k += 2) h[at[k]] += (volume * at[k + 1]) / all / (cell * cell);
    this.running = true; this.waiting = false; this.most = this.calm = 0;
  }

  reset() {
    this.z.set(this.z0); this.wall.set(this.wall0);
    this.wave = null; this.waiting = false; this.busy = 0; this.most = 0; this.calm = 0;
    this.h.fill(0); this.qx.fill(0); this.qy.fill(0);
    this.t = 0; this.level = MEAN_SEA; this.goal = MEAN_SEA; this.rate = 0.05;
    this.rain = null; this.hmax = 0.1; this.running = false;
    this.open.fill(0);
    this.applySea();
  }

  applyEdge() { // water comes in, and goes out, across the rim
    const { h, z, sea, wall, level, open, edge: { cells, spill } } = this;
    for (let k = 0; k < cells.length; k++) {
      const i = cells[k];
      if (sea[i] || wall[i]) continue;
      if (level > spill[k] && level > z[i]) { open[k] = 1; h[i] = level - z[i]; }
      else if (open[k]) h[i] = Math.max(0, Math.min(h[i], level - z[i]));
    }
  }

  applySea() {
    const { h, z, sea, level } = this;
    for (let i = 0; i < h.length; i++) if (sea[i]) h[i] = level - z[i];
  }

  // A tsunami on the large map (see tsunami.js) sets the sea level here. x, y = this grid's north-west corner on that map, m.
  setWave(wave, x, y) {
    const { nx, ny, sea } = this, cells = [];
    for (let i = 0; i < nx * ny; i++) if (sea[i]) cells.push(i);
    this.wave = { of: wave, x, y, cells: Int32Array.from(cells), a: new Float32Array(cells.length).fill(this.level), b: new Float32Array(cells.length).fill(this.level), from: 0, to: 0, t: 0 };
    this.waiting = !this.running && this.level === MEAN_SEA; // nothing to work out here until the wave comes
    this.peak = this.level; this.running = true; this.most = this.calm = 0;
  }

  applyWave(dt) {
    const w = this.wave, W = w.of, { h, z, nx, cell, wall, level, open, edge } = this;
    w.t += dt;
    while (w.to < w.t) { // the sea level at every sea cell, before and after a step of the large map
      const old = w.a; w.a = w.b; w.b = old; w.from = w.to; w.to += W.step(2.4);
      for (let k = 0; k < w.cells.length; k++) {
        const i = w.cells[k], X = Math.max(0, Math.min(W.nx - 1.001, (w.x + (i % nx + 0.5) * cell) / W.cell - 0.5)), Y = Math.max(0, Math.min(W.ny - 1.001, (w.y + (((i / nx) | 0) + 0.5) * cell) / W.cell - 0.5));
        const c = X | 0, r = Y | 0, u = X - c, v = Y - r, j = r * W.nx + c;
        const e = (W.eta(j) * (1 - u) + W.eta(j + 1) * u) * (1 - v) + (W.eta(j + W.nx) * (1 - u) + W.eta(j + W.nx + 1) * u) * v;
        w.b[k] = e;
      }
      if (w.b.length) { // the highest 1% of the sea here: single spots in narrow inlets go much higher
        const some = new Float32Array(Math.ceil(w.b.length / 37)).map((_, k) => w.b[k * 37]).sort();
        this.peak = Math.max(this.peak, some[Math.floor(some.length * 0.99)]);
      }
    }
    const f = (w.t - w.from) / (w.to - w.from);
    for (let k = 0; k < w.cells.length; k++) { const i = w.cells[k]; h[i] = Math.max(0, w.a[k] + (w.b[k] - w.a[k]) * f - z[i]); }
    for (let k = 0; k < edge.cells.length; k++) { // over land, across the rim
      const i = edge.cells[k], o = edge.out[k];
      if (this.sea[i] || wall[i]) continue;
      const l = W.h[o] > 0.05 ? W.h[o] + W.z[o] : level;
      if (l > z[i] && l > level + 0.05) { open[k] = 1; h[i] = l - z[i]; }
      else if (open[k]) h[i] = Math.max(0, Math.min(h[i], l - z[i]));
    }
  }

  // Sea climbs (or falls) to `level` over about two simulated minutes.
  setSea(level) {
    this.goal = level;
    this.rate = Math.max(0.02, Math.abs(level - this.level) / 120);
    this.most = this.calm = 0;
    this.running = true;
  }

  // mm/h over a circle, for `duration` simulated seconds.
  setRain(x, y, radius, mmPerHour, duration) {
    const { nx, ny, cell, sea, wall } = this, cells = [];
    let all = 0;
    for (let r = 0; r < ny; r++) for (let c = 0; c < nx; c++) {
      const dx = (c + 0.5) * cell - x, dy = (r + 0.5) * cell - y, i = r * nx + c;
      if (dx * dx + dy * dy > radius * radius || sea[i]) continue;
      all++;
      if (!wall[i]) cells.push(i);
    }
    // rain on roofs runs off into the streets
    const share = cells.length ? all / cells.length : 0;
    this.rain = { cells: Int32Array.from(cells), rate: (mmPerHour / 3.6e6) * share, until: this.t + duration };
    this.most = this.calm = 0;
    this.running = true;
  }

  // One time step; returns its length in seconds.
  step(maxDt = 2) {
    if (this.waiting && this.wave) {
      this.applyWave(maxDt); this.t += maxDt;
      if (this.wave.b.some((e) => Math.abs(e - this.level) > 0.05) || !this.wave.b.length) this.waiting = false;
      return maxDt;
    }
    const { z, h, qx, qy, nx, ny, cell, sea, wall, th, n2 } = this;
    const dt = Math.min(maxDt, (0.6 * cell) / Math.sqrt(G * Math.max(this.hmax, 0.05)));
    if (this.level !== this.goal) {
      const d = this.goal - this.level, m = this.rate * dt;
      this.level = Math.abs(d) <= m ? this.goal : this.level + Math.sign(d) * m;
      this.applySea();
    }
    if (this.rain) {
      if (this.t >= this.rain.until) this.rain = null;
      else { const { cells, rate } = this.rain; for (let k = 0; k < cells.length; k++) h[cells[k]] += rate * dt; }
    }
    if (this.wave) this.applyWave(dt);
    else this.applyEdge();
    const gdt = G * dt, inv = 1 / cell, cap = cell / (4 * dt);
    let hfMax = 0;
    for (let dir = 0; dir < 2; dir++) {
      const q = dir ? qy : qx, off = dir ? nx : 1;
      const rEnd = dir ? ny - 1 : ny, cEnd = dir ? nx : nx - 1;
      for (let r = 0; r < rEnd; r++) for (let i = r * nx, e = i + cEnd; i < e; i++) {
        const j = i + off, hi = h[i], hj = h[j];
        if ((hi < DRY && hj < DRY) || wall[i] || wall[j] || (sea[i] && sea[j])) { q[i] = 0; continue; }
        const zi = z[i], zj = z[j], ei = zi + hi, ej = zj + hj;
        const hf = (ei > ej ? ei : ej) - (zi > zj ? zi : zj);
        if (hf < DRY) { q[i] = 0; continue; }
        if (hf > hfMax) hfMax = hf;
        // blend with neighbouring flow along the same axis (de Almeida et al. 2012): stops ripples
        const a0 = q[i], q0 = th * a0 + (1 - th) * 0.5 * ((i >= off ? q[i - off] : a0) + (j < q.length ? q[j] : a0));
        let v = (q0 + gdt * hf * (ei - ej) * inv) / (1 + (gdt * n2 * Math.abs(q0)) / (hf * hf * Math.cbrt(hf)));
        // no faster than critical flow, and never more water than the source cell holds
        const lim = Math.min(hf * Math.sqrt(G * hf), (v > 0 ? hi : hj) * cap);
        q[i] = v > lim ? lim : v < -lim ? -lim : v;
      }
    }
    const k = dt * inv;
    let moved = 0;
    for (let r = 0; r < ny; r++) for (let c = 0, i = r * nx; c < nx; c++, i++) {
      if (sea[i]) continue;
      const net = (c ? qx[i - 1] : 0) - qx[i] + (r ? qy[i - nx] : 0) - qy[i];
      if (net !== 0) { const v = h[i] + net * k; h[i] = v > 0 ? v : 0; moved += net < 0 ? -net : net; }
    }
    this.hmax = hfMax;
    // over when hardly any water moves any more, compared with the height of it
    this.busy = this.busy * 0.98 + moved * 0.02; if (moved > this.most) this.most = moved;
    if (this.rain || this.wave || this.level !== this.goal || this.busy > this.most * 0.03) this.calm = 0; else this.calm += dt;
    if (this.calm > 60) this.running = false;
    this.t += dt;
    return dt;
  }

  // Water surface for drawing. Dry cells borrow a wet neighbour's level so shorelines look clean.
  surface(out) {
    const { z, h, nx, ny, wall } = this;
    for (let r = 0; r < ny; r++) for (let c = 0, i = r * nx; c < nx; c++, i++) {
      if (h[i] > 0.03) { out[i] = z[i] + h[i]; continue; }
      let s = 0, n = 0;
      if (c && h[i - 1] > 0.03) { s += z[i - 1] + h[i - 1]; n++; }
      if (c < nx - 1 && h[i + 1] > 0.03) { s += z[i + 1] + h[i + 1]; n++; }
      if (r && h[i - nx] > 0.03) { s += z[i - nx] + h[i - nx]; n++; }
      if (r < ny - 1 && h[i + nx] > 0.03) { s += z[i + nx] + h[i + nx]; n++; }
      out[i] = !n ? z[i] - 3 : wall[i] ? s / n : Math.min(s / n, z[i] - 0.05);
    }
    return out;
  }
}
