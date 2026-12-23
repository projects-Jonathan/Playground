import * as THREE from "three";
import { MapControls } from "../lib/MapControls.js";
import { drowned, loadOverview, loadArea, rim, Backdrop, Surroundings, Terrain, Buildings, Water, U } from "./world.js";
import { God, NUKE, METEOR, BUBBLE, TWISTER, LASER } from "./god.js";
import { Sweep, TWISTER as EF, ballVolume, meteorTonnes, splashHeight, sunk } from "./sim/powers.js";
import { Effects, Blocks } from "./effects.js";
import { CUT, cutBuilding, MAX as MAX_BLOCKS, STRIDE } from "./sim/rubble.js";
import { Tape } from "./tape.js";
import { Blast, overpressure, radiusFor, blastCapacity, blastLevel, craterRadius, fireballRadius } from "./sim/blast.js";
import { Quake, quakeLevel } from "./sim/quake.js";
import { MEAN_SEA } from "./sim/flood.js";
import { Crossing, uplift } from "./sim/tsunami.js";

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

const S = { gods: [], craters: [], god: false, other: "nuke", burst: "ground", pour: null, path: null, start: null, hover: null, mode: "flood", flood: "sea", blasts: [], burns: [], quake: null, target: new THREE.Vector2(), shake: 0, ratio: 1.5, slow: 0, run: 0, line: null, own: false, go: null, end: null, clock: 0, epi: null, wave: false, blocks: 0, awake: 0 };
let R, terrain, buildings, water, worker, surface, wetInfo = "", world, back, around, phys, loading = 0, pick = null;
const val = (id) => +$("#" + id).value;
const speed = () => 2 ** val("speed");
const waveHeight = () => { const h = 10 ** val("wave"); return h < 10 ? Math.round(h * 2) / 2 : h < 100 ? Math.round(h) : Math.round(h / 10) * 10; };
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
    worker?.terminate(); S.bed = null; U.uPits.value.forEach((v) => v.set(0, 0, 0, 0)); U.uCutR.value.forEach((v) => v.set(0, 0)); S.map = null; S.crossing = null;
    if (terrain) { scene.remove(terrain.group, buildings.mesh, water.mesh); terrain.dispose(); buildings.dispose(); water.dispose(); }
    R = next; terrain = new Terrain(R); buildings = new Buildings(R, terrain); water = new Water(R, terrain);
    scene.add(terrain.group, buildings.mesh, water.mesh);
    back.place(R);
    worker = new Worker(new URL("./flood.worker.js", import.meta.url), { type: "module" });
    worker.onmessage = ({ data }) => {
      if (data.map) { // tsunami, over the whole map
        if (data.run !== S.run) { worker.postMessage({ spareMap: data.map }, [data.map.buffer]); return; }
        const old = S.map;
        S.map = data.map; S.waveTime = data.t;
        if (old) worker.postMessage({ spareMap: old }, [old.buffer]);
        if (tape.live) back.showWave(S.map);
        if (performance.now() - (S.drowned ?? 0) > 500 && tape.live) { S.drowned = performance.now(); around.drown(S.map, R); }
        if (tape.due("map")) tape.put("map", S.map);
        return;
      }
      if (data.calm) { if (data.run === S.run) { S.wave = false; S.map = null; if (tape.live) back.hideWave(); refresh(); } return; }
      if (data.run !== S.run) { worker.postMessage({ spare: data.surface }, [data.surface.buffer]); return; } // from before a reset
      const old = surface; surface = data.surface; S.water = data;
      if (tape.live) water.set(surface);
      if (S.used && (tape.due("water") || (data.dug && tape.live))) tape.put("water", surface);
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
    if (S.epi && S.mode === "quake") aim(S.epi[0] - R.west - R.w / 2, R.south + R.d / 2 - S.epi[1]); // stays where it was put in the sea
    pick = null; S.path = null;
    renderer.shadowMap.needsUpdate = true;
    around.update(camera, R); buildings.detail(camera);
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
    if (S.live) phys.postMessage({ spare: S.live }, [S.live.buffer]);
    S.live = m.buf; S.blocks = m.n;
    if (tape.live) blocks.set(m.buf, m.n);
    if (m.n && m.awake && tape.due("blocks")) tape.put("blocks", m.buf.slice(0, m.n * STRIDE), false);
     S.awake = m.awake; S.physMs = m.ms; S.pending = 0;
    for (const i of m.broken) buildings.gone[i] = 1;
    if (m.broken.length && tape.live) buildings.write();
    for (let k = 0; k < m.puffs.length; k += 4) {
      const s = m.puffs[k + 3];
      fx.puff(m.puffs[k], m.puffs[k + 1], m.puffs[k + 2], (Math.random() - 0.5) * 6, 1.5, (Math.random() - 0.5) * 6, 5 + s * 1.6, 3 + Math.random() * 4, 0.52 + Math.random() * 0.14);
    }
    for (let k = 0; k < m.hits.length; k += 4) { // blocks striking standing buildings
      const v = m.hits[k + 1], l = v > 0.9 ? 4 : v > 0.35 ? 3 : v > 0.12 ? 2 : v > 0.03 ? 1 : 0;
      buildings.hit(m.hits[k], l, m.hits[k + 2], m.hits[k + 3], 0, { kind: "hit", push: 3 });
    }
    renderer.shadowMap.needsUpdate = true;
    return;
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
  let list = cutBuilding(box, (x, z) => b.inside(i, x, z), whole ? budget : 60, cause, [b.sx[i], b.sz[i]], 1);
  if (whole && p.kind === "blast" && p.near < 1) { // inside the fireball little is left but small pieces
    const few = [];
    for (let k = 0; k < list.length; k += CUT) if (Math.random() < 0.55) { const f = list.slice(k, k + CUT), s = 0.35 + 0.3 * Math.random(); for (let n = 3; n < 9; n++) f[n] *= n < 6 ? s : 1.3; f[12] *= 0.55; f[16] = 0; few.push(...f); }
    list = Float32Array.from(few);
  }
  if (!whole) { // badly damaged: a few pieces of the side break away
    const keep = [];
    for (let n = 0; n < 4; n++) {
      const k = ((Math.random() * list.length) / CUT | 0) * CUT, f = list.slice(k, k + CUT);
      if (f.length < CUT) continue;
      const ox = f[0] - box[0], oz = f[2] - box[1], l = Math.hypot(ox, oz) || 1, out = Math.max(box[4], box[5]) * 0.5 + 2;
      f[0] = box[0] + (ox / l) * out; f[2] = box[1] + (oz / l) * out; f[3] *= 0.5; f[4] *= 0.5; f[5] *= 0.5; f[6] = (ox / l) * 4; f[7] = 0; f[8] = (oz / l) * 4; f[16] = 0;
      keep.push(...f);
    }
    list = Float32Array.from(keep);
  }
  S.pending = (S.pending ?? 0) + list.length / CUT;
  breaking.push({ i, whole, list, angle: box[6] });
  return true;
}

function aim(x, z) {
  S.target.set(x, z); S.aimed = true; // show the rings again, even while something is going on
  S.epi = null;
  const c = Math.floor((x + R.w / 2) / R.cell), r = Math.floor((z + R.d / 2) / R.cell), within = c >= 0 && r >= 0 && c < R.nx && r < R.ny, o = within ? buildings.owner[r * R.nx + c] : -1;
  const E = Math.round(R.west + x + R.w / 2), N = Math.round(R.south + R.d / 2 - z);
  const sea = within ? R.flags[r * R.nx + c] & 1 : back.height(E, N) < 0;
  // a tsunami needs open water, not a river
  const open = sea && [0, 1, 2, 3, 4, 5, 6, 7].every((k) => !(back.height(E + 250 * Math.cos(k * 0.785), N + 250 * Math.sin(k * 0.785)) >= 0));
  if (open) S.epi = [E, N];
  S.place = (o >= 0 && buildings.names[o]) || (open ? "Harbour / sea" : sea ? "River / shore" : `HK Grid ${E}, ${N}`);
  refresh();
}

