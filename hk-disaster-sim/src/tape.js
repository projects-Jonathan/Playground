// The recording of a disaster, as in a music player: play, pause, go back. At its end it is live, and the simulation adds to it.
const GAP = { water: 0.18, map: 0.22, b: 0.1, blocks: 0.09, dust: 0.1, far: 0.5 }; // seconds between frames
export class Tape {
  // show(channels, small state) draws a moment of the past
  constructor(show) {
    this.show = show; this.run = 0; this.worker = new Worker(new URL("./tape.worker.js", import.meta.url), { type: "module" });
    this.worker.onerror = (e) => console.error("tape worker:", e.message);
    this.worker.onmessage = ({ data }) => {
      this.asked = false;
      if (data.run !== this.run || this.live) return;
      this.show(data.out, this.small(data.t));
      this.ask();
    };
    this.reset();
  }
  reset(base) {
    this.worker.postMessage({ reset: ++this.run, base, limit: navigator.maxTouchPoints > 1 && Math.min(screen.width, screen.height) < 900 ? 70e6 : 220e6 });
    this.head = this.end = 0; this.live = this.playing = true; this.asked = false; this.want = null; this.last = {}; this.states = [];
  }
  due(name) { return this.live && this.playing && !(this.end - (this.last[name] ?? -9) < GAP[name]); }
  put(name, data, copy = true) { // data: typed array
    this.last[name] = this.end;
    if (copy) data = data.slice();
    this.worker.postMessage({ put: { name, t: this.end, data } }, [data.buffer]);
  }
  state(s) { if (!this.states.length || this.end - this.states[this.states.length - 1].t > 0.03) this.states.push({ t: this.end, ...s }); }
  small(t) { // the small state at a moment; numbers and lists of numbers are blended
    const l = this.states;
    let a = 0, b = l.length;
    while (a < b) { const m = (a + b) >> 1; if (l[m].t <= t) a = m + 1; else b = m; }
    const p = l[Math.max(0, a - 1)], q = l[Math.min(l.length - 1, a)], f = q.t > p.t ? Math.max(0, Math.min(1, (t - p.t) / (q.t - p.t))) : 0, o = { ...p };
    for (const k in p) {
      const u = p[k], v = q[k];
      if (typeof u === "number" && typeof v === "number") o[k] = u + (v - u) * f;
      else if (Array.isArray(u) && u[0]?.id) o[k] = u.map((x) => { // things with an id and numbers
        const y = v?.find((e) => e.id === x.id), z = { ...x };
        if (y) for (const n in x) if (typeof x[n] === "number") z[n] = x[n] + (y[n] - x[n]) * f;
        return z;
      });
      else if (ArrayBuffer.isView(u) && v) o[k] = u.map((x, i) => x + (v[i] - x) * f);
    }
    return o;
  }
  // Leave the live end, or move about in the past
  seek(t) {
    this.head = Math.max(0, Math.min(this.end, t));
    if (this.live) { this.live = false; this.worker.postMessage({ fresh: true }); }
    this.want = this.head; this.ask();
  }
  ask() { if (this.want !== null && !this.asked) { this.asked = true; this.worker.postMessage({ show: this.want }); this.want = null; } }
}
