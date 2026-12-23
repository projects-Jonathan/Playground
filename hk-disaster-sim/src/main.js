import * as THREE from "three";
import { MapControls } from "../lib/MapControls.js";
import { loadOverview, loadArea, rim, Backdrop, Surroundings, Terrain, Buildings, Water, U } from "./world.js";
import { PLACES, toGrid } from "./places.js";
import { Effects, Blocks } from "./effects.js";
import { cutBuilding, MAX as MAX_BLOCKS, STRIDE } from "./sim/rubble.js";
import { Blast, overpressure, radiusFor, blastCapacity, blastLevel, craterRadius, fireballRadius } from "./sim/blast.js";
import { Quake, quakeLevel } from "./sim/quake.js";
import { MEAN_SEA } from "./sim/flood.js";

const $ = (s) => document.querySelector(s), $$ = (s) => [...document.querySelectorAll(s)];
const renderer = new THREE.WebGLRenderer({ canvas: $("#view"), antialias: true, powerPreference: "high-performance" });
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.shadowMap.autoUpdate = false; // redrawn only while something moves
const scene = new THREE.Scene();
scene.background = new THREE.Color(0xaeb9c1);
scene.fog = new THREE.Fog(0xaeb9c1, 16000, 110000);
const camera = new THREE.PerspectiveCamera(45, 1, 5, 120000);
const controls = new MapControls(camera, renderer.domElement);
Object.assign(controls, { enableDamping: true, dampingFactor: 0.12, minDistance: 80, maxDistance: 60000, maxPolarAngle: 1.5 });
scene.add(new THREE.HemisphereLight(0xdfeaf2, 0x6b665e, 1.5));
const sun = new THREE.DirectionalLight(0xfff1dc, 2.6);
sun.position.set(1600, 2600, 1500); // from the south-east
sun.castShadow = true;
sun.shadow.mapSize.set(4096, 4096);
Object.assign(sun.shadow.camera, { left: -2500, right: 2500, top: 2100, bottom: -2100, near: 100, far: 6500 });
sun.shadow.bias = -0.0006; sun.shadow.normalBias = 1.5;
scene.add(sun);
const fx = new Effects(scene), blocks = new Blocks(scene, MAX_BLOCKS, STRIDE);

const S = { mode: "flood", flood: "sea", blast: null, quake: null, target: new THREE.Vector2(), shake: 0, ratio: 1.5, slow: 0, run: 0, blocks: 0, awake: 0 };
let R, terrain, buildings, water, worker, surface, wetInfo = "", world, back, around, phys, loading = 0, pick = null;
const val = (id) => +$("#" + id).value;
const speed = () => 2 ** val("speed");
const tonnes = () => 10 ** val("tnt");
const busy = () => loading === 2;
const corner = (v, half, lo, hi) => Math.min(hi, Math.max(lo, Math.round((v - half) / 1000) * 1000));
let fetching = false;

