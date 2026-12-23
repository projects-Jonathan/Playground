import RAPIER from "../lib/rapier.js";
import { Rubble, MAX, STRIDE } from "./sim/rubble.js";
// Physics runs here, off the main thread. When it cannot keep up it runs in slow motion.
const ready = RAPIER.init();
let sim, setup, speed = 1, run = 0, last = 0, acc = 0, timer = 0, spare = [0, 1].map(() => new Float32Array(MAX * STRIDE)), idle = 0, broken = [];

function tick() {
  timer = 0;
  if (!sim || !speed) return;
  const now = performance.now();
  acc = Math.min(acc + (Math.min(100, now - last) / 1000) * speed, 0.1);
  last = now;
  while (acc >= 1 / 60) {
    sim.step(); acc -= 1 / 60;
    if (performance.now() - now > 14) { acc = 0; break; }
  }
  const buf = spare.pop();
  if (buf) {
    const n = sim.write(buf);
    postMessage({ run, buf, n, awake: sim.awake, broken, hits: sim.hits, puffs: sim.puffs, ms: performance.now() - now }, [buf.buffer]);
    broken = []; sim.hits = []; sim.puffs = [];
    idle = sim.awake ? 0 : idle + 1;
  }
  if (idle < 3) timer = setTimeout(tick, Math.max(1, 15 - (performance.now() - now)));
}
function wake() { idle = 0; if (!timer) { last = performance.now(); timer = setTimeout(tick, 0); } }

onmessage = async ({ data: m }) => {
  await ready;
  if (m.spare) spare.push(m.spare);
  if (m.speed !== undefined) { const was = speed; speed = m.speed; if (!was && speed && sim) wake(); }
  if (m.init) { sim?.free(); setup = m.init; run = m.run; sim = new Rubble(RAPIER, setup); broken = []; postMessage({ ready: true, run }); }
  if (m.reset) { sim?.free(); run = m.reset; sim = new Rubble(RAPIER, setup); broken = []; wake(); }
  if (m.wind !== undefined && sim) { sim.wind = m.wind; sim.windBase = m.wind?.y ?? 0; wake(); }
  if (m.ground && sim) sim.setGround(m.ground);
  if (m.break && sim) for (const b of m.break) {
    if (b.whole) { sim.removeBuilding(b.i); broken.push(b.i); }
    sim.spawn(b.list, b.angle);
    wake();
  }
};