function refresh() { // labels and the marks on the ground
  const t = tonnes(), m = S.mode;
  if (m === "wave" && !S.used && !S.own) nearLine();
  $("#o-level").textContent = `${val("level").toFixed(1)} m`;
  $("#o-rain").textContent = `${val("rain")} mm/h`; $("#o-rad").textContent = `${val("rad")} m`;
  $("#o-tnt").textContent = t < 1000 ? `${t < 10 ? t.toFixed(1) : Math.round(t)} t` : `${(t / 1000).toFixed(1)} kt`;
  $("#o-mag").textContent = val("mag").toFixed(1); $("#o-dep").textContent = `${val("dep")} km`; $("#o-wave").textContent = waveHeight() < 1000 ? `${waveHeight()} m` : "1 km";
  $("#o-exag").textContent = `×${val("exag")}`; $("#o-speed").textContent = `×${speed()}`;
  const word = (id, list) => { $(`#w-${id}`).textContent = list.find(([up]) => val(id) < up)[1]; };
  word("level", [[2.7, "High tide"], [4.6, "Typhoon surge"], [10, "Ground floors"], [25, "Lower floors"], [99, "Far inland"]]);
  word("rain", [[70, "Red rainstorm"], [120, "Black rainstorm"], [158, "Near the record"], [9999, "Above the record"]]);
  word("wave", [[0.48, "Dangerous"], [1, "Major"], [1.31, "Devastating"], [1.75, "Extreme"], [2.2, "Like a tower block"], [2.56, "Over most towers"], [2.685, "As high as IFC"], [2.742, "Over every tower"], [2.98, "Over the Peak"], [9, "Over every mountain"]]);
  const kt = 10 ** val("yield") / 1000, pools = ballVolume(val("ball") / 2) / 2500, w = 10 ** val("rock"), hit = meteorTonnes(w), size = (q) => (q < 1000 ? `${Math.round(q)} t` : q < 1e6 ? `${q < 1e4 ? (q / 1000).toFixed(1) : Math.round(q / 1000)} kt` : `${(q / 1e6).toFixed(1)} Mt`);
  $("#o-ball").textContent = `${val("ball")} m`; $("#w-ball").textContent = `${(pools < 1000 ? Math.round(pools) : Math.round(pools / 100) * 100).toLocaleString()} Olympic pools`;
  $("#o-yield").textContent = kt < 1000 ? `${kt < 10 ? kt.toFixed(1) : Math.round(kt)} kt` : "1 Mt"; word("yield", [[3.8, "Small"], [4.1, "Tactical"], [4.36, "Like Hiroshima"], [5, "Larger than Nagasaki"], [5.7, "Modern warhead"], [9, "City killer"]]);
  $("#o-rock").textContent = `${Math.round(w)} m`; $("#w-rock").textContent = `Like ${size(hit)} of TNT`;
  $("#o-ef").textContent = `EF${val("ef")}`; word("ef", [[2, "Peels roofs"], [3, "Strong"], [4, "Severe"], [5, "Devastating"], [9, "Beyond belief"]]);
  $("#o-beam").textContent = `${val("beam")} m`; word("beam", [[36, "One street"], [70, "One block"], [999, "Several blocks"]]);
  $$("[data-burst]").forEach((b) => b.setAttribute("aria-pressed", b.dataset.burst === S.burst)); $$("[data-burst-hint]").forEach((b) => (b.hidden = b.dataset.burstHint !== S.burst));
  $$("[data-path]").forEach((b) => (b.textContent = S.start ? "Now click where it ends." : ""));
  word("tnt", [[1.3, "Large bomb"], [2.5, "Arms depot"], [3.2, "Port explosion"], [9, "Nuclear size"]]);
  word("mag", [[5, "Light"], [6, "Moderate"], [7, "Strong"], [8, "Major"], [99, "Great"]]);
  $$("input[type=range]").forEach((e) => e.style.setProperty("--p", `${((e.value - e.min) / (e.max - e.min)) * 100}%`));
  document.body.dataset.now = m;
  $$("[data-mode]").forEach((b) => b.setAttribute("aria-pressed", b.dataset.mode === m));
  $$("[data-flood]").forEach((b) => b.setAttribute("aria-pressed", b.dataset.flood === S.flood));
  $$("[data-for]").forEach((b) => (b.hidden = b.dataset.for !== m));
  $$("[data-sub]").forEach((b) => (b.hidden = b.dataset.sub !== S.flood));
  $("#run").textContent = m === "flood" ? (S.flood === "sea" ? "Raise the sea" : "Start the rain") : m === "wave" ? "Send the wave" : ({ blast: "Detonate", quake: "Start shaking", bubble: "Drop the water", nuke: "Drop the bomb", meteor: "Call the meteor", twister: "Let it loose", laser: "Fire" })[m];
  const sea = m === "flood" && S.flood === "sea", bang = m === "blast" ? t : m === "nuke" ? 10 ** val("yield") : m === "meteor" ? meteorTonnes(10 ** val("rock")) : 0;
  U.uTarget.value.set(S.target.x, S.target.y, bang ? radiusFor(45, bang) : m === "quake" ? 25 : m === "bubble" ? val("ball") / 2 : val("rad"), sea || m === "wave" || (!S.aimed && (S.blasts.length || S.gods.length || S.quake)) || lined() ? 0 : 1);
  U.uRings.value.set(bang ? radiusFor(22, bang) : 0, bang ? radiusFor(10, bang) : 0, 0);
  const L = S.line ?? [[0, 0], [0, 0]], far = Math.hypot(L[1][0] - L[0][0], L[1][1] - L[0][1]) / 1000, up = m === "quake" && S.epi && uplift(val("mag"), val("dep")).height;
  $("#sets-off").textContent = up ? (up < 0.1 ? "In the sea, but too small or too deep to set off a tsunami." : `In the sea: this will also set off a tsunami, ${up.toFixed(1)} m high where it starts.`) : "";
  $("#line").textContent = S.end ? "Now click the other end of the line." : m === "wave" ? arrival() : "";
  drawMarks();
  $("#where").textContent = lined() ? (m === "twister" ? "Tornado track" : "Laser cut") : m === "wave" ? `Wave from a ${far.toFixed(1)} km line` : sea ? "Whole coastline" : `Target: ${S.place}`;
  worker?.postMessage({ speed: flow() * speed() * going() });
  drawPath();
  phys.postMessage({ speed: speed() * going() });
}

const gridXY = ([E, N]) => [E - 800000, 848000 - N];
function crossing() {
  return (S.crossing ??= new Crossing(world.ground, world.nx, world.ny, world.cell, [R.west - 800000, 848000 - R.south - R.d, R.west - 800000 + R.w, 848000 - R.south]));
}
function nearLine() { // until a line is drawn: one in open water close by
  if (!R || S.nearFor === R) return;
  const l = crossing().line();
  S.nearFor = R;
  if (!l) return;
  const [a, b, c, d] = l.line;
  S.line = [[800000 + a, 848000 - b], [800000 + c, 848000 - d]]; S.go = [l.go[0], -l.go[1]];
}
function arrival() {
  if (!S.line || !R || S.used) return "";
  const t = crossing().from(S.line.flatMap(gridXY));
  return t === Infinity ? "This line is not in the sea around Hong Kong." : t < 20 ? "The wave starts right here." : `Reaches this area after about ${Math.max(1, Math.round(t / 60))} min, sped up to ${Math.max(1, Math.round(t / 60 / speed()))} s.`;
}

