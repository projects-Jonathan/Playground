// Rigid-body rubble (Rapier physics engine). A destroyed building becomes blocks that fall,
// tumble, shatter on hard impacts, pile up, and strike the buildings around them.
export const MAX = 2200, STRIDE = 15; // x y z, quaternion, half sizes, shade, place in the building (3), outer sides
export const CUT = 17; // numbers per block from cutBuilding
const DT = 1 / 60, DENSITY = 350, G = 9.81;

export class Rubble {
  // ground: heights on an nx*ny grid; boxes: 7 floats per building (x, z, base, height, width, depth, angle)
  constructor(R, { ground, nx, ny, cell, boxes }) {
    Object.assign(this, { R, nx, ny, cell, boxes });
    this.world = new R.World({ x: 0, y: -G, z: 0 });
    this.world.timestep = DT;
    this.world.numSolverIterations = 2;
    this.events = new R.EventQueue(true);
    this.chunks = []; this.byCollider = new Map(); this.building = new Map();
    this.setGround(ground);
    const n = boxes.length / 7;
    this.walls = new Array(n);
    for (let i = 0; i < n; i++) {
      const [x, z, b, h, w, d, a] = boxes.subarray(i * 7, i * 7 + 7);
      const c = this.world.createCollider(R.ColliderDesc.cuboid(Math.max(0.5, w * 0.45), h / 2, Math.max(0.5, d * 0.45))
        .setTranslation(x, b + h / 2, z).setRotation({ x: 0, y: Math.sin(a / 2), z: 0, w: Math.cos(a / 2) }).setFriction(0.7));
      this.walls[i] = c; this.building.set(c.handle, i);
    }
    this.hits = []; this.puffs = []; this.awake = 0;
  }

  setGround(ground) {
    const { R, nx, ny, cell } = this, h = new Float32Array(nx * ny);
    for (let c = 0; c < nx; c++) for (let r = 0; r < ny; r++) h[c * ny + r] = ground[r * nx + c];
    if (this.floor) this.world.removeCollider(this.floor, true);
    this.floor = this.world.createCollider(R.ColliderDesc.heightfield(ny - 1, nx - 1, h, { x: (nx - 1) * cell, y: 1, z: (ny - 1) * cell }).setFriction(0.9));
  }

  removeBuilding(i) {
    const c = this.walls[i];
    if (!c) return;
    this.building.delete(c.handle); this.world.removeCollider(c, true); this.walls[i] = null;
  }

