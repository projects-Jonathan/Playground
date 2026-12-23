import { Flood } from "./sim/flood.js";
import { Tsunami } from "./sim/tsunami.js";
// Runs the water off the main thread so the view stays smooth.
let f, speed = 20, last = 0, spare = [], owed = false, run = 0, timer = 0, maps = [], drawn = -1, dug = false;

function tick() {
  timer = 0;
  if (!f?.running || !speed) return;
  const now = performance.now();
  let want = Math.min(0.1, (now - last) / 1000) * speed * (f.waiting ? 3 : 1); // the way across the open sea goes quicker
  last = now;
  while (want > 0 && performance.now() - now < 28) want -= f.step(Math.max(0.05, Math.min(2, want)));
  send();
  timer = setTimeout(tick, 4);
}
function send() {
  const buf = spare.pop();
  if (!buf) { owed = true; return; } // sent as soon as a buffer comes back
  owed = false;
  const w = f.wave?.of;
  if (w && w.t !== drawn && maps.length) { // the wave across the whole map
    const map = w.picture(maps.pop());
    drawn = w.t;
    postMessage({ map, t: w.t, run }, [map.buffer]);
    if (w.most < 0.04 && w.t > 600) { f.wave = null; f.applySea(); postMessage({ calm: true, run }); }
  }
  f.surface(buf);
  postMessage({ surface: buf, t: f.t, level: f.level, raining: !!f.rain, peak: f.peak, waiting: f.waiting, over: !f.running, dug, run }, [buf.buffer]);
  dug = false;
}
onmessage = ({ data: m }) => {
  if (m.init) {
    f = new Flood(m.init.ground, m.init.flags, m.init.nx, m.init.ny, m.init.cell, m.init.edge);
    spare = [0, 1].map(() => new Float32Array(f.h.length));
    send();
  }
  if (m.wave) {
    const { ground, nx, ny, cell, x, y, source } = m.wave;
    if (f.wave) f.wave.of.add(source); // on top of the waves that are still there
    else {
      const w = new Tsunami(ground, nx, ny, cell, f.level);
      w.add(source); f.setWave(w, x, y); drawn = -1;
      if (!maps.length) maps = [0, 1].map(() => new Float32Array(nx * ny * 2));
    }
  }
  if (m.spareMap) maps.push(m.spareMap);
  if (m.spare) { spare.push(m.spare); if (owed) send(); }
  if (m.speed !== undefined) speed = m.speed;
  if (m.dig) { f.dig(...m.dig); dug = true; send(); }
  if (m.pour) f.pour(...m.pour);
  if (m.sea !== undefined) f.setSea(m.sea);
  if (m.rain) f.setRain(...m.rain);
  if (m.reset) { run = m.reset; f.reset(); send(); }
  if (f?.running && speed && !timer) { last = performance.now(); timer = setTimeout(tick, 0); }
};