// The line of the tsunami, with an arrow the way it goes, and an epicentre in the sea
const marks = new THREE.Group(), INK = new THREE.MeshBasicMaterial({ color: 0xff7a33, side: THREE.DoubleSide, transparent: true, opacity: 0.95, depthWrite: false });
function heading() { // from the middle of the line towards the active area
  const [[a, b], [c, d]] = S.line, l = Math.hypot(c - a, d - b) || 1, n = [-(d - b) / l, (c - a) / l], m = [(a + c) / 2, (b + d) / 2];
  if (S.go) return { m, n: S.go };
  const s = (R.west + R.w / 2 - m[0]) * n[0] + (R.south + R.d / 2 - m[1]) * n[1] < 0 ? -1 : 1;
  return { m, n: [n[0] * s, n[1] * s] };
}
function drawMarks() {
  if (!back) return;
  for (const o of marks.children) if (!o.isSprite) o.geometry.dispose();
  marks.clear();
  const p = [], at = ([E, N]) => [E - 832000, 0, 824000 - N], flat = (pts) => { for (let i = 2; i < pts.length; i++) p.push(...at(pts[0]), ...at(pts[i - 1]), ...at(pts[i])); };
  const wide = THREE.MathUtils.clamp(camera.position.length() * 0.004, 20, 160), band = ([a, b], [c, d]) => { const l = Math.hypot(c - a, d - b) || 1, x = (-(d - b) / l) * wide, y = ((c - a) / l) * wide; flat([[a + x, b + y], [c + x, d + y], [c - x, d - y], [a - x, b - y]]); };
  const dot = ([E, N], r) => flat(Array.from({ length: 24 }, (_, i) => [E + r * Math.cos(i * 0.2618), N + r * Math.sin(i * 0.2618)]));
  if (S.mode === "wave" && (S.line || S.end)) {
    if (S.end) {
      dot(S.end, wide * 3);
      if (S.hover) { band(S.end, S.hover); dot(S.hover, wide * 2); wall(S.end, S.hover, null); }
    } else {
      if (!S.sent) wall(...S.line, heading().n);
      const { m, n } = heading(), go = (f, s) => [m[0] + (n[0] * f - n[1] * s) * wide, m[1] + (n[1] * f + n[0] * s) * wide];
      band(...S.line); for (const e of S.line) dot(e, wide * 2);
      band(m, go(12, 0)); flat([go(18, 0), go(11, 4.5), go(11, -4.5)]);
    }
  } else if (S.mode === "quake" && S.epi) {
    dot(S.epi, wide * 2);
    for (let i = 0; i < 48; i++) { const q = (k) => [S.epi[0] + wide * 7 * Math.cos(k * 0.1309), S.epi[1] + wide * 7 * Math.sin(k * 0.1309)]; band(q(i), q(i + 1)); }
  }
  if (p.length) { const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(p, 3)); const o = new THREE.Mesh(g, INK); o.frustumCulled = false; o.renderOrder = 3; marks.add(o); }
  marks.position.y = (S.water?.level ?? MEAN_SEA) + (S.wave ? 45 : 3); // clear of the wave marks.wide = wide;
}
// The wave as it will rise from the line, at its real height
const WALL = new THREE.ShaderMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide,
  vertexShader: "attribute float up; varying float vU; varying vec3 vW; void main(){ vU=up; vec4 w=modelMatrix*vec4(position,1.); vW=w.xyz; gl_Position=projectionMatrix*viewMatrix*w; }",
  fragmentShader: `varying float vU; varying vec3 vW; void main(){ vec3 n=normalize(cross(dFdx(vW),dFdy(vW))); float l=.55+.45*abs(n.y), foam=smoothstep(.86,1.,vU);
    gl_FragColor=vec4(mix(mix(vec3(.02,.26,.33),vec3(.12,.66,.68),vU)*l,vec3(.93,1.,1.),foam*.8),mix(.55,.86,vU));
    #include <colorspace_fragment>
  }` });
function wall([a, b], [c, d], n) {
  const h = waveHeight(), l = Math.hypot(c - a, d - b) || 1, w = Math.max(40, h * 1.1), p = [], up = [];
  n ??= (([x, y]) => ((R.west + R.w / 2 - (a + c) / 2) * x + (R.south + R.d / 2 - (b + d) / 2) * y < 0 ? [-x, -y] : [x, y]))([-(d - b) / l, (c - a) / l]);
  const shape = [[-2.3, 0], [-1.5, 0.16], [-0.9, 0.42], [-0.42, 0.76], [-0.08, 0.96], [0.14, 1], [0.27, 0.95], [0.2, 0.86], [0.09, 0.66], [0.1, 0.36], [0.24, 0.12], [0.5, 0]], N = 24; // a breaker
  const at = (i, [s, y]) => { const f = i / N, e = 0.62 + 0.38 * Math.min(1, Math.sin(f * Math.PI) * 2.2); return [a + (c - a) * f + n[0] * s * w - 832000, y * h * e, 824000 - (b + (d - b) * f + n[1] * s * w)]; };
  for (let i = 0; i < N; i++) for (let k = 1; k < shape.length; k++) for (const [j, q] of [[i, k - 1], [i + 1, k - 1], [i + 1, k], [i, k - 1], [i + 1, k], [i, k]]) { p.push(...at(j, shape[q])); up.push(shape[q][1]); }
  const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(p, 3)); g.setAttribute("up", new THREE.Float32BufferAttribute(up, 1));
  const o = new THREE.Mesh(g, WALL); o.frustumCulled = false; o.renderOrder = 4;
  const s = label(h < 1000 ? `${h} m` : "1 km"); s.position.set((a + c) / 2 - 832000, h, 824000 - (b + d) / 2);
  marks.add(o, s);
}
let tag = null;
function label(text) { // the height, always readable
  if (tag?.text !== text) {
    tag?.sprite.material.map.dispose(); tag?.sprite.material.dispose();
    const c = document.createElement("canvas"), q = c.getContext("2d"); c.width = 256; c.height = 96;
    q.fillStyle = "rgba(17,20,24,.93)"; q.beginPath(); q.roundRect(8, 8, 240, 80, 40); q.fill();
    q.fillStyle = "#2fcfc0"; q.font = "600 50px Segoe UI, system-ui, sans-serif"; q.textAlign = "center"; q.textBaseline = "middle"; q.fillText(text, 128, 50);
    const map = new THREE.CanvasTexture(c); map.colorSpace = THREE.SRGBColorSpace;
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map, sizeAttenuation: false, depthTest: false, transparent: true, fog: false }));
    sprite.scale.set(0.13, 0.049, 1); sprite.center.set(0.5, -0.25); sprite.renderOrder = 8; tag = { text, sprite };
  }
  return tag.sprite;
}
function setEnd(E, N) { // two clicks in the sea make the line
  S.sent = false;
  if (S.end && Math.hypot(E - S.end[0], N - S.end[1]) > 400) { S.line = [S.end, [E, N]]; S.end = S.hover = null; S.go = null; S.own = true; } else S.end = [E, N];
  refresh();
}
function sendWave(source) {
  worker.postMessage({ wave: { ground: world.ground, nx: world.nx, ny: world.ny, cell: world.cell, x: R.west - 800000, y: 848000 - R.south - R.d, source } });
  S.wave = S.sent = true;
}

function run() {
  if (!busy() || (S.mode === "wave" && !S.line)) return;
  if (!S.used) { S.used = true; startTape(); } else { toLive(); play(true); }
  fold(true); S.aimed = false;
  if (S.mode === "flood") {
    if (S.flood === "sea") { worker.postMessage({ sea: val("level") }); $("#drain").hidden = false; }
    else worker.postMessage({ rain: [S.target.x + R.w / 2, S.target.y + R.d / 2, val("rad"), val("rain"), 3600] });
  } else if (S.mode === "wave") {
    const { m, n } = heading(), xy = gridXY;
    S.due = crossing().from(S.line.flatMap(xy)) + (S.wave ? S.waveTime ?? 0 : 0);
    S.end = null;
    sendWave({ height: waveHeight(), line: S.line.flatMap(xy), toward: xy([m[0] + n[0] * 1000, m[1] + n[1] * 1000]) });
  } else if (S.mode === "blast") detonate(S.target.x, S.target.y, tonnes());
  else if (POWERS.includes(S.mode)) unleash();
  else {
    const b = buildings;
    S.due = 0;
    b.sx.fill(0); b.sz.fill(0);
    S.quake = new Quake(b, S.target.x, S.target.y, val("mag"), val("dep"));
    around.startQuake(S.quake);
    const u = uplift(val("mag"), val("dep"));
    if (S.epi && u.height >= 0.1) sendWave({ ...u, x: S.epi[0] - 800000, y: 848000 - S.epi[1] });
  }
  refresh();
}
// An explosion, on the ground or `up` metres above it
function detonate(x, z, t, up = 0, cr = up ? 0 : craterRadius(t), column = true) {
  const y = heightAt(x, z), B = new Blast(x, z, t, up);
  around.startBlast(B); S.blasts.push(B);
  // farthest first, so finished buildings can be popped off the end
  B.queue = Array.from({ length: buildings.n }, (_, i) => [Math.hypot(buildings.cx[i] - x, buildings.cz[i] - z), i]).filter((q) => q[0] < 6500).sort((a, b) => b[0] - a[0]);
  cr = Math.min(cr, 300);
  if (cr > R.cell && !seaAt(x, z)) {
    dig({ x, z, r: cr, y });
    B.pit = cr > 40 ? cr : 0; // nothing is left of what stood in a big crater
  }
  S.burns.push([x, z, Math.min(1100, fireballRadius(t) * 1.6)]); burn(S.burns);
  B.fire = fx.explode(x, Math.max(y, MEAN_SEA) + up, z, t, heightAt, up, column);
  S.shake = Math.max(S.shake, Math.min(1, 0.25 + Math.log10(t + 1) * 0.2));
}
function dig(p, solid = true) { // a new crater or trench
  const { x, z, r, x1 = x, z1 = z } = p, m = r * 1.8, step = Math.max(10, m / 26);
  p.sea = []; p.gap = step * 0.9;
  for (let a = Math.min(x, x1) - m; a <= Math.max(x, x1) + m; a += step) for (let b = Math.min(z, z1) - m; b <= Math.max(z, z1) + m; b += step) if (seaAt(a, b)) p.sea.push(a, b);
  S.craters.push(p); pits(S.craters, p);
  worker.postMessage({ dig: [S.bed, (x + x1) / 2 + R.w / 2, (z + z1) / 2 + R.d / 2, r > 40 || x1 !== x ? r * 0.9 : 0] });
  if (solid && Math.abs(x) < R.w / 2 + r * 2 && Math.abs(z) < R.d / 2 + r * 2) phys.postMessage({ ground: S.bed });
}

