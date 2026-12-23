// Blast wave: published free-air TNT overpressure fit (Kinney & Graham), and a
// simple per-building strength. Buildings do not shield each other.
const P0 = 101.325, C0 = 340; // kPa, m/s

export function overpressure(r, tonnes) { // kPa at r metres
  const Z = Math.max(r, 1) / Math.cbrt(tonnes * 1000), s = (k) => Math.sqrt(1 + (Z / k) ** 2);
  return (P0 * 808 * (1 + (Z / 4.5) ** 2)) / (s(0.048) * s(0.32) * s(1.35));
}

export function radiusFor(kPa, tonnes) {
  let a = 1, b = 50000;
  for (let i = 0; i < 40; i++) { const m = (a + b) / 2; overpressure(m, tonnes) > kPa ? (a = m) : (b = m); }
  return a;
}

export const fireballRadius = (t) => 1.93 * Math.pow(t * 1000, 0.32);
export const craterRadius = (t) => 0.55 * Math.cbrt(t * 1000);
// A small charge leaves a bowl; the bigger it is, the more it is a pit. Deeper than a real one, for show
export const craterDepth = (radius) => radius * (0.35 + 0.45 * Math.max(0, Math.min(1, Math.log10(radius / 12))));

// Pressure at which a building collapses. type 0 podium, 1 tower, 2 light structure
export const blastCapacity = (type, h, rnd) => (type === 2 ? 14 : type === 3 ? 60 : h < 15 ? 32 : 45) * Math.exp(0.3 * rnd);

export function blastLevel(p, capacity) { // 0 none .. 4 collapsed
  const r = p / capacity;
  return r > 1 ? 4 : r > 0.5 ? 3 : r > 0.22 ? 2 : p > 2.5 ? 1 : 0;
}

export class Blast {
  // up: height above the ground. The shock front of an air burst reaches the ground later, and is stronger there for being reflected
  constructor(x, z, tonnes, up = 0) { Object.assign(this, { x, z, tonnes, up, t: 0, r: 1, end: Math.min(16000, Math.max(5200, radiusFor(3, tonnes))) }); }
  get ground() { return this.up ? Math.sqrt(Math.max(0, this.r * this.r - this.up * this.up)) : this.r; } // how far it has come along the ground
  at(d) { return this.up ? 1.8 * overpressure(Math.hypot(d, this.up), this.tonnes) : overpressure(d, this.tonnes); }
  step(dt) { // advance the shock front; it slows to the speed of sound as it weakens
    this.t += dt;
    for (let left = dt; left > 0; left -= 0.004) {
      const p = overpressure(this.r, this.tonnes);
      this.r += Math.min(6000, C0 * Math.sqrt(1 + (6 * p) / (7 * P0))) * Math.min(left, 0.004);
    }
    return this.r;
  }
}
