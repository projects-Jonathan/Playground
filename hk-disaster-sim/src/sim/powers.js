// Numbers for the God mode powers. No DOM or three.js here.

// Energy of a meteor in tonnes of TNT: rock of 3000 kg/m3 that arrives at about 2 km/s, much slower than a real one,
// so that a big rock still leaves something of the city
export const meteorTonnes = (width) => 0.75 * width ** 3;
// How high a wave it raises when it falls into open sea
export const splashHeight = (tonnes) => Math.min(60, 2.5 * (tonnes / 1000) ** 0.4);

export const ballVolume = (r) => (4 / 3) * Math.PI * r ** 3;
// Share of a ball of radius r that has gone through the ground when its lowest point is h below it
export const sunk = (r, h) => (h <= 0 ? 0 : h >= 2 * r ? 1 : (h * h * (3 * r - h)) / (4 * r ** 3));

// Tornado by EF number 1..5: radius of the strongest wind, m; wind, m/s; and its pressure on a building in the scale of blast.js, kPa
export const TWISTER = [null, [60, 45, 14], [110, 58, 26], [180, 70, 45], [280, 85, 85], [420, 105, 160]];

// Something that goes along a line and wrecks what is near: from x0, z0, now at x, z
export class Sweep {
  constructor(x0, z0, x1, z1, { speed, radius, kPa, cut = 0 }) {
    const l = Math.hypot(x1 - x0, z1 - z0) || 1;
    Object.assign(this, { x0, z0, x1, z1, x: x0, z: z0, px: x0, pz: z0, length: l, time: Math.min(45, Math.max(2, l / speed)), t: 0, radius, kPa, cut, reach: radius * 4, ux: (x1 - x0) / l, uz: (z1 - z0) / l });
  }
  get done() { return this.t >= this.time; }
  step(dt) {
    this.t = Math.min(this.time, this.t + dt); this.px = this.x; this.pz = this.z;
    const f = this.t / this.time; this.x = this.x0 + (this.x1 - this.x0) * f; this.z = this.z0 + (this.z1 - this.z0) * f;
  }
  at(d) { return d < this.radius ? this.kPa : this.kPa * (this.radius / d) ** 2; }
  // Distance from a place to the way it has gone since x, z (from the start if not given)
  off(X, Z, x = this.x0, z = this.z0) {
    const dx = this.x - x, dz = this.z - z, q = dx * dx + dz * dz, f = q ? Math.max(0, Math.min(1, ((X - x) * dx + (Z - z) * dz) / q)) : 0;
    return Math.hypot(X - x - dx * f, Z - z - dz * f);
  }
}
