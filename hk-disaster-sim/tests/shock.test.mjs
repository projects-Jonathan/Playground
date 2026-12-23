// Runs the simulations on the real Central data: node --test tests/
import test from "node:test";
import assert from "node:assert/strict";
import { raw } from "./area.mjs";
import { overpressure, radiusFor, blastCapacity, blastLevel } from "../src/sim/blast.js";
import { Quake, quakeLevel } from "../src/sim/quake.js";

let seed = 1;
const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const gauss = () => Math.sqrt(-2 * Math.log(rand())) * Math.cos(6.283 * rand());
const B = { n: raw.length, cx: [], cz: [], hs: [], ground: [], type: [], rnd: [] };
for (const b of raw) {
  B.cx.push(b.x); B.cz.push(b.y);
  B.hs.push(Math.max(3, b.h + (b.p >= 0 ? b.b - raw[b.p].b : 0)));
  B.ground.push(b.p >= 0 ? raw[b.p].b : b.b); B.type.push(b.t); B.rnd.push(gauss());
}

test("blast falls off with distance and grows with size", () => {
  assert.ok(overpressure(50, 1) > overpressure(100, 1) && overpressure(100, 10) > overpressure(100, 1));
  for (const t of [1, 20, 1000, 10000]) {
    const c = [0, 0, 0, 0, 0];
    for (let i = 0; i < B.n; i++) c[blastLevel(overpressure(Math.hypot(B.cx[i], B.cz[i]), t), blastCapacity(B.type[i], B.hs[i], B.rnd[i]))]++;
    console.log(`blast ${t} t: 45 kPa to ${radiusFor(45, t).toFixed(0)} m, levels ${c}`);
  }
});
test("shaking grows with magnitude and depends on height", () => {
  const share = [];
  for (const M of [5, 6, 7, 8, 8.5]) {
    seed = 7;
    const q = new Quake(B, 0, 0, M, 10, rand);
    while (!q.done) q.step(1 / 30);
    const c = [0, 0, 0, 0, 0], band = [[0, 0], [0, 0], [0, 0]];
    for (let i = 0; i < B.n; i++) {
      const l = quakeLevel(q.drift(i), q.cap[i]); c[l]++;
      const k = B.hs[i] < 20 ? 0 : B.hs[i] < 70 ? 1 : 2; band[k][0]++; if (l > 2) band[k][1]++;
    }
    share.push(c[4]);
    console.log(`M${M}: pga ${q.pga.toFixed(2)} g, levels ${c}, severe+ low/mid/high ${band.map(([a, b]) => ((100 * b) / a).toFixed(0) + "%")}`);
  }
  assert.ok(share[4] > share[2] && share[2] > share[0]);
});
