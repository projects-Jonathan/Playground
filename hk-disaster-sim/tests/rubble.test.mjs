import test from "node:test";
import assert from "node:assert/strict";
import RAPIER from "../lib/rapier.js";
import { Rubble, cutBuilding } from "../src/sim/rubble.js";
await RAPIER.init();
const nx = 80, ny = 60, cell = 5;
const tower = (x, z, h = 60) => [x, z, 0, h, 24, 16, 0.4];
const scene = (boxes, g = () => 0) => new Rubble(RAPIER, { nx, ny, cell, boxes: Float32Array.from(boxes.flat()),
  ground: Float32Array.from({ length: nx * ny }, (_, i) => g((i % nx + 0.5) * cell - 200, (Math.floor(i / nx) + 0.5) * cell - 150)) });
const run = (s, secs) => { const t = performance.now(); let worst = 0; for (let i = 0; i < secs * 60; i++) { const a = performance.now(); s.step(); worst = Math.max(worst, performance.now() - a); } return [(performance.now() - t) / (secs * 60), worst]; };
const quake = { kind: "quake", push: 4, dx: 1, dz: 0 };

test("the ground has the right shape and direction", () => {
  const s = scene([], (x, z) => 20 + x * 0.05 + z * 0.1);
  for (const [x, z] of [[-100, -80], [120, 60]]) {
    const hit = s.world.castRay(new RAPIER.Ray({ x, y: 200, z }, { x: 0, y: -1, z: 0 }), 400, true);
    s.world.step();
    const h2 = hit ?? s.world.castRay(new RAPIER.Ray({ x, y: 200, z }, { x: 0, y: -1, z: 0 }), 400, true);
    assert.ok(Math.abs(200 - (h2.timeOfImpact ?? h2.toi) - (20 + x * 0.05 + z * 0.1)) < 0.2);
  }
});
test("a shaken tower comes down, shatters and settles on the ground", () => {
  let s, n0, ms;
  for (let k = 0; k < 6; k++) { // random, so every one of several must fall
  s = scene([tower(0, 0)]);
  s.removeBuilding(0);
  s.spawn(cutBuilding(tower(0, 0), () => true, 40, quake), 0.4);
  n0 = s.chunks.length; [ms] = run(s, 16);
  const top = Math.max(...s.chunks.map((c) => c.body.translation().y)), low = Math.min(...s.chunks.map((c) => c.body.translation().y));
  console.log(`${n0} blocks -> ${s.chunks.length}, pile ${top.toFixed(1)} m high from 60 m, awake ${s.awake}, ${ms.toFixed(2)} ms/step`);
  assert.ok(top < 40 && low > -1 && s.chunks.length > n0 && s.awake < s.chunks.length * 0.2);
  }
});
test("a blast throws blocks away from it, and falling blocks strike a neighbour", () => {
  const s = scene([tower(0, 0), tower(34, 0)]);
  s.removeBuilding(0);
  s.spawn(cutBuilding(tower(0, 0), () => true, 40, { kind: "blast", x: -40, z: 0, push: 18, dx: 1, dz: 0 }), 0.4);
  run(s, 6);
  const mean = s.chunks.reduce((a, c) => a + c.body.translation().x, 0) / s.chunks.length;
  const best = Math.max(...s.hits.filter((_, i) => i % 4 === 1), 0);
  console.log(`mean shift ${mean.toFixed(1)} m, ${s.hits.length / 4} hits on the neighbour, hardest ${best.toFixed(3)} m/s`);
  assert.ok(mean > 3 && s.hits.length && s.hits[0] === 1);
});
test("a large collapse stays affordable", () => {
  const s = scene([]);
  for (let i = 0; i < 48; i++) s.spawn(cutBuilding(tower((i % 8) * 42 - 150, Math.floor(i / 8) * 42 - 110, 50), () => true, 24, quake), 0.4);
  const n0 = s.chunks.length, [ms, worst] = run(s, 7);
  console.log(`${n0} -> ${s.chunks.length} blocks, ${ms.toFixed(1)} ms/step, worst ${worst.toFixed(1)}`);
  assert.ok(ms < 30);
});
