import { Flood } from "./sim/flood.js";
// Runs the water off the main thread so the view stays smooth.
let f, speed = 20, last = 0, spare = [], owed = false, run = 0, timer = 0;

function tick() {
  timer = 0;
  if (!f?.running) return;
  const now = performance.now();
  let want = Math.min(0.1, (now - last) / 1000) * speed;
  last = now;
  while (want > 0 && performance.now() - now < 28) want -= f.step(Math.max(0.05, Math.min(2, want)));
  send();
  timer = setTimeout(tick, 4);
}
function send() {
  const buf = spare.pop();
  if (!buf) { owed = true; return; } // sent as soon as a buffer comes back
  owed = false;
  f.surface(buf);
  postMessage({ surface: buf, t: f.t, level: f.level, raining: !!f.rain, run }, [buf.buffer]);
}
onmessage = ({ data: m }) => {
  if (m.init) {
    f = new Flood(m.init.ground, m.init.flags, m.init.nx, m.init.ny, m.init.cell, m.init.edge);
    spare = [0, 1].map(() => new Float32Array(f.h.length));
    send();
  }
  if (m.spare) { spare.push(m.spare); if (owed) send(); }
  if (m.speed !== undefined) speed = m.speed;
  if (m.sea !== undefined) f.setSea(m.sea);
  if (m.rain) f.setRain(...m.rain);
  if (m.reset) { run = m.reset; f.reset(); send(); }
  if (f?.running && !timer) { last = performance.now(); timer = setTimeout(tick, 0); }
};