// Load the 4 x 3 km around a point (HK1980 Grid). With `stay`, the camera keeps its place in the world and the old
// area stays on screen until the new one is ready. `quiet`: unasked, so give up if there is damage by then.
async function load(E, N, stay = false, quiet = false) {
  if (loading === 1 || fetching) return;
  if (stay && R) fetching = true;
  else { loading = 1; $("#load").hidden = false; $("#load").textContent = "Loading map…"; }
  try {
    const next = await loadArea(corner(E, 2000, 800000, 860000), corner(N, 1500, 800000, 845000), world);
    if (quiet && S.used) return;
    const old = R;
    worker?.terminate();
    if (terrain) { scene.remove(terrain.group, buildings.mesh, water.mesh); terrain.dispose(); buildings.dispose(); water.dispose(); }
    R = next; terrain = new Terrain(R); buildings = new Buildings(R, terrain); water = new Water(R, terrain);
    scene.add(terrain.group, buildings.mesh, water.mesh);
    back.place(R);
    worker = new Worker(new URL("./flood.worker.js", import.meta.url), { type: "module" });
    worker.onmessage = ({ data }) => {
      if (data.run !== S.run) { worker.postMessage({ spare: data.surface }, [data.surface.buffer]); return; } // from before a reset
      const old = surface; surface = data.surface; S.water = data;
      water.set(surface);
      if (old) worker.postMessage({ spare: old }, [old.buffer]);
    };
    worker.onerror = (e) => console.error("flood worker:", e.message);
    surface = null; S.run = 0; S.water = { t: 0, level: MEAN_SEA };
    worker.postMessage({ init: { ground: R.ground, flags: R.flags, nx: R.nx, ny: R.ny, cell: R.cell, edge: rim(R, world) } });
    S.physRun = (S.physRun ?? 0) + 1; S.physReady = false;
    phys.postMessage({ run: S.physRun, init: { ground: R.ground, nx: R.nx, ny: R.ny, cell: R.cell, boxes: buildings.box } });
    clear();
    const x = E - R.west - R.w / 2, z = R.south + R.d / 2 - N;
    if (stay && old) {
      const dx = old.west - R.west, dz = R.south - old.south;
      for (const v of [camera.position, controls.target]) { v.x += dx; v.z += dz; }
    } else {
      controls.target.set(x, 0, z);
      camera.position.set(x + 700, 900, z + (nearSeaNorth(E, N) ? -1500 : 1500));
    }
    aim(THREE.MathUtils.clamp(x, -1900, 1900), THREE.MathUtils.clamp(z, -1400, 1400));
    pick = null;
    renderer.shadowMap.needsUpdate = true;
    around.update(camera, R); buildings.detail(camera);
    drawMini();
    loading = 2; $("#load").hidden = true;
  } catch (e) {
    console.error(e);
    if (fetching) quietUntil = performance.now() + 15000; // keep the old area, try again later
    else $("#load").textContent = `Could not load the map (${e.message}). Reload to try again.`;
  } finally { fetching = false; }
}
// Nothing damaged yet: the active area follows the view once it comes to rest
let still = 0, quietUntil = 0;
const lastView = new THREE.Vector3();
function follow(now) {
  const t = controls.target, moved = lastView.distanceTo(camera.position) > 2;
  lastView.copy(camera.position);
  if (moved || S.used || fetching || now < quietUntil) { still = now; return; }
  if (now - still < 400 || camera.position.distanceTo(t) > 6000) return;
  if (Math.abs(t.x) < R.w * 0.35 && Math.abs(t.z) < R.d * 0.35) return;
  const E = R.west + R.w / 2 + t.x, N = R.south + R.d / 2 - t.z, c = corner(E, 2000, 800000, 860000), s = corner(N, 1500, 800000, 845000);
  if (c !== R.west || s !== R.south) load(E, N, true, true);
}
function nearSeaNorth(E, N) { // look inland from the water when it is close by
  for (let d = 200; d < 1600; d += 80) {
    if (back.height(E, N - d) < 0) return false;
    if (back.height(E, N + d) < 0) return true;
  }
  return false;
}

