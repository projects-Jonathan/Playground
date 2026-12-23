// A tsunami over the real 80 m map of Hong Kong: node --test tests/
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { Crossing, Tsunami, uplift } from "../src/sim/tsunami.js";
import { Flood, MEAN_SEA } from "../src/sim/flood.js";
const nx = 800, ny = 600, b = gunzipSync(readFileSync(new URL("../data/overview.bin", import.meta.url)));
const ground = Float32Array.from({ length: nx * ny }, (_, i) => b.readInt16LE(i * 2) / 10);
const at = (E, N) => Math.floor((848000 - N) / 80) * nx + Math.floor((E - 800000) / 80);

test("a wave leaves the line on one side, reaches the south coast, and then leaves the map", () => {
  const w = new Tsunami(ground, nx, ny, 80, MEAN_SEA);
  w.add({ height: 10, line: [38000, 45500, 53000, 41500], toward: [35500, 32500] });
  const stanley = at(840500, 807500), behind = at(850000, 801500), t0 = performance.now();
  let first = 0, top = 0, back = 0, steps = 0;
  while (w.t < 2400) {
    w.step(2.4); steps++;
    const e = w.eta(stanley) - MEAN_SEA; if (e > 1 && !first) first = w.t; top = Math.max(top, e);
    if (w.t < 300) back = Math.max(back, w.eta(behind) - MEAN_SEA);
  }
  console.log(`off Stanley after ${(first / 60).toFixed(1)} min, ${top.toFixed(1)} m; behind the line ${back.toFixed(1)} m; ${((performance.now() - t0) / steps).toFixed(1)} ms/step, ${(w.t / steps).toFixed(2)} s/step`);
  assert.ok(first > 60 && first < 900 && top > 3 && top < 25 && back < 4);
  assert.ok(w.h.every(Number.isFinite));
  w.picture(new Float32Array(nx * ny * 2)); console.log(`after 40 min the sea is still ${w.most.toFixed(1)} m off`);
});
test("a calm sea stays calm", () => {
  const w = new Tsunami(ground, nx, ny, 80, MEAN_SEA);
  while (w.t < 300) w.step(2.4);
  w.picture(new Float32Array(nx * ny * 2)); assert.ok(w.most < 0.01, `${w.most}`);
});
test("only strong, shallow earthquakes lift the sea much", () => {
  assert.ok(uplift(5.5, 10).height < 0.1 && uplift(7.5, 10).height > 1 && uplift(8.5, 5).height < 12 && uplift(7.5, 40).height < uplift(7.5, 5).height / 2);
});
test("the wave floods the land of the detailed grid", () => {
  const n = 400, z = new Float32Array(n * 300), fl = new Uint8Array(n * 300);
  for (let r = 0; r < 300; r++) for (let c = 0; c < n; c++) { const i = r * n + c; if (r >= 200) { fl[i] = 1; z[i] = -8; } else z[i] = 3 + (200 - r) * 0.05; }
  const g = new Float32Array(100 * 100).map((_, i) => (i < 5000 ? 5 : -8)), w = new Tsunami(g, 100, 100, 80, MEAN_SEA);
  w.add({ height: 6, line: [1000, 6500, 7000, 6500], toward: [4000, 0] });
  const f = new Flood(z, fl, n, 300, 5, { cells: new Int32Array(0), spill: new Float32Array(0), out: new Int32Array(0) });
  f.setWave(w, 3000, 3000);
  let wet = 0;
  while (f.t < 400) { f.step(); if (f.h[190 * n + 200] > 0.5) wet = f.t; }
  console.log(`highest ${f.peak.toFixed(1)} m, land wet until ${wet.toFixed(0)} s`);
  assert.ok(f.peak > 4 && wet > 0 && f.h.every(Number.isFinite));
});

test("the suggested line is close by, and its wave comes when it should", () => {
  for (const [name, x, y] of [["Central", 32000, 30000], ["Sha Tin", 36000, 18000], ["Tseung Kwan O", 43000, 27000], ["Yuen Long", 19000, 12000]]) {
    const c = new Crossing(ground, nx, ny, 80, [x, y, x + 4000, y + 3000]), { line, go } = c.line(), due = c.from(line), w = new Tsunami(ground, nx, ny, 80, MEAN_SEA);
    assert.ok(Math.hypot(line[2] - line[0], line[3] - line[1]) > 400, name);
    const sea = []; // cells of the area
    for (let i = 0; i < nx * ny; i++) if (c.time[i] === 0) sea.push(i);
    const mx = (line[0] + line[2]) / 2, my = (line[1] + line[3]) / 2;
    w.add({ height: 10, line, toward: [mx + go[0] * 1000, my + go[1] * 1000] });
    let first = 0, top = 0;
    while (w.t < due + 400) { w.step(2.4); let e = 0; for (const i of sea) e = Math.max(e, w.eta(i) - MEAN_SEA); if (e > 0.5 && !first) first = w.t; top = Math.max(top, e); }
    console.log(`${name}: expected after ${(due / 60).toFixed(1)} min, came after ${(first / 60).toFixed(1)} min, up to ${top.toFixed(1)} m`);
    assert.ok(due < 900 && first > 0 && Math.abs(first - due) < 60 && top > 1.5, name);
  }
});

test("a huge wave is still as high when it arrives", () => {
  const c = new Crossing(ground, nx, ny, 80, [32000, 30000, 36000, 33000]), { line, go } = c.line(), w = new Tsunami(ground, nx, ny, 80, MEAN_SEA), sea = [];
  for (let i = 0; i < nx * ny; i++) if (c.time[i] === 0) sea.push(i);
  w.add({ height: 1000, line, toward: [34000, 31500] });
  let top = 0;
  while (w.t < 90) { w.step(2.4); for (const i of sea) top = Math.max(top, w.eta(i) - MEAN_SEA); }
  assert.ok(top > 900 && top < 1150 && w.h.every(Number.isFinite), `${top}`);
});