// --- God mode ---------------------------------------------------------------------------
const POWERS = ["bubble", "nuke", "meteor", "twister", "laser"], god = new God(scene), path = new THREE.Group();
scene.add(path);
const lined = () => S.mode === "twister" || S.mode === "laser"; // powers that go along a line
const route = () => S.path ?? [[S.target.x - 700, S.target.y], [S.target.x + 700, S.target.y]];
const airHeight = (t) => Math.min(2200, 215 * Math.cbrt(t / 1000));
let made = 0;
function unleash() {
  const { x, y: z } = S.target, ground = Math.max(heightAt(x, z), MEAN_SEA), f = { id: ++made, x, z, y: 9000, r: 1, age: 0, s: 1, ground };
  if (S.mode === "nuke") { const t = 10 ** val("yield"), up = S.burst === "air" ? airHeight(t) : 0; Object.assign(f, { k: NUKE, t, up, from: up + ground + 1500 + Math.min(1500, t / 200), time: 4.2 }); }
  else if (S.mode === "meteor") {
    const w = 10 ** val("rock"), a = Math.atan2(camera.position.z - z, camera.position.x - x) - 2.45; // from behind, across the view
    Object.assign(f, { k: METEOR, r: w / 2, t: meteorTonnes(w), tx: x, tz: z, dx: Math.cos(a) * 6500, dz: Math.sin(a) * 6500, dy: 4300, time: 3.4, epi: S.epi });
  } else if (S.mode === "bubble") {
    const r = val("ball") / 2;
    Object.assign(f, { k: BUBBLE, r, s: 0, wob: 1, gap: 70 + r * 0.7, below: 0, open: Math.abs(x) < R.w / 2 && Math.abs(z) < R.d / 2 });
    f.y = ground + f.gap + r;
  } else {
    const [[x0, z0], [x1, z1]] = route(), ef = EF[val("ef")], r = S.mode === "twister" ? ef[0] : val("beam") / 2;
    f.w = S.mode === "twister" ? new Sweep(x0, z0, x1, z1, { speed: 55, radius: r, kPa: ef[2] }) : new Sweep(x0, z0, x1, z1, { speed: 130, radius: r, kPa: 130, cut: r });
    Object.assign(f, { k: S.mode === "twister" ? TWISTER : LASER, r, s: 0, x: x0, z: z0, x0, z0, dugX: x0, dugZ: z0, glow: 0, v: ef[1] });
    around.startSweep(f.w); S.gone = true;
  }
  S.gods.push(f);
}
function act(dt) { // everything the powers do in one frame
  const b = buildings, H = (x, z) => Math.max(heightAt(x, z), MEAN_SEA), rnd = Math.random;
  let dirty = false;
  S.beat = ((S.beat ?? 0) + 1) % 60;
  for (const f of S.gods) {
    f.age += dt;
    if (f.k === NUKE) {
      const u = f.age / f.time;
      f.y = f.ground + f.up + (f.from - f.ground - f.up) * (1 - u * u);
      if (u >= 1) { f.over = true; const R0 = fireballRadius(f.t); detonate(f.x, f.z, f.t, f.up, undefined, false); fx.mushroom(f.x, f.ground + f.up, f.z, R0, f.ground); }
    } else if (f.k === METEOR) {
      const was = Math.max(0, 1 - (f.age - dt) / f.time), u = Math.max(0, 1 - f.age / f.time), at = (v) => [f.tx + f.dx * v, f.ground + f.dy * v, f.tz + f.dz * v];
      [f.x, f.y, f.z] = at(u);
      for (let k = 0; k < 14; k++) { const [x, y, z] = at(u + (was - u) * rnd()), s = 14 + f.r; fx.puff(x + (rnd() - 0.5) * s, y + (rnd() - 0.5) * s, z + (rnd() - 0.5) * s, -f.dx * 0.008, 6 - f.dy * 0.004, -f.dz * 0.008, s * (0.9 + rnd() * 0.8), 2.5 + rnd() * 3.5, 0.2 + rnd() * 0.25, 1.3, 1.3); }
      if (u <= 0) {
        f.over = true; detonate(f.tx, f.tz, f.t, 0, craterRadius(f.t) * 1.3);
        if (f.epi) sendWave({ height: splashHeight(f.t), radius: 1300, x: f.epi[0] - 800000, y: 848000 - f.epi[1] });
      }
    } else if (f.k === BUBBLE) dirty = pour(f, dt) || dirty;
    else {
      const w = f.w, laser = f.k === LASER, going = f.age > (laser ? 0.7 : 1.6);
      if (going && !w.done) w.step(dt);
      f.x = w.x; f.z = w.z; f.y = H(w.x, w.z);
      f.s = w.done ? Math.max(0, f.s - dt / (laser ? 0.4 : 2.5)) : Math.min(1, f.s + dt / (laser ? 0.6 : 1.6));
      if (going && f.s > 0.05) {
        for (let i = 0; i < b.n; i++) {
          const d = Math.max(0, w.off(b.cx[i], b.cz[i], w.px, w.pz) - b.size[i] * 0.5);
          if (d > w.reach) continue;
          const dx = b.cx[i] - w.x, dz = b.cz[i] - w.z;
          if (d < w.cut) { if (!b.gone[i]) { b.hit(i, 4, dx, dz); b.gone[i] = 1; b.resid[i] = 0; breaking.push({ i, whole: true, list: new Float32Array(0), angle: 0 }); fx.collapse(b.cx[i], b.base[i], b.cz[i], b.size[i], b.h[i]); dirty = true; } continue; }
          const l = blastLevel(w.at(d), blastCapacity(b.type[i], b.hs[i], b.rnd[i]));
          if (l > b.level[i]) b.hit(i, l, laser ? dx : -dz, laser ? dz : dx, rnd() * 0.3, { kind: "hit", push: laser ? 3 : 7 }); // a tornado pushes things round it
        }
        around.sweep(w, R, S.beat % 10 === 0);
        S.shake = Math.max(S.shake, laser ? 0.22 : 0.16);
      }
      if (laser) {
        f.glow = w.done ? Math.max(0, f.glow - dt / 9) : going ? 1 : 0;
        if (going && (Math.hypot(w.x - f.dugX, w.z - f.dugZ) > Math.max(70, f.r * 2) || (w.done && !f.last))) {
          if (Math.hypot(w.x - f.dugX, w.z - f.dugZ) > 1) dig({ x: f.dugX, z: f.dugZ, x1: w.x, z1: w.z, r: f.r, y: f.y, of: f.id }, w.done || (f.cuts = (f.cuts ?? 0) + 1) % 4 === 0);
          f.dugX = w.x; f.dugZ = w.z; f.last = w.done;
        }
        if (!w.done && going) for (let k = 0; k < 3; k++) {
          const a = rnd() * 6.283, sea = seaAt(w.x, w.z), v = 10 + rnd() * 30;
          fx.puff(w.x + Math.cos(a) * f.r * 0.6, f.y + 4, w.z + Math.sin(a) * f.r * 0.6, Math.cos(a) * 9, 18 + rnd() * 26, Math.sin(a) * 9, f.r * (0.6 + rnd() * 0.5), 3 + rnd() * 4, sea ? 0.92 : 0.25 + rnd() * 0.2, sea ? 0 : 0.9);
          fx.shards.add(w.x, f.y + 3, w.z, Math.cos(a) * v, 20 + rnd() * 45, Math.sin(a) * v, 0.6 + rnd() * 2.2, f.y, 0.3);
        }
        if (w.done && f.glow <= 0 && f.s <= 0) f.over = true;
      } else {
        if (f.s > 0.3) for (let k = 0; k < 5; k++) { // dust and spray round its foot
          const a = rnd() * 6.283, q = f.r * (0.35 + rnd() * 0.9), v = f.v * 0.8, x = w.x + Math.cos(a) * q, z = w.z + Math.sin(a) * q, sea = seaAt(x, z);
          fx.puff(x, H(x, z) + f.r * 0.08, z, -Math.sin(a) * v, 5 + rnd() * 22, Math.cos(a) * v, f.r * (0.2 + 0.2 * rnd()), 2 + rnd() * 2.5, sea ? 0.85 : 0.38 + rnd() * 0.15, 0, 1);
          if (!sea && k < 3) fx.shards.add(x, f.y + 5, z, -Math.sin(a) * v, 25 + rnd() * 45, Math.cos(a) * v, 1 + rnd() * 3, f.y, 0.35);
        }
        if (S.beat % 4 === 0) phys.postMessage({ wind: f.s > 0.3 ? { x: w.x, y: f.y, z: w.z, r: f.r, v: f.v * f.s } : null });
        if (w.done && f.s <= 0) { f.over = true; phys.postMessage({ wind: null }); }
      }
    }
  }
  if (S.gods.some((f) => f.over)) { S.gods = S.gods.filter((f) => !f.over); refresh(); }
  return dirty;
}
function pour(f, dt) { // the ball of water: it swells, hangs there, drops, and runs out over the ground
  const b = buildings, r = f.r, hang = 2.6, t = f.age - hang, was = f.below;
  f.s = Math.min(1, 1 - Math.pow(1 - Math.min(1, f.age / 1.5), 3)); f.wob = 1 + Math.max(0, t) * 0.8;
  if (t <= 0) { f.y = f.ground + f.gap + r + Math.sin(f.age * 1.7) * r * 0.02; return false; }
  f.speed = Math.min(75, (f.speed ?? 0) + 15 * dt); f.gap -= f.speed * dt; f.below = Math.max(0, -f.gap);
  f.y = f.ground + f.gap + r;
  if (f.gap < 520) for (let i = 0; i < b.n; i++) { // roofs first
    const d = Math.max(0, Math.hypot(b.cx[i] - f.x, b.cz[i] - f.z) - b.size[i] * 0.4);
    if (b.level[i] < 4 && d < r && f.y - Math.sqrt(r * r - d * d) < b.base[i] + b.h[i] * 0.85) b.hit(i, 4, b.cx[i] - f.x, b.cz[i] - f.z, 0, { kind: "blast", x: f.x, z: f.z, near: 2, push: 16 });
  }
  if (!f.below) return false;
  if (!was) { S.shake = Math.max(S.shake, 0.9); S.pour = S.clock; refresh(); }
  const part = sunk(r, f.below) - sunk(r, was), edge = Math.sqrt(Math.max(0, Math.min(f.below, r) * (2 * r - Math.min(f.below, r))));
  if (part > 0) worker.postMessage({ pour: [f.x + R.w / 2, f.z + R.d / 2, Math.max(25, edge), ballVolume(r) * part] });
  for (let k = 0; k < 16; k++) { // spray
    const a = Math.random() * 6.283, v = 12 + Math.random() * 40;
    fx.puff(f.x + Math.cos(a) * edge, f.ground + 6 + Math.random() * r * 0.2, f.z + Math.sin(a) * edge, Math.cos(a) * v, 8 + Math.random() * 30, Math.sin(a) * v, r * (0.12 + 0.16 * Math.random()), 2 + Math.random() * 2.5, 0.9 + Math.random() * 0.12, 0, 1.4);
  }
  if (f.below >= 2 * r) f.over = true;
  return true;
}
function crush(b) { // deep water brings down what stands in it
  let any = false;
  for (let i = 0; i < b.n; i++) { const l = drowned(b.wet[i], b.h[i]); if (l > b.level[i]) { b.hit(i, l); any = true; } }
  return any;
}
// Flowing water is shown sped up; what comes out of a bubble starts slowly, to be seen
const flow = () => (S.pour !== null ? THREE.MathUtils.clamp(2.5 + (S.clock - S.pour - 5) * 1.6, 2.5, 20) : S.flood === "sea" || S.mode === "wave" || S.wave ? 20 : 60);
const things = () => S.gods.map(({ id, k, x, y, z, r, age, s, wob = 0, glow = 0, x0 = 0, z0 = 0 }) => ({ id, k, x, y, z, r, age, s, wob, glow, x0, z0 }));
function touch(x, z) { // a click on the map
  S.gone = false;
  if (lined()) {
    if (S.start && Math.hypot(x - S.start[0], z - S.start[1]) > 60) { S.path = [S.start, [x, z]]; S.start = S.hover = null; } else S.start = [x, z];
  }
  aim(x, z);
}
function drawPath() {
  for (const o of path.children) o.geometry.dispose();
  path.clear();
  if (!R || !lined() || S.gone) return; // gone: this one has been used
  const ends = S.start ? (S.hover ? [S.start, S.hover] : [S.start, S.start]) : route(), [[x0, z0], [x1, z1]] = ends, l = Math.hypot(x1 - x0, z1 - z0), p = [], r = S.mode === "twister" ? EF[val("ef")][0] : val("beam") / 2;
  const ux = l ? (x1 - x0) / l : 1, uz = l ? (z1 - z0) / l : 0, n = Math.max(1, Math.ceil(l / 25)), at = (a, s) => { const x = x0 + ux * a - uz * s, z = z0 + uz * a + ux * s; return [x, Math.max(heightAt(x, z), MEAN_SEA) + 3, z]; };
  const strip = (s0, s1) => { for (let i = 0; i < n; i++) { const a = (l * i) / n, b = (l * (i + 1)) / n; p.push(...at(a, s0), ...at(b, s0), ...at(b, s1), ...at(a, s0), ...at(b, s1), ...at(a, s1)); } };
  const w = THREE.MathUtils.clamp(Math.hypot(camera.position.x - (x0 + x1) / 2, camera.position.y, camera.position.z - (z0 + z1) / 2) * 0.0035, 2, 60);
  if (l) { strip(-r - w, -r); strip(r, r + w); for (let a = l; a > r * 0.5; a -= Math.max(r * 2.5, w * 16)) p.push(...at(a, 0), ...at(a - w * 6, w * 4), ...at(a - w * 6, -w * 4)); }
  for (const e of [0, l]) for (let i = 0; i < 24; i++) p.push(...at(e, 0), ...at(e + Math.cos(i * 0.2618) * w * 3, Math.sin(i * 0.2618) * w * 3), ...at(e + Math.cos((i + 1) * 0.2618) * w * 3, Math.sin((i + 1) * 0.2618) * w * 3));
  const show = (m) => { const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(p.splice(0), 3)); const o = new THREE.Mesh(g, m); o.frustumCulled = false; o.renderOrder = 7; path.add(o); };
  show(OVER);
  if (l) { strip(-r, r); show(FAINT); } // the way it goes
}
const FAINT = new THREE.MeshBasicMaterial({ color: 0xff5470, side: THREE.DoubleSide, transparent: true, opacity: 0.2, depthWrite: false, depthTest: false });
const OVER = new THREE.MeshBasicMaterial({ color: 0xff5470, side: THREE.DoubleSide, transparent: true, opacity: 0.8, depthWrite: false, depthTest: false });
function godMode(on) {
  if (on === S.god) return;
  S.god = on; document.body.classList.toggle("god", on); $("#god").setAttribute("aria-pressed", on);
  $("#usual").hidden = on; $("#powers").hidden = !on;
  [S.mode, S.other] = [S.other, S.mode]; S.end = S.start = S.hover = null; pick = null; offerArea(); refresh();
}