// --- physics: destroyed buildings become rigid blocks -----------------------------------
phys = new Worker(new URL("./rubble.worker.js", import.meta.url), { type: "module" });
phys.onerror = (e) => { console.error("physics worker:", e.message); S.physReady = false; };
phys.onmessage = ({ data: m }) => {
  if (m.ready) { if (m.run === S.physRun) S.physReady = true; return; }
  if (m.run === S.physRun) {
    blocks.set(m.buf, m.n); S.blocks = m.n; S.awake = m.awake; S.physMs = m.ms; S.pending = 0;
    for (const i of m.broken) buildings.gone[i] = 1;
    if (m.broken.length) buildings.write();
    for (let k = 0; k < m.puffs.length; k += 4) {
      const s = m.puffs[k + 3];
      fx.puff(m.puffs[k], m.puffs[k + 1], m.puffs[k + 2], (Math.random() - 0.5) * 6, 1.5, (Math.random() - 0.5) * 6, 5 + s * 1.6, 3 + Math.random() * 4, 0.52 + Math.random() * 0.14);
    }
    for (let k = 0; k < m.hits.length; k += 4) { // blocks striking standing buildings
      const v = m.hits[k + 1], l = v > 0.9 ? 4 : v > 0.35 ? 3 : v > 0.12 ? 2 : v > 0.03 ? 1 : 0;
      buildings.hit(m.hits[k], l, m.hits[k + 2], m.hits[k + 3], 0, { kind: "hit", push: 3 });
    }
    renderer.shadowMap.needsUpdate = true;
  }
  phys.postMessage({ spare: m.buf }, [m.buf.buffer]);
};
let breaking = [];
function shatter(i) { // returns false when there is no room: then the simple collapse animation is used
  const b = buildings, whole = b.level[i] === 4;
  if (!S.physReady || b.gone[i] || b.type[i] >= 2) return false;
  const d = Math.hypot(b.cx[i] - camera.position.x, b.base[i] - camera.position.y, b.cz[i] - camera.position.z);
  const crowd = S.blocks + (S.pending ?? 0), room = MAX_BLOCKS - crowd;
  const budget = Math.min(d < 700 ? 40 : d < 1500 ? 18 : 8, Math.max(4, room / 12) | 0);
  if (room < budget || (!whole && room < MAX_BLOCKS * 0.8)) return false;
  const p = b.push[i] ?? { kind: "quake", push: 4 }, a = Math.random() * 6.283, Q = S.quake;
  const cause = { dx: b.tiltX[i] || Math.cos(a), dz: b.tiltZ[i] || Math.sin(a), ...p };
  if (Q) { cause.vx = Q.vx[i] * 3; cause.vz = Q.vz[i] * 3; }
  const box = b.box.subarray(i * 7, i * 7 + 7);
  let list = cutBuilding(box, (x, z) => b.inside(i, x, z), whole ? budget : 60, cause, [b.sx[i], b.sz[i]], 0.42);
  if (!whole) { // badly damaged: a few pieces of the side break away
    const keep = [];
    for (let n = 0; n < 4; n++) {
      const k = ((Math.random() * list.length) / 13 | 0) * 13, f = list.slice(k, k + 13);
      if (f.length < 13) continue;
      const ox = f[0] - box[0], oz = f[2] - box[1], l = Math.hypot(ox, oz) || 1, out = Math.max(box[4], box[5]) * 0.5 + 2;
      f[0] = box[0] + (ox / l) * out; f[2] = box[1] + (oz / l) * out; f[3] *= 0.5; f[4] *= 0.5; f[5] *= 0.5; f[6] = (ox / l) * 4; f[7] = 0; f[8] = (oz / l) * 4;
      keep.push(...f);
    }
    list = Float32Array.from(keep);
  }
  S.pending = (S.pending ?? 0) + list.length / 13;
  breaking.push({ i, whole, list, angle: box[6] });
  return true;
}

function aim(x, z) {
  S.target.set(x, z);
  const c = Math.floor((x + R.w / 2) / R.cell), r = Math.floor((z + R.d / 2) / R.cell), o = buildings.owner[r * R.nx + c];
  const E = Math.round(R.west + x + R.w / 2), N = Math.round(R.south + R.d / 2 - z);
  S.place = (o >= 0 && buildings.names[o]) || (R.flags[r * R.nx + c] & 1 ? "Harbour / sea" : `HK Grid ${E}, ${N}`);
  refresh();
}

function refresh() { // labels and the marks on the ground
  const t = tonnes(), m = S.mode;
  $("#o-level").textContent = `${val("level").toFixed(1)} m`;
  $("#o-rain").textContent = `${val("rain")} mm/h`; $("#o-rad").textContent = `${val("rad")} m`;
  $("#o-tnt").textContent = t < 1000 ? `${t < 10 ? t.toFixed(1) : Math.round(t)} t` : `${(t / 1000).toFixed(1)} kt`;
  $("#o-mag").textContent = val("mag").toFixed(1); $("#o-dep").textContent = `${val("dep")} km`;
  $("#o-exag").textContent = `×${val("exag")}`; $("#o-speed").textContent = `×${speed()}`;
  $$("[data-mode]").forEach((b) => b.setAttribute("aria-pressed", b.dataset.mode === m));
  $$("[data-flood]").forEach((b) => b.setAttribute("aria-pressed", b.dataset.flood === S.flood));
  $$("[data-for]").forEach((b) => (b.hidden = b.dataset.for !== m));
  $$("[data-sub]").forEach((b) => (b.hidden = b.dataset.sub !== S.flood));
  $("#run").textContent = m === "flood" ? (S.flood === "sea" ? "Raise the sea" : "Start the rain") : m === "blast" ? "Detonate" : "Start shaking";
  const sea = m === "flood" && S.flood === "sea";
  U.uTarget.value.set(S.target.x, S.target.y, m === "blast" ? radiusFor(45, t) : m === "quake" ? 25 : val("rad"), sea || S.blast || S.quake ? 0 : 1);
  U.uRings.value.set(m === "blast" ? radiusFor(22, t) : 0, m === "blast" ? radiusFor(10, t) : 0, 0);
  $("#where").textContent = sea ? "Whole coastline" : `Target: ${S.place}`;
  worker?.postMessage({ speed: (S.flood === "sea" ? 20 : 60) * speed() });
  phys.postMessage({ speed: speed() });
}

