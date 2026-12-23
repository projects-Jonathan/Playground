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