function seaAt(x, z) {
  const c = Math.floor((x + R.w / 2) / R.cell), r = Math.floor((z + R.d / 2) / R.cell);
  if (c >= 0 && r >= 0 && c < R.nx && r < R.ny) return !!(R.flags[r * R.nx + c] & 1);
  const E = R.west + R.w / 2 + x, N = R.south + R.d / 2 - z;
  return around.isSea(E, N) ?? !(back.height(E, N) >= 0);
}
function pits(list, fresh) { // the ground with these craters in it; fresh: only this one is new
  if (fresh) terrain.crater(fresh); else { terrain.reset(); for (const p of list) terrain.crater(p); }
  around.dig(list, fresh); S.bed = terrain.solid(); water.dig(S.bed);
  const cuts = new Map(); // the pieces of a trench, as one line
  for (const p of list) if (p.x1 !== undefined) { const c = cuts.get(p.of); if (c) { c.x1 = p.x1; c.z1 = p.z1; c.y = Math.min(c.y, p.y); } else cuts.set(p.of, { ...p }); }
  const last = [...cuts.values()].slice(-8);
  U.uCuts.value.forEach((v, i) => { const c = last[i]; if (c) v.set(c.x, c.z, c.x1, c.z1); U.uCutR.value[i].set(c ? c.r : 0, c ? Math.max(2, c.y) : 0); });
  list = list.filter((p) => p.x1 === undefined);
  U.uPits.value.forEach((v, k) => { const p = list[list.length - 1 - k]; if (p) v.set(p.x, p.z, p.r, p.y); else v.set(0, 0, 0, 0); });
}
function burn(list) { U.uScorch.value.forEach((v, k) => v.set(...(list[list.length - 1 - k] ?? [0, 0, 0]))); }
function fires(list, gods) { // fireballs and shock fronts, in the air and on the ground, and what the powers brought
  fx.draw(list, god.draw(gods, camera));
  const on = list.filter((f) => f.s > 0.001 && f.r > f.up).map((f) => ({ ...f, r: Math.sqrt(f.r * f.r - f.up * f.up) }));
  U.uShock.value.forEach((v, k) => { const f = on[on.length - 1 - k]; if (f) v.set(f.x, f.z, f.r, f.s); else v.set(0, 0, 0, 0); });
}