function run() {
  if (!busy()) return;
  S.used = true;
  if (S.mode === "flood") {
    if (S.flood === "sea") { worker.postMessage({ sea: val("level") }); $("#drain").hidden = false; }
    else worker.postMessage({ rain: [S.target.x + R.w / 2, S.target.y + R.d / 2, val("rad"), val("rain"), 3600] });
  } else if (S.mode === "blast") {
    if (S.blast) endBlast();
    const { x, y: z } = S.target, t = tonnes(), y = terrain.height(x, z) ?? 0;
    S.blast = new Blast(x, z, t); around.startBlast(S.blast);
    // farthest first, so finished buildings can be popped off the end
    S.queue = Array.from({ length: buildings.n }, (_, i) => [Math.hypot(buildings.cx[i] - x, buildings.cz[i] - z), i]).sort((a, b) => b[0] - a[0]);
    const cr = craterRadius(t);
    if (cr > R.cell && y > 0.5) { terrain.crater(x, z, cr); phys.postMessage({ ground: terrain.y }); }
    U.uScorch.value.set(x, z, fireballRadius(t) * 1.6);
    fx.explode(x, Math.max(y, MEAN_SEA), z, t, (a, b) => terrain.height(a, b));
    S.shake = Math.min(1, 0.25 + Math.log10(t + 1) * 0.2);
  } else {
    const b = buildings;
    b.sx.fill(0); b.sz.fill(0);
    S.quake = new Quake(b, S.target.x, S.target.y, val("mag"), val("dep"));
    around.startQuake(S.quake);
  }
  refresh();
}
function endBlast() { S.blast = null; U.uShock.value.w = 0; fx.shock(1, 0); }

function clear() {
  S.used = false; around.reset();
  endBlast(); S.quake = null; S.shake = 0; U.uQuake.value.w = 0; U.uScorch.value.z = 0;
  fx.reset(); blocks.set([], 0); S.blocks = S.awake = S.pending = 0; breaking = []; wetInfo = ""; $("#drain").hidden = true;
}
function reset() {
  if (!busy()) return;
  clear(); terrain.reset(); buildings.reset(); worker.postMessage({ reset: ++S.run }); S.water = { t: 0, level: MEAN_SEA }; phys.postMessage({ reset: ++S.physRun });
  renderer.shadowMap.needsUpdate = true; refresh();
}

const onCollapse = (i) => {
  const b = buildings;
  shatter(i);
  if (b.level[i] === 4 || Math.random() < 0.3) fx.collapse(b.cx[i], b.base[i], b.cz[i], b.size[i], b.h[i]);
};