  add(p, q, half, v, w, shade, splits, rest, sides) {
    if (this.chunks.length >= MAX) return null;
    const { R, world } = this;
    const body = world.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(p.x, p.y, p.z).setRotation(q)
      .setLinvel(v.x, v.y, v.z).setAngvel(w).setLinearDamping(0.03).setAngularDamping(0.35));
    const mass = 8 * half.x * half.y * half.z * DENSITY;
    const col = world.createCollider(R.ColliderDesc.cuboid(half.x * 0.97, half.y * 0.97, half.z * 0.97).setDensity(DENSITY)
      .setFriction(0.75).setRestitution(0.05).setActiveEvents(R.ActiveEvents.CONTACT_FORCE_EVENTS).setContactForceEventThreshold(mass * G * 8), body);
    const c = { body, half, shade, splits, rest, sides, mass, col, age: 0, still: 0 };
    this.chunks.push(c); this.byCollider.set(col.handle, c);
    return c;
  }

  // list, CUT floats per block: x y z, half sizes, velocity, spin, shade, place in the building, outer sides; all share one angle
  spawn(list, angle) {
    const q = { x: 0, y: Math.sin(angle / 2), z: 0, w: Math.cos(angle / 2) };
    for (let k = 0; k < list.length; k += CUT) {
      const f = list.subarray(k, k + CUT);
      this.add({ x: f[0], y: f[1], z: f[2] }, q, { x: f[3], y: f[4], z: f[5] }, { x: f[6], y: f[7], z: f[8] }, { x: f[9], y: f[10], z: f[11] }, f[12], 1, [f[13], f[14], f[15]], f[16]);
    }
  }

  split(c) { // shatter into up to eight smaller blocks that keep the motion
    const { half: H } = c, cut = (s) => (s > 2.2 ? 2 : 1), nx = cut(H.x), ny = cut(H.y), nz = cut(H.z);
    if (nx * ny * nz < 2 || this.chunks.length + 8 > MAX * 0.45) return; // keep room for buildings still to fall
    const p = c.body.translation(), q = c.body.rotation(), v = c.body.linvel(), w = c.body.angvel();
    const half = { x: H.x / nx, y: H.y / ny, z: H.z / nz };
    this.byCollider.delete(c.col.handle);
    this.world.removeRigidBody(c.body);
    this.chunks.splice(this.chunks.indexOf(c), 1);
    for (let a = 0; a < nx; a++) for (let b = 0; b < ny; b++) for (let d = 0; d < nz; d++) {
      const l = { x: (2 * a - nx + 1) * half.x, y: (2 * b - ny + 1) * half.y, z: (2 * d - nz + 1) * half.z };
      const tx = 2 * (q.y * l.z - q.z * l.y), ty = 2 * (q.z * l.x - q.x * l.z), tz = 2 * (q.x * l.y - q.y * l.x);
      const o = { x: l.x + q.w * tx + q.y * tz - q.z * ty, y: l.y + q.w * ty + q.z * tx - q.x * tz, z: l.z + q.w * tz + q.x * ty - q.y * tx };
      const edge = (b, i, n) => (i === 0 ? 1 << b : 0) | (i === n - 1 ? 2 << b : 0);
      const j = () => (Math.random() - 0.5) * 3, s = 0.72 + Math.random() * 0.28;
      this.add({ x: p.x + o.x, y: p.y + o.y, z: p.z + o.z }, q, { x: half.x * s, y: half.y * s, z: half.z * s },
        { x: v.x + j(), y: v.y, z: v.z + j() }, { x: w.x + j(), y: w.y + j(), z: w.z + j() }, c.shade * (0.86 + Math.random() * 0.2), c.splits - 1,
        [c.rest[0] + l.x, c.rest[1] + l.y, c.rest[2] + l.z], c.sides & (edge(0, a, nx) | edge(2, b, ny) | edge(4, d, nz)));
    }
  }

  // A tornado { x, z, r, v } carries blocks round and up, also ones that had come to rest
  blow({ x, z, r, v }) {
    let woken = 0;
    for (const c of this.chunks) {
      const p = c.body.translation(), dx = p.x - x, dz = p.z - z, d = Math.hypot(dx, dz) || 1;
      if (d > r * 2.2) continue;
      if (c.locked) {
        if (d > r || woken > 12 || this.awake > 900 || Math.random() > 0.04) continue;
        c.body.setBodyType(this.R.RigidBodyType.Dynamic, true); c.locked = false; c.age = 0; woken++;
      }
      const s = v * Math.min(d / r, r / d), l = c.body.linvel(), k = 0.05, u = p.y - this.windBase < 380 ? s * 0.42 : -4, o = d > r * 0.5 ? -0.3 * s : 0.1 * s;
      c.body.setLinvel({ x: l.x + ((-dz / d) * s + (dx / d) * o - l.x) * k, y: l.y + (u - l.y) * k * 1.6, z: l.z + ((dx / d) * s + (dz / d) * o - l.z) * k }, true);
      c.still = 0;
    }
  }

  step() {
    if (this.wind) this.blow(this.wind);
    this.world.step(this.events);
    const breaking = new Set();
    this.events.drainContactForceEvents((e) => {
      const f = e.totalForceMagnitude(), ha = e.collider1(), hb = e.collider2();
      for (const [h, o] of [[ha, hb], [hb, ha]]) {
        const c = this.byCollider.get(h);
        if (!c || c.age < 6) continue;
        const dv = (f * DT) / c.mass; // speed lost in the impact
        if (dv > 3 && c.splits > 0) breaking.add(c);
        if (dv > 4 && this.puffs.length < 90) { const p = c.body.translation(); this.puffs.push(p.x, p.y, p.z, Math.max(c.half.x, c.half.z)); }
        const i = this.building.get(o);
        if (i !== undefined && dv > 1) {
          const B = this.boxes, k = i * 7, m = B[k + 3] * B[k + 4] * B[k + 5] * DENSITY, v = c.body.linvel();
          this.hits.push(i, (f * DT) / m, v.x, v.z);
        }
      }
    });
    for (const c of breaking) this.split(c);
    let awake = 0;
    for (let k = this.chunks.length - 1; k >= 0; k--) {
      const c = this.chunks[k];
      c.age++;
      if (!c.locked && !c.body.isSleeping()) {
        awake++;
        if (c.body.translation().y < -60) { // fell off the edge of the map
          this.byCollider.delete(c.col.handle); this.world.removeRigidBody(c.body); this.chunks.splice(k, 1);
          continue;
        }
        const v = c.body.linvel(), w = c.body.angvel();
        c.still = Math.abs(v.x) + Math.abs(v.y) + Math.abs(v.z) + Math.abs(w.x) + Math.abs(w.y) + Math.abs(w.z) < (c.age > 360 ? 4 : 1.5) ? c.still + 1 : 0;
        // Settled rubble is locked in place: piles otherwise keep waking themselves up for ever
        if (c.still > 24 || c.age > 1500) { c.body.setBodyType(this.R.RigidBodyType.Fixed, false); c.locked = true; }
      }
    }
    this.awake = awake;
  }

  write(out) {
    this.chunks.forEach((c, i) => {
      const p = c.body.translation(), q = c.body.rotation(), k = i * STRIDE;
      out[k] = p.x; out[k + 1] = p.y; out[k + 2] = p.z; out[k + 3] = q.x; out[k + 4] = q.y; out[k + 5] = q.z; out[k + 6] = q.w;
      out[k + 7] = c.half.x; out[k + 8] = c.half.y; out[k + 9] = c.half.z; out[k + 10] = c.shade;
      out[k + 11] = c.rest[0]; out[k + 12] = c.rest[1]; out[k + 13] = c.rest[2]; out[k + 14] = c.sides;
    });
    return this.chunks.length;
  }
  free() { this.world.free(); this.events.free(); }
}

