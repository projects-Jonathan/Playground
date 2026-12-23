// Earthquake: every building is a damped pendulum (single-degree-of-freedom oscillator)
// whose natural period grows with height, driven by a synthetic ground motion.
const G = 9.81, HZ = 120;

// Peak ground acceleration in g (Campbell 1981 shape). D = distance to the source, km
export const pga = (M, D) => (0.0159 * Math.exp(0.868 * M)) / Math.pow(D + 0.0606 * Math.exp(0.7 * M), 1.09);
export const duration = (M) => Math.min(60, Math.max(7, Math.pow(10, 0.42 * M - 1.65)));
export const period = (h) => Math.max(0.12, 0.05 * Math.pow(h, 0.75)); // seconds
// Roof drift (sway / height) that brings a building down
// (old low-rise blocks weaker; towers stiffened for typhoon wind stronger)
export const quakeCapacity = (type, h, rnd) =>
  (type >= 2 ? 0.014 : h < 25 ? 0.0065 : 0.01 * (1 + h / 220)) * Math.exp(0.45 * rnd);
export function quakeLevel(drift, capacity) {
  const r = drift / capacity;
  return r > 1 ? 4 : r > 0.6 ? 3 : r > 0.3 ? 2 : r > 0.12 ? 1 : 0;
}

function motion(M, seconds, rand) { // unit-peak acceleration record
  const n = Math.ceil(seconds * HZ), a = new Float32Array(n);
  const fc = 2.6 * Math.pow(10, -0.17 * (M - 6)); // larger quakes shake more slowly
  const waves = Array.from({ length: 40 }, () => {
    const f = fc * Math.exp((rand() - 0.5) * 4), x = Math.log(f / fc);
    return [2 * Math.PI * f, 2 * Math.PI * rand(), Math.exp(-x * x * 0.7)];
  });
  let peak = 0;
  for (let i = 0; i < n; i++) {
    const t = i / HZ, u = t / seconds;
    let s = 0;
    for (const [w, ph, amp] of waves) s += amp * Math.sin(w * t + ph);
    a[i] = s * Math.min(1, u / 0.15) * (u < 0.5 ? 1 : Math.exp(-(u - 0.5) * 7));
    peak = Math.max(peak, Math.abs(a[i]));
  }
  for (let i = 0; i < n; i++) a[i] /= peak;
  return a;
}

// A set of unit-strength pendulums over all periods. A pendulum's sway is proportional to the shaking,
// so this gives the sway of any number of far-off buildings without simulating each one.
export const BANK = 32, bankIndex = (seconds) => Math.max(0, Math.min(BANK - 1, Math.round((Math.log(seconds / 0.1) / Math.log(80)) * (BANK - 1))));

export class Quake {
  // b: { n, cx, cz, hs (height above street), ground, type, rnd }
  constructor(b, x, z, M, depthKm, rand = Math.random) {
    this.b = b; this.M = M; this.depth = depthKm; this.t = 0; this.x = x; this.z = z;
    this.seconds = duration(M);
    this.ax = motion(M, this.seconds, rand); this.az = motion(M, this.seconds, rand);
    const n = b.n;
    for (const k of ["ux", "uz", "vx", "vz", "amp", "w", "delay", "peak", "cap"]) this[k] = new Float32Array(n);
    this.pga = pga(M, depthKm);
    for (let i = 0; i < n; i++) {
      const D = Math.hypot(b.cx[i] - x, b.cz[i] - z, depthKm * 1000) / 1000;
      const soft = b.ground[i] < 6.5 ? 1.5 : 1; // low coastal land stands in for reclaimed soft ground
      this.amp[i] = pga(M, D) * G * soft;
      this.w[i] = (2 * Math.PI) / (period(b.hs[i]) * Math.exp(0.15 * b.rnd[i]));
      this.delay[i] = ((D - depthKm) * 1000) / 3200;
      this.cap[i] = quakeCapacity(b.type[i], b.hs[i], b.rnd[i]);
    }
    this.acc = 0;
    this.bank = { w: Float32Array.from({ length: BANK }, (_, k) => (2 * Math.PI) / (0.1 * 80 ** (k / (BANK - 1)))),
      u: new Float32Array(BANK * 2), v: new Float32Array(BANK * 2), peak: new Float32Array(BANK) };
  }
  strength(dx, dz, ground) { // peak acceleration at a distance from the source, m/s2
    return pga(this.M, Math.hypot(dx, dz, this.depth * 1000) / 1000) * G * (ground < 6.5 ? 1.5 : 1);
  }
  get done() { return this.t > this.seconds + 8; }
  shaking() { // 0..1 strength of ground motion now
    const u = this.t / this.seconds;
    return u >= 1 ? 0 : Math.min(1, u / 0.15) * (u < 0.5 ? 1 : Math.exp(-(u - 0.5) * 7));
  }
  step(dt) {
    this.acc += dt;
    const h = 1 / HZ, n = this.b.n, { ux, uz, vx, vz, amp, w, delay, peak, ax, az } = this;
    while (this.acc >= h) {
      this.acc -= h; this.t += h;
      const B = this.bank, j = (this.t * HZ) | 0, a = [ax[j] ?? 0, az[j] ?? 0];
      for (let i = 0; i < BANK; i++) {
        const wi = B.w[i];
        for (let q = 0; q < 2; q++) { const k = i * 2 + q; B.v[k] += (-a[q] - wi * wi * B.u[k] - 0.1 * wi * B.v[k]) * h; B.u[k] += B.v[k] * h; }
        B.peak[i] = Math.max(B.peak[i], Math.hypot(B.u[i * 2], B.u[i * 2 + 1]));
      }
      for (let i = 0; i < n; i++) {
        const k = ((this.t - delay[i]) * HZ) | 0, on = k > 0 && k < ax.length;
        const gx = on ? ax[k] * amp[i] : 0, gz = on ? az[k] * amp[i] : 0, wi = w[i], c = 2 * 0.05 * wi;
        vx[i] += (-gx - wi * wi * ux[i] - c * vx[i]) * h; ux[i] += vx[i] * h;
        vz[i] += (-gz - wi * wi * uz[i] - c * vz[i]) * h; uz[i] += vz[i] * h;
        const m = ux[i] * ux[i] + uz[i] * uz[i];
        if (m > peak[i]) peak[i] = m;
      }
    }
  }
  drift(i) { return (1.4 * Math.sqrt(this.peak[i])) / this.b.hs[i]; }
}