function simulate(dt) {
  const b = buildings;
  let dirty = false;
  if (S.blast) {
    const B = S.blast, r = B.step(dt), q = S.queue;
    while (q.length && q[q.length - 1][0] <= r) {
      const [d, i] = q.pop();
      const p = overpressure(d, B.tonnes), cap = blastCapacity(b.type[i], b.hs[i], b.rnd[i]);
      b.hit(i, blastLevel(p, cap), b.cx[i] - B.x, b.cz[i] - B.z, Math.random() * 0.1, { kind: "blast", x: B.x, z: B.z, push: Math.min(38, 5 + (p / cap) * 5) });
    }
    const s = Math.min(1, overpressure(r, B.tonnes) / 40);
    U.uShock.value.set(B.x, B.z, r, s); fx.shock(r, s);
    if (r > 5200 && !q.length) { endBlast(); refresh(); }
  }
  if (S.quake) {
    const Q = S.quake, ex = val("exag");
    Q.step(dt);
    for (let i = 0; i < b.n; i++) {
      const l = quakeLevel(Q.drift(i), Q.cap[i]);
      if (l > b.level[i]) b.hit(i, l);
      const lim = b.hs[i] * 0.16, k = Math.min(ex, lim / (Math.hypot(Q.ux[i], Q.uz[i]) + 1e-6));
      const s = b.type[i] === 3 ? k * 0.2 : k; // the pieces of a long bridge must not swing apart
      b.sx[i] = Q.ux[i] * s; b.sz[i] = Q.uz[i] * s;
    }
    const sh = Q.shaking() * Math.min(1, Q.pga * 1.6);
    U.uQuake.value.set(Q.x, Q.z, Q.t, sh * 1.6);
    S.shake = Math.max(S.shake, sh * 0.45);
    dirty = true;
    if (Q.done) { S.quake = null; U.uQuake.value.w = 0; b.sx.fill(0); b.sz.fill(0); refresh(); }
  }
  around.simulate(dt, S.blast, S.water.level, val("exag"), R);
  if (b.update(dt, onCollapse) || dirty) { b.write(); renderer.shadowMap.needsUpdate = true; }
  if (breaking.length) { phys.postMessage({ break: breaking }); breaking = []; }
  fx.update(dt);
}

const LEVELS = [["Undamaged", "#a8aaad"], ["Light", "#c7b36b"], ["Moderate", "#cc7329"], ["Severe", "#8c2b1a"], ["Collapsed", "#3d3633"]];
$("#damage").innerHTML = LEVELS.map(([n, c]) => `<li><i style="background:${c}"></i>${n}<b>0</b></li>`).join("");
const counts = $$("#damage b");
function report() {
  const c = [0, 0, 0, 0, 0];
  for (const l of buildings.level) c[l]++;
  counts.forEach((e, i) => (e.textContent = c[i].toLocaleString()));
  const out = [];
  if (surface && (S.water.t > 0 || wetInfo)) {
    let area = 0, deep = 0;
    for (let i = 0; i < surface.length; i++) if (!(R.flags[i] & 3)) { const d = surface[i] - R.ground[i]; if (d > 0.1) { area++; if (d > deep) deep = d; } }
    const wet = buildings.soak(surface, R.ground);
    buildings.write();
    wetInfo = `Sea level: ${S.water.level.toFixed(1)} m${S.water.raining ? ", raining" : ""}\nStreets and land under water: ${((area * R.cell * R.cell) / 1e6).toFixed(2)} km²\nBuildings reached: ${wet.toLocaleString()}\nDeepest: ${deep.toFixed(1)} m\nFlood time: ${(S.water.t / 60).toFixed(1)} min`;
    out.push(wetInfo);
  }
  if (S.quake) out.push(`Shaking: ${Math.min(S.quake.t, S.quake.seconds).toFixed(0)} of ${S.quake.seconds.toFixed(0)} s\nPeak ground acceleration: ${S.quake.pga.toFixed(2)} g`);
  if (S.blast) out.push(`Shock front: ${Math.round(S.blast.r)} m`);
  if (S.blocks) out.push(`Falling blocks: ${S.awake.toLocaleString()} of ${S.blocks.toLocaleString()}`);
  $("#extra").textContent = out.join("\n");
  offerArea(); drawMini();
}

function size() {
  const w = innerWidth, h = innerHeight;
  if (!w || !h) return;
  renderer.setPixelRatio(Math.min(devicePixelRatio, S.ratio));
  renderer.setSize(w, h, false);
  camera.aspect = w / h; camera.updateProjectionMatrix();
  fx.uni.uScale.value = renderer.domElement.height / (2 * Math.tan((camera.fov * Math.PI) / 360));
}
addEventListener("resize", size); size();