function clear() {
  S.used = S.wave = false; S.waveTime = 0; S.due = 0; S.craters = []; S.over = false; tape.reset(); showPlayer(); back.hideWave(); around.reset();
  S.gods = []; S.gone = false; S.pour = null; S.sent = false; S.start = S.hover = null; god.draw([], camera); S.blasts = []; S.burns = []; burn([]); S.quake = null; S.shake = 0; U.uQuake.value.w = 0;
  fx.reset(); fires([], []); blocks.set([], 0); S.blocks = S.awake = S.pending = 0; breaking = []; wetInfo = ""; $("#drain").hidden = true;
}
function reset() {
  if (!busy()) return;
  clear(); phys.postMessage({ wind: null }); pits([]); buildings.reset(); worker.postMessage({ reset: ++S.run }); S.water = { t: 0, level: MEAN_SEA }; phys.postMessage({ reset: ++S.physRun });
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
  for (const B of S.blasts) { // each has its own shock front
    const r = (B.step(dt), B.ground), q = B.queue;
    while (q.length && q[q.length - 1][0] <= r) {
      const [d, i] = q.pop();
      const p = B.at(d), cap = blastCapacity(b.type[i], b.hs[i], b.rnd[i]);
      const l = blastLevel(p, cap), near = Math.hypot(d, B.up) / (fireballRadius(B.tonnes) * 1.2), dx = b.cx[i] - B.x, dz = b.cz[i] - B.z;
      // the front of a building bursts at once; the rest gives way a moment later
      if (l > b.level[i] && b.type[i] < 3 && d < 3500) fx.facade(b.box.subarray(i * 7, i * 7 + 7), dx, dz, l, near < 1, b.parent[i] < 0 ? b.base[i] : b.ground[i]);
      if (B.pit) {
        const [bx, bz, , , bw, bd, a] = b.box.subarray(i * 7, i * 7 + 7), c = Math.cos(a), s = Math.sin(a), ex = B.x - bx, ez = B.z - bz;
        if (d < B.pit || Math.hypot(Math.max(0, Math.abs(ex * c - ez * s) - bw / 2), Math.max(0, Math.abs(ex * s + ez * c) - bd / 2)) < B.pit * 0.8) { b.gone[i] = 1; b.resid[i] = 0; breaking.push({ i, whole: true, list: new Float32Array(0), angle: 0 }); dirty = true; }
      }
      b.hit(i, l, dx, dz, near < 1 ? 0 : 0.08 + Math.random() * 0.4, { kind: "blast", x: B.x, z: B.z, near, push: Math.min(32, 5 + (p / cap) * 4) });
    }
    B.fire.r = B.r; B.fire.s = Math.min(1, overpressure(B.r, B.tonnes) / 40);
    if (r > B.end && !q.length) { B.fire.s = 0; B.fire.over = B.over = true; }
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
  if (S.gods.length) dirty = act(dt) || dirty;
  around.simulate(dt, S.blasts, S.water.level, val("exag"), R);
  if (b.update(dt, onCollapse) || dirty) { b.write(); S.drawn = true; renderer.shadowMap.needsUpdate = true; }
  if (breaking.length) { phys.postMessage({ break: breaking }); breaking = []; }
  if (S.blasts.some((B) => B.over)) { S.blasts = S.blasts.filter((B) => !B.over); refresh(); }
  fx.update(dt); fires(fx.fires, S.gods);
}

// --- playback ---------------------------------------------------------------------------
// While something happens it is recorded. Going back shows the recording, and the simulation waits at its end.
function show(c, s) { // a moment of the past: what changed, and the small state
  if (c.water) water.set(c.water);
  if (c.b) buildings.show(c.b);
  if (c.blocks !== undefined) blocks.set(c.blocks ?? [], (c.blocks?.length ?? 0) / STRIDE);
  if (c.dust !== undefined) fx.showSmoke(c.dust);
  if (c.far !== undefined) { if (c.far) back.levels.array.set(c.far); else back.levels.array.fill(0); back.levels.needsUpdate = true; }
  if (c.map) back.showWave(c.map);
  small(s);
}
const smallNow = () => ({
  sea: S.water?.level ?? MEAN_SEA, wave: S.wave && S.map ? "on" : "off", clock: around.uni.uClock.value, bank: around.uni.uBank.value.slice(), shards: fx.shards.uni.uNow.value,
  gods: things(), fires: fx.fires.map((f) => ({ ...f })), burns: String(S.burns.length), quake: Float32Array.from(U.uQuake.value.toArray()), craters: String(S.craters?.length ?? 0), shake: S.shake, counts: S.counts, extra: S.extra, time: S.clock,
});
function small(s) {
  back.sea.position.y = around.uni.uSea.value = s.sea;
  if (s.wave === "off") back.hideWave(); else if (back.waves) { back.waves.visible = true; U.uWaveOn.value = 1; }
  around.uni.uClock.value = s.clock; around.uni.uBank.value.set(s.bank); fx.shards.uni.uNow.value = s.shards; fx.shards.mesh.visible = s.shards < fx.shards.until;
  U.uQuake.value.fromArray(s.quake); burn(S.burns.slice(0, +s.burns)); fires(s.fires, s.gods);
  if (terrain.dug !== +s.craters) { pits((S.craters ?? []).slice(0, +s.craters)); terrain.dug = +s.craters; }
  if (s.counts) results(s.counts, s.extra);
  S.clock = s.time; S.jolt = s.shake;
  renderer.shadowMap.needsUpdate = true;
}
const tape = new Tape(show);
const going = () => (tape.live && tape.playing ? 1 : 0); // does the simulation run?
function startTape() {
  tape.reset({ ground: R.ground, sea: world.ground }); S.over = false; terrain.dug = 0;
  report();
  if (surface) tape.put("water", surface);
  tape.put("b", buildings.tex.image.data.slice(0, buildings.n * 16), false);
  record(); showPlayer();
}
function record() {
  if (S.drawn && tape.due("b")) { S.drawn = false; tape.put("b", buildings.tex.image.data.slice(0, buildings.n * 16), false); }
  if (fx.live > 0 && tape.due("dust")) tape.put("dust", fx.smoke(), false);
  if (back.fresh && tape.due("far")) { back.fresh = false; tape.put("far", back.level); }
  terrain.dug = S.craters?.length ?? 0;
  tape.state(smallNow());
}
const happening = () => S.gods.length || fx.clouds.length || S.blasts.length || S.quake || S.wave || S.awake || S.pending || breaking.length || buildings.moving || fx.live > 0 || fx.fires.length || (S.water.t > 0 && !S.water.over) || (S.mode !== "blast" && S.mode !== "quake" && tape.end < 1);
function toLive() { // to the end, where the simulation goes on
  if (tape.live) return;
  tape.live = true; tape.head = tape.end;
  back.levels.array.set(S.far); S.far = null;
  if (surface) water.set(surface);
  buildings.write(); blocks.set(S.live ?? [], S.blocks); if (S.map && S.wave) back.showWave(S.map);
  small(S.edge); fx.showLive(); S.shake = S.edge.shake;
}
function seek(t) {
  if (!S.used) return;
  if (t >= tape.end - 0.05) toLive();
  else { if (tape.live) { S.edge = smallNow(); S.far = back.level.slice(); } tape.seek(t); }
  refresh(); showPlayer();
}
function play(on) {
  if (on && S.over && tape.live) { tape.playing = true; seek(0); return; } // at the end: from the start again, like a song
  tape.playing = on; refresh(); showPlayer();
}
function roll(dt) { // one frame of playing
  if (!S.used || !tape.playing) return;
  if (tape.live) {
    S.over = !happening();
    if (S.over) return;
    tape.end = tape.head = tape.end + dt;
    record();
  } else if (tape.head + dt >= tape.end - 0.05) { toLive(); refresh(); }
  else { tape.head += dt; tape.want = tape.head; tape.ask(); }
}
const clockText = (t) => `${(t / 60) | 0}:${String(Math.floor(t % 60)).padStart(2, "0")}`;
function showPlayer() {
  $("#player").hidden = !S.used;
  if (!S.used) return;
  const on = tape.playing && !(S.over && tape.live);
  $("#play").classList.toggle("on", on); $("#play").setAttribute("aria-label", on ? "Pause" : "Play");
  if (!S.dragging) $("#seek").value = tape.end ? (tape.head / tape.end) * 1000 : 0;
  $("#seek").style.setProperty("--p", `${$("#seek").value / 10}%`); $("#seek").setAttribute("aria-valuetext", clockText(tape.head));
  $("#now").textContent = clockText(tape.head); $("#total").textContent = clockText(tape.end);
  $("#live").setAttribute("aria-pressed", tape.live);
}
$("#play").addEventListener("click", () => play(!(tape.playing && !(S.over && tape.live))));
$("#first").addEventListener("click", () => seek(0));
$("#back5").addEventListener("click", () => seek(tape.head - 5));
$("#fwd5").addEventListener("click", () => seek(tape.head + 5));
$("#live").addEventListener("click", () => { seek(tape.end); if (!S.over) play(true); });
$("#seek").addEventListener("input", (e) => { S.dragging = true; seek((e.target.value / 1000) * tape.end); });
$("#seek").addEventListener("change", () => { S.dragging = false; });
addEventListener("keydown", (e) => {
  if (!S.used || e.ctrlKey || e.metaKey || e.altKey || e.target.closest?.("button,input,a")) return;
  if (e.code === "Space") $("#play").click(); else if (e.code === "ArrowLeft") $("#back5").click(); else if (e.code === "ArrowRight") $("#fwd5").click(); else return;
  e.preventDefault();
});

function results(c, extra) { counts.forEach((e, i) => (e.textContent = c[i].toLocaleString())); $("#extra").innerHTML = extra ?? ""; }
const LEVELS = [["Undamaged", "#a8aaad"], ["Light", "#c7b36b"], ["Moderate", "#cc7329"], ["Severe", "#8c2b1a"], ["Collapsed", "#3d3633"]];
$("#damage").innerHTML = LEVELS.map(([n, c]) => `<li><i style="background:${c}"></i><span>${n}</span><b>0</b></li>`).join("");
const counts = $$("#damage b");
function report() {
  const c = [0, 0, 0, 0, 0];
  for (const l of buildings.level) c[l]++;
  S.counts = c;
  const out = [];
  if (surface && (S.water.t > 0 || wetInfo)) {
    let area = 0, deep = 0;
    for (let i = 0; i < surface.length; i++) if (!(R.flags[i] & 3)) { const d = surface[i] - (S.bed ?? R.ground)[i]; if (d > 0.1) { area++; if (d > deep) deep = d; } }
    const wet = buildings.soak(surface, S.bed ?? R.ground);
    if ((S.pour !== null || S.wave) && tape.live) crush(buildings);
    buildings.write(); S.drawn = true;
    wetInfo = `${S.wave ? "Normal sea" : "Sea level"}: ${S.water.level.toFixed(1)} m${S.water.raining ? ", raining" : ""}\nLand flooded: ${((area * R.cell * R.cell) / 1e6).toFixed(2)} km²\nBuildings reached: ${wet.toLocaleString()}\nDeepest: ${deep.toFixed(1)} m\nFlood time: ${(S.water.t / 60).toFixed(1)} min`;
    out.push(wetInfo);
  }
  if (S.wave && S.water.waiting && S.due > S.waveTime) out.unshift(`Wave arrives in: ${Math.ceil((S.due - S.waveTime) / 60 / speed())} s`);
  if (S.wave) out.push(`Highest sea here: ${(S.water.peak ?? S.water.level).toFixed(1)} m`);
  if (S.quake) out.push(`Shaking: ${Math.min(S.quake.t, S.quake.seconds).toFixed(0)} of ${S.quake.seconds.toFixed(0)} s\nPeak shaking: ${S.quake.pga.toFixed(2)} g`);
  if (S.blasts.length === 1) out.push(`Shock front: ${Math.round(S.blasts[0].r)} m`);
  else if (S.blasts.length) out.push(`Shock fronts: ${S.blasts.length}`);
  if (S.blocks) out.push(`Falling blocks: ${S.awake.toLocaleString()} of ${S.blocks.toLocaleString()}`);
  const [some, all] = S.used ? around.damaged() : [0, 0];
  if (some) out.push(`Damaged farther out: ${some.toLocaleString()}`, `Collapsed farther out: ${all.toLocaleString()}`);
  S.extra = out.join("\n").split("\n").filter(Boolean).map((l) => { const [a, b] = l.split(": "); return `<div>${a}<b>${b}</b></div>`; }).join("");
  results(S.counts, S.extra); offerArea();
}

function size() {
  const w = innerWidth, h = innerHeight;
  if (!w || !h) return;
  renderer.setPixelRatio(Math.min(devicePixelRatio, S.ratio));
  renderer.setSize(w, h, false);
  camera.aspect = w / h; lift(true);
  fx.uni.uScale.value = renderer.domElement.height / (2 * Math.tan((camera.fov * Math.PI) / 360));
}
addEventListener("resize", size); size();
// On a phone the sheet covers the lower part of the picture: the middle of the view moves up with it
const phone = matchMedia("(max-width:760px),(max-height:520px)"), upright = matchMedia("(orientation:portrait)");
new ResizeObserver(() => {
  const foot = $("footer").offsetHeight, sheet = $("#panel").offsetHeight + foot;
  document.body.style.setProperty("--foot", `${foot}px`); document.body.style.setProperty("--sheet", `${sheet}px`);
  S.cover = phone.matches && upright.matches ? sheet / 2 : 0;
}).observe($("#panel"));
function fold(on) { document.body.classList.toggle("folded", on && phone.matches); $("#grab").setAttribute("aria-expanded", !on); }
{
  let y = null;
  $("#grab").addEventListener("pointerdown", (e) => { y = e.clientY; $("#grab").setPointerCapture(e.pointerId); });
  $("#grab").addEventListener("pointerup", (e) => { const d = e.clientY - y; fold(Math.abs(d) < 8 ? !document.body.classList.contains("folded") : d > 0); });
  $("#grab").addEventListener("click", (e) => { if (!e.detail) fold(!document.body.classList.contains("folded")); }); // keyboard
  $("#stats").addEventListener("click", () => document.body.classList.toggle("more"));
  phone.addEventListener("change", () => fold(false));
}

function lift(always) {
  const to = S.cover ?? 0, v = S.lifted ?? to;
  if (!always && v === to) return;
  S.lifted = Math.abs(to - v) < 1 ? to : v + (to - v) * 0.18;
  if (S.lifted) camera.setViewOffset(innerWidth, innerHeight, 0, S.lifted, innerWidth, innerHeight); else camera.clearViewOffset();
  camera.updateProjectionMatrix();
}

let last = performance.now(), frames = 0, since = last, tReport = 0, tAround = 0;
const jolt = new THREE.Vector3();
function frame(now) {
  requestAnimationFrame(frame);
  const real = Math.min(0.05, (now - last) / 1000);
  last = now;
  if (!busy()) return;
  if (going()) simulate(real * speed());
  roll(real);
  if (!S.used || going() || (tape.playing && !tape.live)) S.clock += tape.live ? real : 0;
  if (S.moved) { S.moved = false; if (S.mode === "wave") drawMarks(); else drawPath(); }
  controls.update(); lift();
  const ex = R.west + R.w / 2, ey = R.south + R.d / 2; // keep the view over Hong Kong
  controls.target.x = THREE.MathUtils.clamp(controls.target.x, 801000 - ex, 863000 - ex);
  controls.target.z = THREE.MathUtils.clamp(controls.target.z, ey - 847000, ey - 801000);
  const floor = heightAt(camera.position.x, camera.position.z) + 6;
  if (camera.position.y < floor) camera.position.y = floor;
  const near = THREE.MathUtils.clamp((camera.position.y - floor) * 0.12, 3, 400);
  if (Math.abs(near / camera.near - 1) > 0.1) { camera.near = near; camera.updateProjectionMatrix(); }
  water.uni.uTime.value = back.seaUni.uTime.value = S.clock;
  if (tape.live) back.sea.position.y = S.water?.level ?? MEAN_SEA;
  const k = (tape.live ? (tape.playing ? S.shake : 0) : tape.playing ? S.jolt ?? 0 : 0) * Math.min(8, camera.position.distanceTo(controls.target) * 0.006);
  jolt.set(Math.sin(now * 0.041) * k, Math.sin(now * 0.053 + 1) * k, Math.sin(now * 0.047 + 2) * k);
  if (going()) S.shake *= Math.exp(-1.4 * real);
  camera.position.add(jolt); renderer.render(scene, camera); camera.position.sub(jolt);
  frames++;
  if (now - tReport > 400) { tReport = now; if (tape.live) report(); if (marks.children.length) drawMarks(); if (path.children.length) drawPath(); if (S.pour !== null) worker.postMessage({ speed: flow() * speed() * going() }); }
  if (S.used && now - (S.tick ?? 0) > 100) { S.tick = now; showPlayer(); }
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
let fingers = 0; // two fingers move the view: never a click
renderer.domElement.addEventListener("pointerdown", (e) => { if (e.isPrimary) { down.set(e.clientX, e.clientY); fingers = 1; } else fingers++; });
renderer.domElement.addEventListener("pointerup", (e) => {
  if (e.button || !busy() || fingers > 1 || Math.hypot(e.clientX - down.x, e.clientY - down.y) > (e.pointerType === "touch" ? 12 : 5)) return;
  ray.setFromCamera(new THREE.Vector2((e.clientX / innerWidth) * 2 - 1, 1 - (e.clientY / innerHeight) * 2), camera);
  const { origin: o, direction: d } = ray.ray;
  for (let t = 0; t < 90000; ) {
    const x = o.x + d.x * t, y = o.y + d.y * t, z = o.z + d.z * t;
    const c = Math.floor((x + R.w / 2) / R.cell), r = Math.floor((z + R.d / 2) / R.cell);
    if (c < 0 || r < 0 || c >= R.nx || r >= R.ny) {
      const E = R.west + R.w / 2 + x, N = R.south + R.d / 2 - z;
      if (y <= Math.max(farHeight(E, N) ?? 0, MEAN_SEA)) { if (back.height(E, N) < 0 && S.mode === "wave") setEnd(E, N); else if (back.height(E, N) !== null && S.mode !== "wave" && (S.used || (S.mode === "quake" && back.height(E, N) < 0))) { // anywhere on the map; only rain needs the detailed area
        pick = (S.mode === "flood" && S.flood === "rain") || S.mode === "bubble" ? [E, N] : null; if (S.mode !== "flood" && S.mode !== "bubble") touch(x, z); offerArea();
      } else if (back.height(E, N) !== null && !S.used) load(E, N, true); return; }
      t += Math.max(4, (y - 960) * 0.8);
      continue;
    }
    const i = r * R.nx + c, own = buildings.owner[i];
    if (y <= Math.max(R.flags[i] & 1 ? -8 : terrain.y[i], MEAN_SEA) || (own >= 0 && buildings.level[own] < 4 && y <= buildings.top[i])) { pick = null; if (S.mode !== "wave") touch(x, z); else if (R.flags[i] & 1) setEnd(R.west + R.w / 2 + x, R.south + R.d / 2 - z); offerArea(); return; }
    t += 2.5;
  }
});

// Between the two clicks of a line the other end follows the mouse
renderer.domElement.addEventListener("pointermove", (e) => {
  if (e.buttons || e.pointerType === "touch" || !busy() || !(S.mode === "wave" ? S.end : lined() && S.start)) return;
  ray.setFromCamera(new THREE.Vector2((e.clientX / innerWidth) * 2 - 1, 1 - (e.clientY / innerHeight) * 2), camera);
  const { origin: o, direction: d } = ray.ray, wave = S.mode === "wave";
  if (d.y > -0.01) return;
  let t = (o.y - MEAN_SEA) / -d.y;
  if (!wave) for (let k = 0; k < 6; k++) t = (o.y - Math.max(MEAN_SEA, heightAt(o.x + d.x * t, o.z + d.z * t))) / -d.y; // down to the ground
  const x = o.x + d.x * t, z = o.z + d.z * t;
  S.hover = wave ? [R.west + R.w / 2 + x, R.south + R.d / 2 - z] : [x, z];
  S.moved = true; // drawn with the next frame
});

const farHeight = (E, N) => around.height(E, N) ?? back.height(E, N);
function heightAt(x, z) { return terrain.height(x, z) ?? farHeight(R.west + R.w / 2 + x, R.south + R.d / 2 - z) ?? 0; }

// Outside the active area: offer to move it (a click there moves it at once if nothing has happened yet)
function offerArea() {
  S.offer = pick;
  $("#offer").hidden = !S.offer;
}
$("#offer button").addEventListener("click", () => { if (S.offer) { load(...S.offer, true); } });

$$("[data-mode]").forEach((b) => b.addEventListener("click", () => { S.gone = false; S.mode = b.dataset.mode; S.end = S.start = S.hover = null; pick = null; offerArea(); refresh(); }));
$("#god").addEventListener("click", () => godMode(!S.god));
$$("[data-burst]").forEach((b) => b.addEventListener("click", () => { S.burst = b.dataset.burst; refresh(); }));
$("#wave").addEventListener("input", () => { S.sent = false; });
$$("[data-flood]").forEach((b) => b.addEventListener("click", () => { S.flood = b.dataset.flood; refresh(); }));
$$("[data-level]").forEach((b) => b.addEventListener("click", () => { $("#level").value = b.dataset.level; refresh(); }));
$$("input[type=range]").forEach((e) => e.addEventListener("input", refresh));
$("#run").addEventListener("click", run);
$("#reset").addEventListener("click", reset);
$("#drain").addEventListener("click", () => { toLive(); play(true); worker.postMessage({ sea: MEAN_SEA }); $("#drain").hidden = true; });
$("#tunnels").addEventListener("change", (e) => { back.tunnels[1].visible = e.target.checked; });

if (["localhost", "127.0.0.1"].includes(location.hostname)) window.sim = { S, tape, seek, play, scene, get around() { return around; }, camera, controls, renderer, aim, U, load, fx, get b() { return buildings; }, get R() { return R; }, get surface() { return surface; } };

(async () => {
  try {
    world = await loadOverview();
    back = new Backdrop(world);
    around = new Surroundings(back);
    around.onCollapse = (x, y, z, size, h) => { if (Math.random() < 0.5 && Math.hypot(x - camera.position.x, z - camera.position.z) < 3000) fx.collapse(x, y, z, size, h); };
    scene.add(back.group); back.moving.add(marks);
    await load(834377, 816102); // Central
    requestAnimationFrame(frame);
  } catch (e) { console.error(e); $("#load").textContent = `Could not start (${e.message}).`; }
})();