// Cut one building into blocks. `cause` gives the push: { kind: "blast"|"quake"|"hit", x, z, push, dx, dz, vx, vz }
// box: [x, z, base, height, width, depth, angle]; inside(x, z): is this point within the footprint?
export function cutBuilding(box, inside, budget, cause, sway = [0, 0], shade = 0.62, rnd = Math.random) {
  const [cx, cz, base, h, w, d, a] = box, cos = Math.cos(a), sin = Math.sin(a);
  let s = Math.max(2.6, Math.cbrt((w * d * h) / budget)), nu, nv, nh;
  do {
    nu = Math.max(1, Math.round(w / s)); nv = Math.max(1, Math.round(d / s)); nh = Math.max(h > 6 ? 2 : 1, Math.round(h / s));
    s *= 1.08;
  } while (nu * nv * nh > budget && s < 200);
  const hx = w / nu / 2, hy = h / nh / 2, hz = d / nv / 2, cells = [], seed = Math.floor(rnd() * 60);
  for (let u = 0; u < nu; u++) for (let v = 0; v < nv; v++) {
    const p = (2 * u - nu + 1) * hx, q = (2 * v - nv + 1) * hz;
    cells.push([cx + p * cos + q * sin, cz - p * sin + q * cos, p, q, u * 1000 + v]);
  }
  const kept = cells.filter(([x, z]) => inside(x, z)), use = kept.length ? kept : cells;
  const l = Math.hypot(cause.dx, cause.dz) || 1, dx = cause.dx / l, dz = cause.dz / l, out = [], have = new Set(use.map((c) => c[4])), reach = Math.max(1, Math.abs(dx * cos - dz * sin) * w / 2 + Math.abs(dx * sin + dz * cos) * d / 2);
  // storeys fail in shear, each slipping its own way
  const slip = Array.from({ length: nh }, () => [(rnd() - 0.5) * 5, (rnd() - 0.5) * 5]);
  for (const [x0, z0, p, q, id] of use) for (let k = 0; k < nh; k++) {
    const f = (k + 0.5) / nh, y = base + (k + 0.5) * 2 * hy, side = (x0 - cx) * dx + (z0 - cz) * dz;
    // the ground floor gives way, and a weak middle storey on the side it will fall towards
    if (k === 0 && nh > 1 && (cause.kind !== "blast" || side <= 0)) continue;
    if (nh > 3 && cause.kind !== "blast" && k === nh >> 1 && side >= 0) continue;
    const sh = Math.pow(f, 1.4), x = x0 + sway[0] * sh, z = z0 + sway[1] * sh;
    let vx, vy, vz;
    if (cause.kind === "blast") {
      const ex = x - cause.x, ez = z - cause.z, ey = (y - base) * 0.35 + 2, e = Math.hypot(ex, ey, ez) || 1;
      // the side that faces the blast is thrown hardest; the storeys above mostly fall
      const face = Math.min(1, Math.max(0, 0.5 - side / reach / 2)), v = cause.push * (0.22 + 0.85 * face * face) * (1.15 - 0.6 * f) * (0.75 + 0.5 * rnd());
      vx = (ex / e) * v; vy = (ey / e) * v; vz = (ez / e) * v;
    } else {
      const v = cause.push * f * (0.7 + 0.6 * rnd()) * (1 + h / 40);
      vx = dx * v + (cause.vx || 0) * f + slip[k][0]; vy = -1; vz = dz * v + (cause.vz || 0) * f + slip[k][1];
    }
    const spin = () => (rnd() - 0.5) * (cause.kind === "blast" ? 1.6 : 0.5);
    const sides = (have.has(id - 1000) ? 0 : 1) | (have.has(id + 1000) ? 0 : 2) | (k ? 0 : 4) | (k < nh - 1 ? 0 : 8) | (have.has(id - 1) ? 0 : 16) | (have.has(id + 1) ? 0 : 32);
    out.push(x, y, z, hx, nh === 1 ? hy * 0.6 : hy, hz, vx, vy, vz, spin(), spin(), spin(), shade * (0.94 + 0.1 * rnd()), p + seed, y - base, q, sides);
  }
  return Float32Array.from(out);
}