let last = performance.now(), frames = 0, since = last, tReport = 0, tAround = 0;
const jolt = new THREE.Vector3();
function frame(now) {
  requestAnimationFrame(frame);
  const real = Math.min(0.05, (now - last) / 1000);
  last = now;
  if (!busy()) return;
  simulate(real * speed());
  controls.update();
  const ex = R.west + R.w / 2, ey = R.south + R.d / 2; // keep the view over Hong Kong
  controls.target.x = THREE.MathUtils.clamp(controls.target.x, 801000 - ex, 863000 - ex);
  controls.target.z = THREE.MathUtils.clamp(controls.target.z, ey - 847000, ey - 801000);
  const floor = heightAt(camera.position.x, camera.position.z) + 6;
  if (camera.position.y < floor) camera.position.y = floor;
  const near = THREE.MathUtils.clamp((camera.position.y - floor) * 0.12, 3, 400);
  if (Math.abs(near / camera.near - 1) > 0.1) { camera.near = near; camera.updateProjectionMatrix(); }
  water.uni.uTime.value = back.seaUni.uTime.value = now / 1000;
  back.sea.position.y = S.water?.level ?? MEAN_SEA;
  const k = S.shake * Math.min(8, camera.position.distanceTo(controls.target) * 0.006);
  jolt.set(Math.sin(now * 0.041) * k, Math.sin(now * 0.053 + 1) * k, Math.sin(now * 0.047 + 2) * k);
  S.shake *= Math.exp(-1.4 * real);
  camera.position.add(jolt); renderer.render(scene, camera); camera.position.sub(jolt);
  frames++;
  if (now - tReport > 400) { tReport = now; report(); }
  if (now - tAround > 150) { tAround = now; follow(now); around.update(camera, R); if (buildings.detail(camera)) renderer.shadowMap.needsUpdate = true; }
  if (now - since > 1000) { S.fps = (frames * 1000) / (now - since); $("#fps").textContent = `${S.fps.toFixed(0)} fps`; frames = 0; since = now; adapt(); }
}
// On a slow machine draw fewer pixels, but only while that really helps: a browser
// may simply be capping the frame rate, and then the sharp picture comes back.
function adapt() {
  if (S.fixed || document.hidden) { S.slow = 0; return; }
  if (S.trial && ++S.trial.n === 3) {
    if (S.fps < S.trial.fps * 1.1) { S.ratio = S.trial.ratio; S.fixed = true; size(); }
    S.trial = null; S.slow = 0;
    return;
  }
  if (S.trial) return;
  S.slow = S.fps < 42 ? S.slow + 1 : 0;
  const now = Math.min(devicePixelRatio, S.ratio);
  if (S.slow > 2 && now > 0.7) { S.trial = { n: 0, fps: S.fps, ratio: S.ratio }; S.ratio = now * 0.75; size(); }
}

// click (not drag) sets the target: walk the ray until it meets a building or the ground
const ray = new THREE.Raycaster(), down = new THREE.Vector2();
renderer.domElement.addEventListener("pointerdown", (e) => down.set(e.clientX, e.clientY));
renderer.domElement.addEventListener("pointerup", (e) => {
  if (e.button || !busy() || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5) return;
  ray.setFromCamera(new THREE.Vector2((e.clientX / innerWidth) * 2 - 1, 1 - (e.clientY / innerHeight) * 2), camera);
  const { origin: o, direction: d } = ray.ray;
  for (let t = 0; t < 90000; ) {
    const x = o.x + d.x * t, y = o.y + d.y * t, z = o.z + d.z * t;
    const c = Math.floor((x + R.w / 2) / R.cell), r = Math.floor((z + R.d / 2) / R.cell);
    if (c < 0 || r < 0 || c >= R.nx || r >= R.ny) {
      const E = R.west + R.w / 2 + x, N = R.south + R.d / 2 - z;
      if (y <= Math.max(farHeight(E, N) ?? 0, MEAN_SEA)) { if (back.height(E, N) !== null) { if (S.used) { pick = [E, N]; offerArea(); } else { $("#place").value = ""; load(E, N, true); } } return; }
      t += Math.max(4, (y - 960) * 0.8);
      continue;
    }
    const i = r * R.nx + c, own = buildings.owner[i];
    if (y <= Math.max(terrain.y[i], MEAN_SEA) || (own >= 0 && buildings.level[own] < 4 && y <= buildings.top[i])) { pick = null; aim(x, z); offerArea(); return; }
    t += 2.5;
  }
});

const farHeight = (E, N) => around.height(E, N) ?? back.height(E, N);
function heightAt(x, z) { return terrain.height(x, z) ?? farHeight(R.west + R.w / 2 + x, R.south + R.d / 2 - z) ?? 0; }

