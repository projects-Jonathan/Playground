// Runs the simulations on the real Central data: node --test tests/
import test from "node:test";
import assert from "node:assert/strict";
import { nx, ny, n, z, flags } from "./area.mjs";
import { Flood, MEAN_SEA } from "../src/sim/flood.js";

const surge = (level, secs) => {
  const f = new Flood(z, flags, nx, ny, 5);
  f.setSea(level);
  const t0 = performance.now(); let steps = 0;
  while (f.t < secs) { f.step(); steps++; }
  let area = 0, above = 0;
  for (let i = 0; i < n; i++) if (!f.sea[i] && f.h[i] > 0.05) { area += 25e-6; if (z[i] + f.h[i] > level + 0.6) above++; }
  console.log(`surge ${level} m: ${area.toFixed(2)} km2 wet, ${steps} steps, ${((performance.now() - t0) / steps).toFixed(1)} ms/step`);
  return { area, above, f };
};

test("normal sea level leaves the streets dry", () => assert.ok(surge(MEAN_SEA, 60).area < 0.05));
test("higher sea floods more, and stays about level", () => {
  const a = surge(4, 500), b = surge(8, 500);
  assert.ok(b.area > a.area * 1.5);
  assert.ok(b.above < 200, `${b.above} cells above the sea level`);
  assert.ok(b.f.h.every(Number.isFinite));
});
test("rain volume is conserved and runs downhill", () => {
  const f = new Flood(z, flags, nx, ny, 5);
  f.sea.fill(0); f.h.fill(0); // closed box so that nothing leaves
  f.setRain(2000, 2000, 400, 300, 600);
  while (f.t < 300) f.step();
  const want = f.rain.cells.length * 25 * f.rain.rate * f.t;
  const got = f.h.reduce((s, v) => s + v, 0) * 25;
  console.log(`rain ${want.toFixed(0)} m3 in, ${got.toFixed(0)} m3 on the ground`);
  assert.ok(Math.abs(got / want - 1) < 0.02);
});
test("an inland area floods across its rim, and drains again", () => {
  const nx = 60, ny = 60, ground = new Float32Array(nx * ny), none = new Uint8Array(nx * ny);
  for (let r = 0; r < ny; r++) for (let c = 0; c < nx; c++) ground[r * nx + c] = 3 + c * 0.2; // rises to the east
  const cells = Int32Array.from({ length: ny }, (_, r) => r * nx); // open to the west, behind a 6 m ridge
  const run = (level, back) => {
    const f = new Flood(ground, none, nx, ny, 5, { cells, spill: new Float32Array(ny).fill(6) });
    f.setSea(level); while (f.t < 900) f.step();
    if (back) { f.setSea(MEAN_SEA); while (f.t < 3000) f.step(); }
    return { wet: f.h.filter((h) => h > 0.05).length, surface: ground[10 + 30 * nx] + f.h[10 + 30 * nx] };
  };
  assert.equal(run(5).wet, 0, "the ridge holds");
  const high = run(9);
  assert.ok(Math.abs(high.surface - 9) < 0.3 && high.wet > 1200, JSON.stringify(high));
  assert.ok(run(9, true).wet < high.wet * 0.1);
});