// Outside the active area: offer to move it (a click there moves it at once if nothing has happened yet)
function offerArea() {
  S.offer = pick;
  $("#offer").hidden = !S.offer;
}
$("#offer button").addEventListener("click", () => { if (S.offer) { $("#place").value = ""; load(...S.offer, true); } });

// Overview map
const mini = $("#mini"), pic = document.createElement("canvas");
function paintMini() {
  const { nx, ny, ground: g } = world, x = pic.getContext("2d");
  pic.width = nx; pic.height = ny;
  const im = x.createImageData(nx, ny);
  for (let i = 0; i < nx * ny; i++) {
    const s = 1 + Math.max(-0.4, Math.min(0.4, ((g[i] - (g[i - 1] ?? g[i])) - (g[i] - (g[i - nx] ?? g[i]))) * 0.012));
    const c = g[i] < 0 ? [38, 62, 82] : [104 * s, 116 * s, 104 * s];
    im.data.set([...c, 255], i * 4);
  }
  x.putImageData(im, 0, 0);
  x.fillStyle = "#d8d9da";
  for (let k = 0; k < world.tall.length; k += 7) if (world.tall[k + 3] >= 25) x.fillRect(world.tall[k] / 80, world.tall[k + 1] / 80, 1.4, 1.4);
}
function drawMini() {
  const x = mini.getContext("2d"), k = mini.width / 64000, ex = R.west + R.w / 2 - 800000, ey = 848000 - R.south - R.d / 2;
  x.drawImage(pic, 0, 0, mini.width, mini.height);
  x.strokeStyle = "#ff7a33"; x.lineWidth = 3;
  x.strokeRect((ex - R.w / 2) * k, (ey - R.d / 2) * k, R.w * k, R.d * k);
  x.fillStyle = "#fff"; x.beginPath(); x.arc((ex + camera.position.x) * k, (ey + camera.position.z) * k, 5, 0, 7); x.fill();
}
mini.addEventListener("click", (e) => {
  const b = mini.getBoundingClientRect();
  $("#place").value = "";
  load(800000 + ((e.clientX - b.left) / b.width) * 64000, 848000 - ((e.clientY - b.top) / b.height) * 48000);
});
$("#place").addEventListener("change", (e) => { if (e.target.value) load(...toGrid(...e.target.value.split(",").map(Number))); });

$$("[data-mode]").forEach((b) => b.addEventListener("click", () => { S.mode = b.dataset.mode; refresh(); }));
$$("[data-flood]").forEach((b) => b.addEventListener("click", () => { S.flood = b.dataset.flood; refresh(); }));
$$("[data-level]").forEach((b) => b.addEventListener("click", () => { $("#level").value = b.dataset.level; refresh(); }));
$$("input[type=range]").forEach((e) => e.addEventListener("input", refresh));
$("#run").addEventListener("click", run);
$("#reset").addEventListener("click", reset);
$("#drain").addEventListener("click", () => { worker.postMessage({ sea: MEAN_SEA }); $("#drain").hidden = true; });
$("#about-btn").addEventListener("click", () => $("#about").showModal());

if (["localhost", "127.0.0.1"].includes(location.hostname)) window.sim = { S, scene, get around() { return around; }, camera, controls, renderer, aim, U, load, toGrid, fx, get b() { return buildings; }, get R() { return R; }, get surface() { return surface; } };

(async () => {
  try {
    world = await loadOverview();
    back = new Backdrop(world);
    around = new Surroundings(back);
    around.onCollapse = (x, y, z, size, h) => { if (Math.random() < 0.5 && Math.hypot(x - camera.position.x, z - camera.position.z) < 3000) fx.collapse(x, y, z, size, h); };
    scene.add(back.group);
    paintMini();
    $("#place").innerHTML = `<option value="">Choose a place…</option>` + Object.entries(PLACES).map(([g, l]) =>
      `<optgroup label="${g}">${l.map(([n, a, b]) => `<option value="${a},${b}">${n}</option>`).join("")}</optgroup>`).join("");
    $("#place").selectedIndex = 1;
    await load(...toGrid(...PLACES["Hong Kong Island"][0].slice(1)));
    requestAnimationFrame(frame);
  } catch (e) { console.error(e); $("#load").textContent = `Could not start (${e.message}).`; }
})();
