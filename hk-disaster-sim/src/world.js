import * as THREE from "three";
import { BRIDGE, DATA, ROAD_PIXELS, drawRoads, map, readTile, relief, seaWall, unzip } from "./tile.js";
import { blastCapacity, blastLevel, craterDepth } from "./sim/blast.js";
import { BANK, bankIndex, period, quakeCapacity, quakeLevel } from "./sim/quake.js";

export const U = { // shared by the terrain and building shaders
  uTarget: { value: new THREE.Vector4(0, 0, 200, 1) }, // x, z, radius, visible
  uRings: { value: new THREE.Vector3(0, 0, 0) },       // blast damage preview radii
  uShock: { value: Array.from({ length: 8 }, () => new THREE.Vector4()) },   // shock fronts: x, z, radius, strength; those in use come first
  uScorch: { value: Array.from({ length: 16 }, () => new THREE.Vector3()) }, // burnt ground: x, z, radius; likewise
  uQuake: { value: new THREE.Vector4(0, 0, 0, 0) },    // x, z, time, amplitude (m, exaggerated)
  uHome: { value: new THREE.Vector2() },               // where the middle of the map is, x, z
  uWave: { value: Object.assign(new THREE.DataTexture(new Float32Array(2), 1, 1, THREE.RGFormat, THREE.FloatType), { needsUpdate: true }) }, // tsunami: surface, rise of the sea
  uWaveOn: { value: 0 },
  uPits: { value: Array.from({ length: 16 }, () => new THREE.Vector4()) }, // craters: x, z, radius, height of the ground around
  uCuts: { value: Array.from({ length: 8 }, () => new THREE.Vector4()) },   // trenches: from x, z to x, z
  uCutR: { value: Array.from({ length: 8 }, () => new THREE.Vector2()) },  // their radius, and how high the ground is there
  uMelt: { value: Array.from({ length: 3 }, () => new THREE.Vector4()) },   // glowing trenches of lasers: from x, z to x, z
  uMeltR: { value: Array.from({ length: 3 }, () => new THREE.Vector2()) },  // their radius and glow
  uCover: { value: null },                             // share of road in each 20 m square
};
const QUAKE_GLSL = `
  uniform vec4 uQuake;
  float quakeLift(vec2 p){
    if(uQuake.w<=0.) return 0.;
    float d=distance(p,uQuake.xy);
    return uQuake.w*(sin(d*.021-uQuake.z*9.)+.5*sin(p.x*.034+uQuake.z*13.)+.4*sin(p.y*.029-uQuake.z*11.));
  }`;
const HOLLOW = "for(int i=0;i<16&&uPits[i].z>0.;i++) if(uPits[i].z>40.&&distance(vXZ,uPits[i].xy)<uPits[i].z) discard;"; // nothing hangs over a big crater
const share = (sh) => Object.assign(sh.uniforms, U);

export async function loadOverview() {
  const index = await fetch(`${DATA}index.json`, { cache: "no-cache" }).then((r) => r.json());
  map.version = index.v;
  const [buf, ways] = await Promise.all([unzip("overview.bin"), unzip("roads.bin")]);
  const len = new Uint32Array(ways, 0, 1)[0], tunnels = JSON.parse(new TextDecoder().decode(new Uint8Array(ways, 4, len)));
  const M = 3200 * 2400, rg = new Uint8Array(ways, 4 + len, M * 2), lk = new Uint8Array(ways, 4 + len + M * 2), all = new Uint8Array(M * 4);
  for (let i = 0; i < M; i++) { all[i * 4] = rg[i * 2]; all[i * 4 + 1] = rg[i * 2 + 1]; all[i * 4 + 2] = lk[i]; }
  const cover = new THREE.DataTexture(all, 3200, 2400);
  Object.assign(cover, { magFilter: THREE.LinearFilter, minFilter: THREE.LinearMipmapLinearFilter, generateMipmaps: true, anisotropy: 4, needsUpdate: true });
  U.uCover.value = cover;
  const nx = 800, ny = 600, n = nx * ny, dm = new Int16Array(buf, 0, n), ground = new Float32Array(n), flags = new Uint8Array(n);
  for (let i = 0; i < n; i++) { ground[i] = dm[i] / 10; flags[i] = dm[i] < 0 ? 1 : 0; }
  const packed = new Uint16Array(buf, n * 2), m = packed.length / 7, tall = new Float32Array(packed.length); // see tools/build_tiles.py
  for (let f = 0; f < 7; f++) for (let i = 0; i < m; i++) tall[i * 7 + f] = packed[f * m + i] / [1, 1, 10, 10, 10, 10, 10000][f] - (f === 2 ? 100 : 0);
  return { nx, ny, cell: 80, w: 64000, d: 48000, west: 800000, south: 800000, ground, flags, tall, tunnels, tiles: new Set(index.tiles), shapes: new Set(index.shapes), buildings: index.buildings };
}

// For every 80 m cell: how high the sea must rise before it gets there (the lowest pass on the way from the coast)
function spillLevels(ground, nx, ny) {
  const out = new Float32Array(nx * ny).fill(1e4), todo = Array.from({ length: 1001 }, () => []); // one list per metre
  for (let i = 0; i < out.length; i++) if (ground[i] < 0) { out[i] = 0; todo[0].push(i); }
  for (let m = 0; m < todo.length; m++) for (let k = 0; k < todo[m].length; k++) {
    const i = todo[m][k], c = i % nx;
    if (Math.floor(out[i]) < m) continue; // reached earlier
    for (const j of [c ? i - 1 : -1, c < nx - 1 ? i + 1 : -1, i - nx, i + nx]) if (j >= 0 && j < out.length) {
      const l = Math.max(out[i], ground[j]);
      if (l < out[j]) { out[j] = l; todo[Math.min(1000, Math.floor(l))].push(j); }
    }
  }
  return out;
}

// The cells along the edge of the active area, and the sea level that floods the land just outside each
export function rim(R, O) {
  O.spill ??= spillLevels(O.ground, O.nx, O.ny);
  const cells = [], spill = [], out = [];
  const add = (r, c, dr, dc) => {
    const a = Math.floor((848000 - R.south - R.d + r * R.cell + dr * 40) / 80), b = Math.floor((R.west - 800000 + c * R.cell + dc * 40) / 80);
    if (a < 0 || b < 0 || a >= O.ny || b >= O.nx) return;
    cells.push(r * R.nx + c); spill.push(O.spill[a * O.nx + b]); out.push(a * O.nx + b);
  };
  for (let c = 0; c < R.nx; c++) { add(0, c, -1, 0); add(R.ny - 1, c, 1, 0); }
  for (let r = 1; r < R.ny - 1; r++) { add(r, 0, 0, -1); add(r, R.nx - 1, 0, 1); }
  return { cells: Int32Array.from(cells), spill: Float32Array.from(spill), out: Int32Array.from(out) };
}

// The detailed area: 4 x 3 km, put together from 1 km tiles. Corner in HK1980 Grid metres.
export async function loadArea(west, south, { tiles, shapes }) {
  const nx = 800, ny = 600, cell = 5, n = nx * ny, T = 200;
  const ground = new Float32Array(n).fill(-8), flags = new Uint8Array(n).fill(1), blds = [], P = ROAD_PIXELS, roads = new Uint8Array(P * 4 * P * 3), coast = new Uint8Array(P * 4 * P * 3), lakes = new Uint8Array(P * 4 * P * 3), shape = new Float32Array(n).fill(-8), quay = [];
  const jobs = [];
  for (let j = 0; j < 3; j++) for (let i = 0; i < 4; i++) {
    const id = `${west / 1000 + i}_${south / 1000 + 2 - j}`;
    if (tiles.has(id)) jobs.push(readTile(id, shapes.has(id)).then((b) => [i, j, b]));
  }
  for (const [i, j, { list, roads: ways, dm, flags: fl, coast: co, lakes: lk, shore }] of await Promise.all(jobs)) {
    const first = blds.length;
    drawRoads(ways, roads, (j * P * 4 + i) * P, P * 4, 1);
    for (let r = 0; r < T; r++) for (let c = 0; c < T; c++) { const k = (j * T + r) * nx + i * T + c; shape[k] = dm[r * T + c] / 10; flags[k] = fl[r * T + c]; ground[k] = flags[k] & 1 ? -8 : shape[k]; }
    for (let r = 0; r < P; r++) { coast.set(co.subarray(r * P, r * P + P), ((j * P + r) * 4 + i) * P); if (lk) lakes.set(lk.subarray(r * P, r * P + P), ((j * P + r) * 4 + i) * P); }
    if (shore) { const q = seaWall(co, dm); for (let k = 0; k < q.length; k += 3) quay.push(q[k] / 10 + i * 1000 - 2000, q[k + 2] / 10, q[k + 1] / 10 + j * 1000 - 1500); }
    for (const b of list) {
      for (const q of b.r) { // undo delta coding; decimetres from the area's north-west corner
        let x = i * 10000, y = j * 10000;
        for (let k = 0; k < q.length; k += 2) { x = q[k] += x; y = q[k + 1] += y; }
      }
      b.x = i * 10000; b.y = j * 10000; b.tile = j * 4 + i;
      b.p = b.p === undefined ? -1 : b.p + first; b.n ??= "";
      blds.push(b);
    }
  }
  return { west, south, nx, ny, cell, ground, flags, blds, roads, coast, lakes, shape, quay, w: nx * cell, d: ny * cell };
}

// Target rings, shock front and scorch on the ground (vW = position), inside and outside the active area
const MARKS_DECL = `uniform vec4 uTarget; uniform vec3 uRings; uniform vec4 uShock[8]; uniform vec3 uScorch[16]; uniform vec4 uMelt[3]; uniform vec2 uMeltR[3];
          float band(float d,float r,float w){return 1.-smoothstep(0.,w,abs(d-r));}`;
const SCORCH = `float burnt=0.;
          for(int i=0;i<16&&uScorch[i].z>0.;i++) burnt=max(burnt,1.-smoothstep(uScorch[i].z*.4,uScorch[i].z+.01,distance(vW.xz,uScorch[i].xy)));
          col=mix(col,vec3(.07,.065,.06),burnt*.9);`;
const MARKS = `float d=distance(vW.xz,uTarget.xy), px=max(fwidth(d)*1.6,2.);
          vec3 o=outgoingLight;
          if(uTarget.w>0.){
            o=mix(o,vec3(1.,.42,.12),band(d,uTarget.z,px)*.95+step(d,uTarget.z)*.13);
            if(uRings.x>0.) o=mix(o,vec3(1.,.72,.2),band(d,uRings.x,px)*.8);
            if(uRings.y>0.) o=mix(o,vec3(1.,.92,.5),band(d,uRings.y,px)*.65);
          }
          for(int i=0;i<8&&uShock[i].w>0.;i++) o+=vec3(1.,.93,.8)*uShock[i].w*band(distance(vW.xz,uShock[i].xy),uShock[i].z,40.);
          for(int i=0;i<3&&uMeltR[i].y>0.;i++){ vec2 a=uMelt[i].xy, b=uMelt[i].zw-a, q=vW.xz-a; float f=clamp(dot(q,b)/max(dot(b,b),1.),0.,1.), l=distance(q,b*f)/uMeltR[i].x, back=(1.-f)*length(b);
            float heat=uMeltR[i].y*(1.-smoothstep(.55,1.7,l))*(.35+.65*exp(-back/260.)); o=mix(o,mix(vec3(.9,.12,.01),vec3(1.9,1.2,.45),heat),min(1.,heat*1.3)); }`;
// Roads: sharp close by (from the distance to the edge), and the share of road in each 20 m far away
const ROAD_DECL = "uniform sampler2D uCover; uniform vec2 uHome;";
const ROAD_COLOUR = "vec3(.31,.32,.335)";
const COVER = "min(1.,texture2D(uCover,(vW.xz-uHome+vec2(32000.,24000.))/vec2(64000.,48000.)).r*1.15)";
const road = (field) => `{ vec2 du=dFdx(vW.xz), dv=dFdy(vW.xz); float px=length(abs(du)+abs(dv))*.7+.05, sd=(.502-${field})*15.94;
          float r=mix(1.-smoothstep(-.5*px,.5*px,sd), ${COVER}, smoothstep(3.,9.,sqrt(abs(du.x*dv.y-du.y*dv.x))));
          col=mix(col,${ROAD_COLOUR},r*.92*smoothstep(-1.,1.5,vW.y)); }`;
// Lakes, ponds and streams on the ground, likewise
const LAKE_COLOUR = "vec3(.075,.235,.33)";
const lake = (field) => `{ vec2 du=dFdx(vW.xz), dv=dFdy(vW.xz); float px=length(abs(du)+abs(dv))*.7+.05, sd=(.502-${field})*15.94;
          col=mix(col,${LAKE_COLOUR},mix(1.-smoothstep(-.5*px,.5*px,sd), min(1.,texture2D(uCover,(vW.xz-uHome+vec2(32000.,24000.))/vec2(64000.,48000.)).b*1.15), smoothstep(3.,9.,sqrt(abs(du.x*dv.y-du.y*dv.x))))); }`;
// A crater { x, z, r, sea }, or with x1, z1 a trench to there: how much the ground goes up (or down) at a place.
// It gets shallow towards the sea, so that it does not break through. Craters add up; trenches (see `cut`) do not, as they overlap
const pitBox = ({ x, z, r, x1 = x, z1 = z }) => [Math.min(x, x1) - r * 2, Math.min(z, z1) - r * 2, Math.max(x, x1) + r * 2, Math.max(z, z1) + r * 2];
function shoreNear(p) { // distance to the sea, from a small grid
  const { sea, r, gap = 9 } = p, [x0, z0, x1, z1] = pitBox(p), g = Math.max(8, r / 14), n = Math.ceil((x1 - x0) / g) + 2, m = Math.ceil((z1 - z0) / g) + 2, d = new Float32Array(n * m);
  if (!sea.length) return () => 1e9;
  for (let j = 0; j < m; j++) for (let i = 0; i < n; i++) {
    let q = 1e12;
    for (let k = 0; k < sea.length; k += 2) q = Math.min(q, (sea[k] - x0 - i * g) ** 2 + (sea[k + 1] - z0 - j * g) ** 2);
    d[j * n + i] = Math.max(0, Math.sqrt(q) - gap);
  }
  return (X, Z) => {
    const u = Math.max(0, Math.min(n - 1.001, (X - x0) / g)), v = Math.max(0, Math.min(m - 1.001, (Z - z0) / g)), i = u | 0, j = v | 0, a = u - i, b = v - j, k = j * n + i;
    return (d[k] * (1 - a) + d[k + 1] * a) * (1 - b) + (d[k + n] * (1 - a) + d[k + n + 1] * a) * b;
  };
}
function pitShape(p, fine) {
  const { x, z, r } = p, shore = (p.shore ??= shoreNear(p));
  if (p.x1 !== undefined) {
    const dx = p.x1 - x, dz = p.z1 - z, q = dx * dx + dz * dz || 1;
    return (X, Z) => {
      const f = Math.max(0, Math.min(1, ((X - x) * dx + (Z - z) * dz) / q)), u = Math.hypot(X - x - dx * f, Z - z - dz * f) / (r * (1 + 0.06 * Math.sin(X * 0.09) + 0.06 * Math.sin(Z * 0.083)));
      return u >= 1 ? 0 : -Math.min(r * 1.25 * (1 - u ** 3), shore(X, Z) * 1.1);
    };
  }
  const deep = craterDepth(r);
  return (X, Z) => {
    const dx = X - x, dz = Z - z, l = Math.hypot(dx, dz);
    if (l > r * 2) return 0;
    const a = Math.atan2(dz, dx), u = l / (r * (1 + 0.045 * Math.sin(3 * a + x) + 0.03 * Math.sin(7 * a + z) + 0.015 * Math.sin(17 * a))); // not quite round
    if (u >= 1.8) return 0;
    const off = shore(X, Z), lip = 0.09 * r * Math.min(1, off / (0.6 * r));
    if (u >= 1) return lip * (1 - (u - 1) / 0.8) ** 2;
    return lip * u ** 6 - Math.min(deep * (1 - u ** 2.4) + (fine && r > 40 ? deep * 0.018 * Math.sin(u * 26) : 0), off * 1.1);
  };
}
// Freshly dug ground: red earth, then layers of rock, darker the deeper (vDug = metres below the old ground)
const EARTH = `if(abs(vDug)>.15){
            float n=ground2(vW.xz/9.)*.6+ground2(vW.xz/3.)*.4, layer=.5+.5*sin(vDug*.62+n*3.5);
            vec3 e=mix(mix(vec3(.37,.21,.12),vec3(.50,.33,.20),layer),mix(vec3(.20,.17,.15),vec3(.37,.32,.27),layer),smoothstep(6.,26.,vDug+n*8.));
            e*=(.5+.4*n)*mix(1.,.10,smoothstep(4.,80.,vDug));
            col=mix(col,e,vDug>0.?smoothstep(.15,1.6,vDug):.75*smoothstep(.15,3.,-vDug));
          }`;
// The colour of the ground: grey in town, green on the hills with darker gullies, lighter ridges and bare steep slopes.
// y = height, up = how level it is, curv = hollow (below 0) or ridge, p = place on the map, px = metres in a pixel
const LAND = `
  float ground2(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.-2.*f);
    vec4 h=fract(sin(vec4(dot(i,vec2(12.99,78.23)),dot(i+vec2(1.,0.),vec2(12.99,78.23)),dot(i+vec2(0.,1.),vec2(12.99,78.23)),dot(i+1.,vec2(12.99,78.23))))*4375.85);
    return mix(mix(h.x,h.y,f.x),mix(h.z,h.w,f.x),f.y); }
  vec3 landColour(float y,float up,float curv,vec2 p,float px){
    float hill=clamp(smoothstep(14.,70.,y)*.75+smoothstep(.96,.8,up)*.35,0.,1.);
    if(hill<.01) return vec3(.50,.51,.52);
    float a=ground2(p/61.), b=mix(.5,ground2(p/17.),1.-smoothstep(5.,14.,px)), c=mix(.5,ground2(p/5.),1.-smoothstep(1.2,4.,px));
    vec3 g=mix(vec3(.175,.25,.17),vec3(.37,.42,.285),clamp(.42+curv*1.1+(a-.5)*.4+(b-.5)*.4+(c-.5)*.3,0.,1.));
    g=mix(g,vec3(.44,.41,.36),smoothstep(.80,.62,up)*smoothstep(.35,.75,b*.5+a*.5+curv*.4));
    return mix(vec3(.50,.51,.52),g,hill); }`;
// Grey, or the colour of the damage; blue when wet. vInfo = damage (negative: depth of water), height 0..1, tint
const WALL_COLOUR = `        float t=vInfo.x; vec3 col=vec3(.60+.14*(vInfo.z>1.5?.5:vInfo.z))*mix(.72,1.,smoothstep(0.,.35,vInfo.y));
        if(vInfo.z>1.5){ // the deck of a road bridge
          vec3 up=normalize(cross(dFdx(vViewPosition),dFdy(vViewPosition)));
          col=mix(col,${ROAD_COLOUR},smoothstep(.9,.96,abs(dot(up,viewMatrix[1].xyz)))*.92);
        }
        col=mix(col,vec3(.78,.70,.42),smoothstep(0.,1.,t));
        col=mix(col,vec3(.80,.45,.16),smoothstep(1.,2.,t));
        col=mix(col,vec3(.55,.17,.10),smoothstep(2.,3.,t));
        col=mix(col,vec3(.24,.21,.20),smoothstep(3.,4.,t));
        col=mix(col,vec3(.22,.48,.72),clamp(-t*.35+step(t,-.01)*.3,0.,.85));
        diffuseColor.rgb=col;`;
// Slope of the sea (x, z) and its rise in a tsunami, at a place in the scene
const WAVE_GLSL = `uniform highp sampler2D uWave; uniform float uWaveOn; uniform vec2 uHome;
  float rise(ivec2 i){ return texelFetch(uWave,clamp(i,ivec2(0),ivec2(799,599)),0).g; }
  vec3 waveAt(vec2 p){
    if(uWaveOn<.5) return vec3(0.);
    vec2 g=(p-uHome+vec2(32000.,24000.))/80.-.5; ivec2 i=ivec2(floor(g+.001)); vec2 f=clamp(g-vec2(i),0.,1.); vec3 o=vec3(0.);
    for(int y=0;y<2;y++) for(int x=0;x<2;x++){ ivec2 q=i+ivec2(x,y); float k=(x==0?1.-f.x:f.x)*(y==0?1.-f.y:f.y);
      if(k>.002) o+=k*vec3((rise(q+ivec2(1,0))-rise(q-ivec2(1,0)))/160.,(rise(q+ivec2(0,1))-rise(q-ivec2(0,1)))/160.,rise(q)); }
    return o; }`;
// Damage of a building in water of this depth
export const drowned = (depth, h) => (depth > 25 && depth > h * 0.35 ? 4 : depth > 12 ? 3 : depth > 6 ? 2 : 0);
const WIN = "abs(P.x)<1997.&&abs(P.y)<1497."; // inside the detailed area
// Which 1 km tiles are drawn by Surroundings (or are open sea), so the coarse map leaves them out
const MASK_GLSL = "uniform sampler2D uMask; bool taken(vec2 p){ return texelFetch(uMask,ivec2(clamp((p+vec2(32000.,24000.))/1000.,vec2(0.),vec2(63.,47.))),0).r>.5; }";
// The far distance: all of Hong Kong on an 80 m grid, every building as a box, open sea.
export class Backdrop {
  constructor(O) {
    this.O = O;
    const mk = new Uint8Array(64 * 48).map((_, k) => (O.tiles.has(`${800 + (k % 64)}_${847 - ((k / 64) | 0)}`) ? 0 : 255));
    this.mask = new THREE.DataTexture(mk, 64, 48, THREE.RedFormat); this.mask.needsUpdate = true;
    const uMask = { value: this.mask };
    const y = O.ground.slice(); // the land carries on into the sea, and is cut off along the coast in the shader
    for (let i = 0; i < y.length; i++) if (y[i] < 0) { let m = -8; for (const j of [i - 1, i + 1, i - O.nx, i + O.nx, i - O.nx - 1, i - O.nx + 1, i + O.nx - 1, i + O.nx + 1]) if (O.ground[j] > m) m = Math.min(12, O.ground[j]); y[i] = m; }
    const g = gridGeometry(O, y);
    g.computeVertexNormals();
    const mat = new THREE.MeshLambertMaterial({ side: THREE.DoubleSide }); // underside closes gaps at the seam
    mat.onBeforeCompile = (sh) => {
      sh.uniforms.uMask = uMask; share(sh);
      sh.vertexShader = sh.vertexShader.replace("#include <common>", "#include <common>\n varying vec3 vW; varying float vUp; varying vec2 vO;")
        .replace("#include <begin_vertex>", "#include <begin_vertex>\n vO=position.xz; vW=(modelMatrix*vec4(position,1.)).xyz; vUp=normal.y;");
      sh.fragmentShader = sh.fragmentShader.replace("#include <common>", `#include <common>\n varying vec3 vW; varying float vUp; varying vec2 vO; uniform vec4 uPits[16]; ${ROAD_DECL} ${MASK_GLSL} ${LAND}`)
        .replace("#include <color_fragment>", `vec2 P=vW.xz; if(${WIN}||taken(vO)||texture2D(uCover,(vO+vec2(32000.,24000.))/vec2(64000.,48000.)).g<.5) discard;
          if(abs(P.x)<2010.&&abs(P.y)<1510.){ vec2 vXZ=P; ${HOLLOW} } // the strip along the edge of the detailed area
          diffuseColor.rgb=landColour(vW.y,vUp,0.,vO,40.);
          diffuseColor.rgb=mix(mix(diffuseColor.rgb,${LAKE_COLOUR},min(1.,texture2D(uCover,(vO+vec2(32000.,24000.))/vec2(64000.,48000.)).b*1.15)),${ROAD_COLOUR},${COVER}*.92);`)
        .replace("#include <opaque_fragment>", "if(!gl_FrontFacing) outgoingLight=diffuseColor.rgb*.95;\n#include <opaque_fragment>");
    };
    const land = new THREE.Mesh(g, mat);
    const n = O.tall.length / 7, box = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
    box.setIndex([...box.index.array].filter((_, k) => ((k / 6) | 0) !== 3)); // no underside
    this.level = new Uint8Array(n); this.levels = new THREE.InstancedBufferAttribute(this.level, 1);
    box.setAttribute("level", this.levels);
    const bm = new THREE.MeshLambertMaterial();
    bm.onBeforeCompile = (sh) => {
      sh.uniforms.uMask = uMask;
      sh.vertexShader = sh.vertexShader.replace("#include <common>", `#include <common>\n attribute float level; varying vec3 vInfo; ${MASK_GLSL}`).replace("#include <begin_vertex>", `#include <begin_vertex>
        vInfo=vec3(level,position.y,fract(float(gl_InstanceID)*.6180339)); if(level>3.5) transformed.y*=.15;
        vec2 P=(modelMatrix*vec4(instanceMatrix[3].xyz,1.)).xz; if(${WIN}||taken(instanceMatrix[3].xz)) transformed*=0.;`);
      sh.fragmentShader = sh.fragmentShader.replace("#include <common>", "#include <common>\n varying vec3 vInfo;").replace("#include <color_fragment>", WALL_COLOUR);
    };
    const far = new THREE.InstancedMesh(box, bm, n), m = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0);
    for (let i = 0; i < n; i++) {
      const [x, z, b, h, w, d, a] = O.tall.subarray(i * 7, i * 7 + 7);
      far.setMatrixAt(i, m.compose(new THREE.Vector3(x - 32000, b - 4, z - 24000), q.setFromAxisAngle(up, a), new THREE.Vector3(w, h + 4, d)));
    }
    this.far = far;
    this.size = new Float32Array(n); this.hs = new Float32Array(n); this.rnd = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const h = O.tall[i * 7 + 3], u = (k) => { const v = Math.sin((i + 1) * k) * 43758.5453; return v - Math.floor(v) || 1e-6; };
      this.size[i] = Math.max(h, Math.min(60, Math.hypot(O.tall[i * 7 + 4], O.tall[i * 7 + 5]) / 30)); this.hs[i] = Math.max(3, h);
      this.rnd[i] = Math.max(-2.5, Math.min(2.5, Math.sqrt(-2 * Math.log(u(12.9898))) * Math.cos(6.283 * u(78.233))));
    }
    this.seaUni = { uPits: U.uPits, uCuts: U.uCuts, uCutR: U.uCutR, uCover: U.uCover, uTime: { value: 0 }, uSun: { value: SUN }, uWave: U.uWave, uWaveOn: U.uWaveOn, uHome: U.uHome };
    this.sea = new THREE.Mesh(new THREE.PlaneGeometry(160000, 160000).rotateX(-Math.PI / 2), new THREE.ShaderMaterial({
      uniforms: this.seaUni,
      vertexShader: "varying vec3 vP,vG; varying float vH; void main(){ vec4 w=modelMatrix*vec4(position,1.); vP=w.xyz; vH=9.; vG=vec3(0.); gl_Position=projectionMatrix*viewMatrix*w; }",
      fragmentShader: waterFS(`vec2 P=vP.xz, Q=abs(P-uHome); float vD=vH; if((${WIN})||(uWaveOn>.5&&Q.x<31900.&&Q.y<23900.)||inPit()) discard;`, "1."),
    }));
    far.frustumCulled = land.frustumCulled = this.sea.frustumCulled = false;
    far.renderOrder = -1;
    this.moving = new THREE.Group();
    this.moving.add(land, far, ...(this.tunnels = tunnelMeshes(O.tunnels)));
    this.group = new THREE.Group();
    this.group.add(this.moving, this.sea);
  }
  // The sea of the whole map while there is a tsunami, from the two values a cell of Tsunami.picture
  showWave(map) {
    const { nx, ny, ground } = this.O;
    if (!this.waves) {
      const g = gridGeometry({ ...this.O, flags: new Uint8Array(nx * ny) }), low = (i) => ground[i] < 1200, q = g.index.array, keep = [];
      for (let k = 0; k < q.length; k += 3) if (low(q[k]) || low(q[k + 1]) || low(q[k + 2])) keep.push(k);
      const ix = new Uint32Array(keep.length * 3);
      keep.forEach((k, n) => { ix[n * 3] = q[k]; ix[n * 3 + 1] = q[k + 1]; ix[n * 3 + 2] = q[k + 2]; });
      g.setIndex(new THREE.BufferAttribute(ix, 1));
      this.waveTex = new THREE.DataTexture(map, nx, ny, THREE.RGFormat, THREE.FloatType);
      this.waves = new THREE.Mesh(g, new THREE.ShaderMaterial({
        uniforms: this.seaUni,
        vertexShader: `${WAVE_GLSL} varying vec3 vP,vG; varying float vH;
          void main(){ float s=texelFetch(uWave,ivec2(gl_VertexID%${nx},gl_VertexID/${nx}),0).r;
            vec4 w=modelMatrix*vec4(position.x,s,position.z,1.); vP=w.xyz; vH=9.; vG=waveAt(vP.xz); gl_Position=projectionMatrix*viewMatrix*w; }`,
        fragmentShader: waterFS(`vec2 P=vP.xz; float vD=vH; if((${WIN})||inPit()) discard;`, "1."),
      }));
      this.waves.frustumCulled = false;
      this.moving.add(this.waves);
    }
    this.waveTex.image.data = map; this.waveTex.needsUpdate = true;
    U.uWave.value = this.waveTex; U.uWaveOn.value = 1; this.waves.visible = true;
  }
  hideWave() { U.uWaveOn.value = 0; if (this.waves) this.waves.visible = false; }
  // Damage of the far boxes: only a colour, and lower when collapsed
  at(i, e) { const o = this.moving.position; return [this.O.tall[i * 7] - 32000 + o.x - e.x, this.O.tall[i * 7 + 1] - 24000 + o.z - e.z]; }
  raise(i, l) { if (l > this.level[i]) { this.level[i] = l; this.fresh = true; this.levels.needsUpdate = true; } }
  struck(b, r0, r1) {
    const T = this.O.tall, o = this.moving.position, X = o.x - 32000 - b.x, Z = o.z - 24000 - b.z, a = r0 * r0, c = r1 * r1;
    for (let i = 0; i < this.level.length; i++) {
      const dx = T[i * 7] + X, dz = T[i * 7 + 1] + Z, d = dx * dx + dz * dz;
      if (d >= a && d < c) this.raise(i, blastLevel(b.at(Math.sqrt(d)), blastCapacity(1, this.hs[i], this.rnd[i])));
    }
  }
  swept(w) {
    const T = this.O.tall, o = this.moving.position, X = o.x - 32000, Z = o.z - 24000;
    for (let i = 0; i < this.level.length; i++) {
      const d = w.off(T[i * 7] + X, T[i * 7 + 1] + Z);
      if (d < w.reach) this.raise(i, blastLevel(w.at(d), blastCapacity(1, this.hs[i], this.rnd[i])));
    }
  }
  shaken(Q, part, parts) {
    for (let i = part; i < this.level.length; i += parts) {
      const [x, z] = this.at(i, Q), hs = this.hs[i], k = bankIndex(period(hs) * Math.exp(0.15 * this.rnd[i]));
      this.raise(i, quakeLevel((1.4 * Q.strength(x, z, this.O.tall[i * 7 + 2]) * Q.bank.peak[k]) / hs, quakeCapacity(1, hs, this.rnd[i])));
    }
  }
  reset() { this.level.fill(0); this.levels.needsUpdate = true; }
  // Boxes too small to see are left out; the nearest of them are about REACH away, or as far as the camera is high
  cull(y) {
    const s = Math.max(y, REACH * 0.85) * FAINT * 0.5; // half a pixel or so: together they still show as a town
    let a = 0, b = this.size.length;
    while (a < b) { const m = (a + b) >> 1; if (this.size[m] >= s) a = m + 1; else b = m; }
    this.far.count = a;
  }
  place(R) { this.moving.position.set(832000 - R.west - R.w / 2, 0, R.south + R.d / 2 - 824000); U.uHome.value.set(this.moving.position.x, this.moving.position.z); }
  height(E, N) {
    const c = Math.floor((E - 800000) / 80), r = Math.floor((848000 - N) / 80);
    return c < 0 || r < 0 || c >= 800 || r >= 600 ? null : this.O.ground[r * 800 + c];
  }
}

// Tunnel entrances, and the way of the tunnels: hidden by the ground, or drawn through it when asked for
function tunnelMeshes({ tubes, gates }) {
  const mesh = (p, colour, m) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(p, 3));
    if (colour) { g.setAttribute("color", new THREE.Float32BufferAttribute(colour, 3)); g.computeVertexNormals(); }
    const o = new THREE.Mesh(g, m);
    o.frustumCulled = false;
    return o;
  };
  const p = [], c = [], quad = (q, a, b, d, e, s) => { for (const v of [a, b, d, a, d, e]) q.push(...v); if (s) for (let k = 0; k < 6; k++) c.push(s, s, s * 1.02); };
  for (const [x, z, y, a, w] of gates) { // a sloping block that runs back into the hill, with a dark opening in front
    const ox = Math.cos(a), oz = -Math.sin(a), W = w / 20 + 1.6, H = 6.6;
    const at = (out, side, up) => [x / 10 - 32000 + ox * out - oz * side, y / 10 + up, z / 10 - 24000 + oz * out + ox * side];
    quad(p, at(0, -W, -3), at(0, W, -3), at(0, W, H), at(0, -W, H), 0.62);
    quad(p, at(0, -W, H), at(0, W, H), at(-26, W, -1), at(-26, -W, -1), 0.6);
    for (const s of [-W, W]) quad(p, at(0, s, -3), at(0, s, H), at(-26, s, -1), at(-26, s, -3), 0.55);
    quad(p, at(0.12, 1.1 - W, -0.5), at(0.12, W - 1.1, -0.5), at(0.12, W - 1.1, H - 1.4), at(0.12, 1.1 - W, H - 1.4), 0.035);
  }
  const doors = mesh(p, c, new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide, flatShading: true })), t = [];
  doors.material.onBeforeCompile = (sh) => { // none are left in a crater
    share(sh);
    sh.vertexShader = sh.vertexShader.replace("#include <common>", "#include <common>\n varying vec2 vXZ;").replace("#include <begin_vertex>", "#include <begin_vertex>\n vXZ=(modelMatrix*vec4(position,1.)).xz;");
    sh.fragmentShader = sh.fragmentShader.replace("#include <common>", "#include <common>\n varying vec2 vXZ; uniform vec4 uPits[16];")
      .replace("#include <color_fragment>", "#include <color_fragment>\n for(int i=0;i<16&&uPits[i].z>0.;i++) if(uPits[i].z>40.&&distance(vXZ,uPits[i].xy)<uPits[i].z*1.25) discard;");
  };
  for (const q of tubes) {
    const W = q[0] / 20 + 2, n = (q.length - 1) / 3, at = (i) => [q[1 + i * 3] / 10 - 32000, q[3 + i * 3] / 10 + 3, q[2 + i * 3] / 10 - 24000], e = [];
    for (let i = 0; i < n; i++) {
      const a = at(Math.max(0, i - 1)), b = at(Math.min(n - 1, i + 1)), l = Math.hypot(b[0] - a[0], b[2] - a[2]) || 1, sx = (-(b[2] - a[2]) / l) * W, sz = ((b[0] - a[0]) / l) * W, m = at(i);
      e.push([[m[0] - sx, m[1], m[2] - sz], [m[0] + sx, m[1], m[2] + sz]]);
      if (i) quad(t, e[i - 1][0], e[i - 1][1], e[i][1], e[i][0]);
    }
  }
  const ways = mesh(t, null, new THREE.MeshBasicMaterial({ color: 0x0b8fa8, transparent: true, opacity: 0.75, depthTest: false, side: THREE.DoubleSide }));
  ways.renderOrder = 5; ways.visible = false;
  return [doors, ways];
}

// Around the camera, beyond the active area: every building and the full terrain, streamed in 1 km tiles.
// Explosions and earthquakes damage these too, but without the falling-block physics. Each building is dropped once it is too far away to make out.
const CLOSE = 1800; // metres within which buildings have their real shape
const QUAY = new THREE.MeshLambertMaterial({ color: 0x7d7c77, side: THREE.DoubleSide, flatShading: true }); // sea walls
const REACH = 10500, DROP = 12500, FAINT = 0.0005; // metres, metres, metres of size per metre of distance
export class Surroundings {
  constructor(back) {
    this.back = back; this.tiles = new Map(); this.busy = 0; this.failed = new Map();
    this.group = new THREE.Group(); back.moving.add(this.group);
    this.workers = Array.from({ length: Math.max(1, Math.min(3, (navigator.hardwareConcurrency || 4) - 2)) }, () => {
      const w = new Worker(new URL("./tile.worker.js", import.meta.url), { type: "module" });
      w.jobs = 0;
      w.onmessage = ({ data }) => { w.jobs--; this.busy--; this.add(data); };
      w.onerror = (e) => { console.error("tile worker:", e.message); w.jobs = 99; }; // stop using it
      return w;
    });
    this.list = [...back.O.tiles].map((id) => { const [e, n] = id.split("_").map(Number); return { id, x: (e - 800) * 1000 + 500 - 32000, z: (847 - n) * 1000 + 500 - 24000, k: (847 - n) * 64 + e - 800 }; });
    // ground triangles on a 10, 20 and 40 m grid, shared by all tiles
    this.grids = [1, 2, 4].map((s) => {
      const G = 101, ix = [], q = (a, b, c, d) => ix.push(a, b, c, c, b, d);
      for (let r = 0; r < G - 1; r += s) for (let c = 0; c < G - 1; c += s) { const a = r * G + c; q(a, a + s * G, a + s, a + s * G + s); }
      for (let i = 0; i < G - 1; i += s) {
        const o = G * G, f = (G - 1) * G;
        q(i, i + s, o + i, o + i + s); q(f + i, o + G + i, f + i + s, o + G + i + s);
        q(i * G, o + 2 * G + i, (i + s) * G, o + 2 * G + i + s); q(i * G + G - 1, (i + s) * G + G - 1, o + 3 * G + i, o + 3 * G + i + s);
      }
      return new THREE.BufferAttribute(Uint16Array.from(ix), 1);
    });
    this.uni = { uClock: { value: 0 }, uSea: { value: 0 }, uExag: { value: 1 }, uBank: { value: new Float32Array(BANK * 2) } };
    this.pits = []; this.past = []; this.quake = null; // what has happened so far, for tiles that arrive later
  }
  // Damage, sway and collapse as in Buildings, but worked out from the time each building was hit
  wallMaterial(tex) {
    const m = new THREE.MeshLambertMaterial({ side: THREE.DoubleSide, flatShading: true });
    m.onBeforeCompile = (sh) => {
      share(sh); Object.assign(sh.uniforms, this.uni, { uState: { value: tex } });
      sh.vertexShader = sh.vertexShader.replace("#include <common>", `#include <common>
        attribute float bid; uniform highp sampler2D uState; uniform float uClock,uSea,uExag; uniform vec2 uBank[${BANK}]; varying vec2 vXZ; varying vec3 vInfo; uniform highp sampler2D uWave; uniform float uWaveOn; uniform vec2 uHome; ${QUAKE_GLSL}
        float hsh(vec3 p){return fract(sin(dot(p,vec3(12.99,78.23,37.72)))*43758.5453);}
        vec4 st(int k){int i=int(bid+.5)*4+k; return texelFetch(uState,ivec2(i%${TW},i/${TW}),0);}
        float fallen(float since,float h){ float T=.8+sqrt(h/4.905)*1.25, s=max(uClock-since,0.)/T; return min(1.,s*s); }`)
        .replace("#include <begin_vertex>", `
        vec4 a=st(0), b=st(1), c=st(2), e=st(3); // centre, base, height / pendulum, shaking, tint, type / level, since, tilt / what is left, drop of the podium
        vec3 q=position*.1, rest=q;
        float y0=q.y-a.z, f=clamp(y0/a.w,0.,1.), p=c.x>0.?fallen(c.y,a.w):0.;
        float j=hsh(rest), j2=hsh(rest.zyx+3.1), low=step(e.x,.35);
        float yy=y0*mix(1.,e.x*(1.+(j-.5)*1.1*low),p);
        vec2 rel=q.xz-a.xy; rel+=(vec2(j,j2)-.5)*p*low*min(a.w*.22,16.)*(1.-.5*f);
        vec2 tilt=c.zw*p; float ang=length(tilt);
        if(ang>1e-4){ vec2 d=tilt/ang; float al=dot(rel,d), s=sin(ang), k=cos(ang); rel+=d*(al*k+max(yy,0.)*s-al); yy=yy*k-al*s*f; }
        vec2 sway=uBank[int(b.x+.5)]*b.y; sway*=min(uExag,a.w*.16/(length(sway)+1e-6))*(b.w>2.5?.2:1.);
        rel+=sway*pow(f,1.4)*(1.-p);
        q=vec3(a.x+rel.x, a.z+yy-(e.y>0.?e.y*fallen(e.z,e.w):0.), a.y+rel.y);
        if(e.x<=0.&&uClock>c.y+.15) q.y-=1e4; // nothing left: it stood where the crater is
        q.y+=quakeLift((modelMatrix*vec4(a.x*10.,0.,a.y*10.,1.)).xz);
        vec3 transformed=q*10.; vXZ=(modelMatrix*vec4(transformed,1.)).xz;
        float sea=uSea; if(uWaveOn>.5) sea=texelFetch(uWave,ivec2(clamp(((modelMatrix*vec4(a.x*10.,0.,a.y*10.,1.)).xz-uHome+vec2(32000.,24000.))/80.,vec2(0.),vec2(799.,599.))),0).r;
        float wet=b.w>2.5?0.:sea-max(a.z,0.); // out here there is only the coarse map of the water
        vInfo=vec3(c.x>0.?c.x*min(1.,p*3.):(sea>1.6&&wet>.3?-wet:0.),f,b.z);`);
      sh.fragmentShader = sh.fragmentShader.replace("#include <common>", "#include <common>\n varying vec3 vInfo; varying vec2 vXZ; uniform vec4 uPits[16];")
        .replace("#include <color_fragment>", HOLLOW + "\n" + WALL_COLOUR);
    };
    return m;
  }
  landMaterial(shade, bumps) {
    const m = new THREE.MeshLambertMaterial();
    m.onBeforeCompile = (sh) => {
      share(sh); sh.uniforms.uShade = { value: shade }; sh.uniforms.uRelief = { value: bumps };
      sh.vertexShader = sh.vertexShader.replace("#include <common>", `#include <common>\n attribute float dug; varying float vDug; varying vec3 vL,vW,vN; varying float vUp; ${QUAKE_GLSL}`)
        .replace("#include <begin_vertex>", "#include <begin_vertex>\n vDug=dug; vN=normal; vL=position*.1; vUp=normal.y; vW=(modelMatrix*vec4(position,1.)).xyz; transformed.y+=quakeLift(vW.xz)*10.;");
      sh.fragmentShader = sh.fragmentShader.replace("#include <common>", `#include <common>\n varying float vDug; varying vec3 vL,vW,vN; varying float vUp; uniform sampler2D uShade,uRelief; ${ROAD_DECL} ${MARKS_DECL} ${LAND}`)
        .replace("#include <color_fragment>", `
          vec4 marks=texture2D(uShade,vL.xz*.001+.5); if(marks.b<.502) discard;
          vec4 rl=texture2D(uRelief,vL.xz*.001+.5); vec3 slope=vec3(rl.r*2.-1.,0.,rl.g*2.-1.); slope.y=sqrt(max(.02,1.-dot(slope,slope)));
          if(abs(vDug)>.05) slope=normalize(vN);
          vec2 hk=vW.xz-uHome; float mpx=length(fwidth(vW.xz));
          vec3 col=landColour(vL.y,slope.y,rl.b*2.-1.,hk,mpx);
          ${lake("marks.a")}
          ${road("marks.g")}
          ${SCORCH}
          ${EARTH}
          diffuseColor.rgb=col;`)
        .replace("#include <opaque_fragment>", `${MARKS}\n outgoingLight=o;\n #include <opaque_fragment>`)
        .replace("#include <normal_fragment_maps>", "normal=normalize((viewMatrix*vec4(slope,0.)).xyz);")
        .replace("#include <lights_fragment_end>", "#include <lights_fragment_end>\n reflectedLight.directDiffuse*=texture2D(uShade,vL.xz*.001+.5).r;");
    };
    return m;
  }
  wallGeometry(d) {
    const h = new THREE.BufferGeometry(), wp = new THREE.InterleavedBuffer(d.walls, 4);
    h.setAttribute("position", new THREE.InterleavedBufferAttribute(wp, 3, 0));
    h.setAttribute("bid", new THREE.InterleavedBufferAttribute(wp, 1, 3));
    h.setIndex(new THREE.BufferAttribute(d.index, 1));
    h.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 3500, 0), 9500); // decimetres
    return h;
  }
  add(d) {
    const t = this.tiles.get(d.id);
    if (!t) return;
    if (d.error && t.ready) { t.asked = performance.now() + 20000; return; } // keep what is there
    if (d.error) { // try again later, a few times
      this.tiles.delete(d.id);
      const n = (this.failed.get(d.id)?.n ?? 0) + 1;
      this.failed.set(d.id, { n, at: performance.now() + (n < 4 ? 4000 * n : 1e12) });
      if (n === 4) console.warn(`map tile ${d.id}: ${d.error}`);
      return;
    }
    if (t.ready) { // the same buildings, finer or coarser
      t.walls.geometry.dispose(); t.walls.geometry = this.wallGeometry(d);
      Object.assign(t, { real: d.shapes, asked: false, sizes: d.sizes, ends: d.ends });
      return;
    }
    const shade = new THREE.DataTexture(d.shade, 400, 400), bumps = new THREE.DataTexture(d.relief, 200, 200);
    bumps.magFilter = THREE.LinearFilter; bumps.minFilter = THREE.LinearMipmapLinearFilter; bumps.generateMipmaps = true; bumps.needsUpdate = true;
    shade.magFilter = THREE.LinearFilter; shade.minFilter = THREE.LinearMipmapLinearFilter; shade.generateMipmaps = true; shade.needsUpdate = true;
    const g = new THREE.BufferGeometry(), lp = new THREE.InterleavedBuffer(d.land, 4);
    g.setAttribute("position", new THREE.InterleavedBufferAttribute(lp, 3, 0));
    g.setAttribute("normal", new THREE.InterleavedBufferAttribute(new THREE.InterleavedBuffer(d.normal, 4), 3, 0, true));
    g.setIndex(this.grids[0]);
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 3500, 0), 9500); // decimetres
    const land = new THREE.Mesh(g, this.landMaterial(shade, bumps)), B = this.stateOf(t, d.meta), walls = new THREE.Mesh(this.wallGeometry(d), this.wallMaterial(B.tex));
    walls.renderOrder = -1;
    if (d.quay.length) {
      const q = new THREE.BufferGeometry(); q.setAttribute("position", new THREE.BufferAttribute(d.quay, 3));
      q.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 7500);
      t.quay = new THREE.Mesh(q, QUAY); t.quay.position.set(t.x, 0, t.z); t.quay.scale.setScalar(0.1); this.group.add(t.quay);
    }
    Object.assign(t, { bumps, ready: true, B, real: d.shapes, land, walls, shade, sizes: d.sizes, ends: d.ends, y: d.land });
    for (const m of [land, walls]) { m.position.set(t.x, 0, t.z); m.scale.setScalar(0.1); m.visible = false; this.group.add(m); }
    if (this.pits.length) this.digTile(t);
    this.back.mask.image.data[t.k] = 255; this.back.mask.needsUpdate = true;
  }
  // --- damage outside the active area. Positions are in the active area's frame, as everywhere else.
  stateOf(t, m) {
    const n = m.length / 8, H = Math.max(1, Math.ceil((n * 4) / TW)), D = new Float32Array(TW * H * 4), tex = new THREE.DataTexture(D, TW, H, THREE.RGBAFormat, THREE.FloatType);
    const B = { n, m, D, tex, level: new Uint8Array(n), rnd: new Float32Array(n), hs: new Float32Array(n), kids: new Map(), far: 0 };
    let seed = (t.k * 7919 + 17) % 2147483647;
    const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let i = 0; i < n; i++) {
      const [x, z, base, h, type, p, tint] = m.subarray(i * 8, i * 8 + 8), k = i * 16;
      B.rnd[i] = Math.max(-2.5, Math.min(2.5, Math.sqrt(-2 * Math.log(rand() + 1e-9)) * Math.cos(6.283 * rand())));
      B.hs[i] = Math.max(3, p >= 0 ? h + base - m[p * 8 + 2] : h);
      if (p >= 0) B.kids.set(p, [...(B.kids.get(p) ?? []), i]);
      D.set([x, z, base, h, bankIndex(period(B.hs[i]) * Math.exp(0.15 * B.rnd[i])), 0, tint, type, 0, 0, 0, 0, 1, 0, 0, 1], k);
    }
    for (const e of this.past) e.quake ? this.shaken(t, B, e.quake, true) : e.sweep ? this.swept(t, B, e.sweep, true) : e.flood ? this.soaked(t, B, e.flood, true) : this.struck(t, B, e.blast, -1, e.blast.ground, true);
    if (this.quake) this.brace(t, B, this.quake);
    tex.needsUpdate = true;
    return B;
  }
  dig(pits, fresh) { // fresh: only this one is new
    const o = this.back.moving.position, b = fresh && pitBox(fresh);
    this.pits = pits;
    for (const t of this.tiles.values()) if (t.ready && (!b || (b[2] > t.x + o.x - 510 && b[0] < t.x + o.x + 510 && b[3] > t.z + o.z - 510 && b[1] < t.z + o.z + 510))) this.digTile(t);
  }
  digTile(t) { // craters in the ground of a tile
    const o = this.back.moving.position, X = t.x + o.x, Z = t.z + o.z, near = this.pits.filter((p) => { const b = pitBox(p); return b[2] > X - 510 && b[0] < X + 510 && b[3] > Z - 510 && b[1] < Z + 510; });
    if (!near.length && !t.dug) return;
    const g = t.land.geometry, N = g.attributes.normal.data, y = t.y, n = y.length / 4;
    if (!t.dug) { t.y0 = y.slice(); t.n0 = N.array.slice(); t.dug = new Float32Array(n); g.setAttribute("dug", new THREE.BufferAttribute(t.dug, 1)); }
    y.set(t.y0); N.array.set(t.n0); t.dug.fill(0);
    for (const p of near) {
      const f = pitShape(p), [x0, z0, x1, z1] = pitBox(p), trench = p.x1 !== undefined;
      for (let i = 0; i < n; i++) {
        const k = i * 4, x = y[k] / 10 + X, z = y[k + 2] / 10 + Z;
        if (x < x0 - 5 || x > x1 + 5 || z < z0 - 5 || z > z1 + 5) continue;
        const d = f(x, z), a = N.array;
        if (trench && -d <= t.dug[i]) continue; // already that deep
        const from = trench ? t.n0 : a, gx = -from[k] / from[k + 1] + (f(x + 5, z) - f(x - 5, z)) / 10, gz = -from[k + 2] / from[k + 1] + (f(x, z + 5) - f(x, z - 5)) / 10, m = 127 / Math.hypot(gx, 1, gz);
        if (trench) { y[k + 1] = t.y0[k + 1] + d * 10; t.dug[i] = -d; } else { y[k + 1] += d * 10; t.dug[i] -= d; }
        a[k] = -gx * m; a[k + 1] = Math.max(1, m); a[k + 2] = -gz * m;
      }
    }
    g.attributes.position.data.needsUpdate = N.needsUpdate = g.attributes.dug.needsUpdate = true;
  }
  // Tornado or laser: what lies close to its way since the last time (`done`: to the whole way, for a tile that arrives later)
  swept(t, B, w, done) {
    const o = this.back.moving.position, X = t.x + o.x, Z = t.z + o.z, a = done ? undefined : w.px, b = done ? undefined : w.pz;
    if (w.off(X, Z, a, b) > w.reach + 760) return;
    for (let i = 0; i < B.n; i++) {
      const x = B.m[i * 8] + X, z = B.m[i * 8 + 1] + Z, d = Math.max(0, w.off(x, z, a, b) - B.m[i * 8 + 7] * 0.5);
      if (d > w.reach) continue;
      if (d < w.cut) { if (B.D[i * 16 + 12] > 0 || B.level[i] < 4) { this.hit(t, B, i, 4, x - w.x, z - w.z, done); B.D[i * 16 + 12] = 0; B.tex.needsUpdate = true; } }
      else this.hit(t, B, i, blastLevel(w.at(d), blastCapacity(B.m[i * 8 + 4], B.hs[i], B.rnd[i])), w.z - z, x - w.x, done);
    }
  }
  // A tsunami over the whole map: what stands in deep water breaks. map: see Tsunami.picture
  drown(map, R) {
    if (!this.past.some((e) => e.flood)) this.past.push({ flood: new Float32Array(map.length / 2).fill(-99) }); // the highest water so far
    const top = this.past.find((e) => e.flood).flood;
    for (let i = 0; i < top.length; i++) if (map[i * 2] > top[i]) top[i] = map[i * 2];
    for (const t of this.tiles.values()) if (t.ready && !this.inside(t, R)) this.soaked(t, t.B, top);
    const T = this.back.O.tall, { hs } = this.back;
    for (let i = 0; i < hs.length; i++) { const l = drowned(top[((T[i * 7 + 1] / 80) | 0) * 800 + ((T[i * 7] / 80) | 0)] - T[i * 7 + 2], hs[i]); if (l) this.back.raise(i, l); }
  }
  soaked(t, B, top, done) {
    const X = t.x + 32000, Z = t.z + 24000, { m } = B;
    for (let i = 0; i < B.n; i++) {
      const l = drowned(top[Math.min(599, Math.max(0, ((m[i * 8 + 1] + Z) / 80) | 0)) * 800 + Math.min(799, Math.max(0, ((m[i * 8] + X) / 80) | 0))] - m[i * 8 + 2], m[i * 8 + 3]);
      if (l > B.level[i]) this.hit(t, B, i, l, 0, 0, done);
    }
  }
  startSweep(w) { this.past.push({ sweep: w }); }
  sweep(w, R, tick) {
    for (const t of this.tiles.values()) if (t.ready && !this.inside(t, R)) this.swept(t, t.B, w);
    if (tick) this.back.swept(w);
  }
  isSea(E, N) { // null where no tile is loaded
    const t = this.tiles.get(`${Math.floor(E / 1000)}_${Math.floor(N / 1000)}`);
    return t?.ready ? t.shade.image.data[((Math.min(399, ((1000 - (N % 1000)) / 2.5) | 0)) * 400 + (((E % 1000) / 2.5) | 0)) * 4 + 2] < 128 : null;
  }
  damaged() { // how many buildings outside the active area
    const o = this.back.moving.position;
    let some = 0, all = 0;
    for (const t of this.tiles.values()) if (t.ready && !(Math.abs(t.x + o.x) < 2000 && Math.abs(t.z + o.z) < 1500)) for (const l of t.B.level) { if (l) some++; if (l === 4) all++; }
    return [some, all];
  }
  hit(t, B, i, level, dx, dz, done) {
    if (level <= B.level[i]) return;
    B.level[i] = level;
    const { D, m } = B, k = i * 16, r = Math.random(), l = Math.hypot(dx, dz), a = Math.random() * 6.283, h = m[i * 8 + 3], bridge = m[i * 8 + 4] === BRIDGE;
    let lean = level === 4 ? (h > m[i * 8 + 7] * 5 ? 0.25 + 0.45 * r : 0.12 * r) : level === 3 ? 0.03 + 0.07 * r : level === 2 ? 0.012 * r : 0;
    if (bridge) lean *= 0.06;
    const since = done ? -1e4 : this.uni.uClock.value + Math.random() * 0.1;
    D.set([level, since, (l ? dx / l : Math.cos(a)) * lean, (l ? dz / l : Math.sin(a)) * lean], k + 8);
    D[k + 12] = level === 4 ? (bridge ? 0.03 : 0.08 + 0.12 * r) : level === 3 ? 0.72 + 0.25 * r : 1;
    if (level >= 3) for (const c of B.kids.get(i) ?? []) { // what stands on it comes down with it
      if (level === 4) this.hit(t, B, c, 4, dx, dz, done);
      D.set([h * (1 - D[k + 12]), since, h], c * 16 + 13);
    }
    if (level === 4 && !done) this.onCollapse?.(m[i * 8] + t.x + this.back.moving.position.x, m[i * 8 + 2], m[i * 8 + 1] + t.z + this.back.moving.position.z, m[i * 8 + 7], h);
    B.tex.needsUpdate = true;
  }
  struck(t, B, b, r0, r1, done) { // the shock front moved from r0 to r1
    const o = this.back.moving.position, X = t.x + o.x - b.x, Z = t.z + o.z - b.z, D = Math.hypot(X, Z);
    if (D - 900 > r1 || D + 900 < r0) return;
    for (let i = 0; i < B.n; i++) {
      const dx = B.m[i * 8] + X, dz = B.m[i * 8 + 1] + Z, d = Math.hypot(dx, dz);
      if (d > r0 && d <= r1) this.hit(t, B, i, blastLevel(b.at(d), blastCapacity(B.m[i * 8 + 4], B.hs[i], B.rnd[i])), dx, dz, done);
      if (d > r0 && d <= r1 && d < b.pit) { this.hit(t, B, i, 4, dx, dz, done); B.D[i * 16 + 12] = 0; B.tex.needsUpdate = true; }
    }
  }
  brace(t, B, Q) { // how hard each building is shaken
    const o = this.back.moving.position, X = t.x + o.x - Q.x, Z = t.z + o.z - Q.z;
    for (let i = 0; i < B.n; i++) B.D[i * 16 + 5] = Q.strength(B.m[i * 8] + X, B.m[i * 8 + 1] + Z, B.m[i * 8 + 2]);
    B.tex.needsUpdate = true;
  }
  shaken(t, B, Q, done) {
    if (done) this.brace(t, B, Q);
    for (let i = 0; i < B.n; i++) {
      const k = i * 16, l = quakeLevel((1.4 * B.D[k + 5] * Q.bank.peak[B.D[k + 4]]) / B.hs[i], quakeCapacity(B.m[i * 8 + 4], B.hs[i], B.rnd[i]));
      if (l > B.level[i]) this.hit(t, B, i, l, 0, 0, done);
    }
  }
  startBlast(b) { this.past.push({ blast: b }); b.told = 0; }
  startQuake(Q) { this.past.push({ quake: Q }); this.quake = Q; for (const t of this.tiles.values()) if (t.ready) this.brace(t, t.B, Q); }
  simulate(dt, blasts, sea, exag, R) {
    const u = this.uni, Q = this.quake, all = [...this.tiles.values()].filter((t) => t.ready && !this.inside(t, R));
    u.uClock.value += dt; u.uSea.value = sea; u.uExag.value = exag;
    for (const blast of blasts) if (blast.ground > blast.told) { const g = blast.ground; for (const t of all) this.struck(t, t.B, blast, blast.told || -1, g); blast.told = g; }
    this.tick = ((this.tick ?? 0) + 1) % 20; // the far boxes can lag a little
    blasts.forEach((b, k) => { if (!((this.tick + k * 3) % 10)) { const g = b.ground; this.back.struck(b, b.farTold ?? 0, g); b.farTold = g; } });
    if (Q) {
      this.back.shaken(Q, this.tick, 20);
      u.uBank.value.set(Q.bank.u);
      this.turn = ((this.turn ?? 0) + 1) % 12; // a few tiles each frame
      all.forEach((t, k) => { if (k % 12 === this.turn) this.shaken(t, t.B, Q); });
      if (Q.done) { this.quake = null; u.uBank.value.fill(0); }
    }
  }
  reset() {
    this.dig([]); this.past = []; this.quake = null; this.uni.uBank.value.fill(0); this.back.reset();
    for (const { ready, B } of this.tiles.values()) if (ready) {
      B.level.fill(0);
      for (let i = 0; i < B.n; i++) { B.D[i * 16 + 5] = 0; B.D.set([0, 0, 0, 0, 1, 0, 0, 1], i * 16 + 8); }
      B.tex.needsUpdate = true;
    }
  }
  inside(t, R) { const o = this.back.moving.position; return Math.abs(t.x + o.x) < R.w / 2 && Math.abs(t.z + o.z) < R.d / 2; }
  drop(t) {
    this.tiles.delete(t.id);
    if (!t.ready) return;
    this.group.remove(t.land, t.walls);
    t.land.geometry.setIndex(null); // the grid is shared, keep it
    t.land.geometry.dispose(); t.walls.geometry.dispose(); t.land.material.dispose(); t.walls.material.dispose(); t.shade.dispose(); t.bumps.dispose(); t.B.tex.dispose();
    if (t.quay) { this.group.remove(t.quay); t.quay.geometry.dispose(); }
    this.back.mask.image.data[t.k] = 0; this.back.mask.needsUpdate = true;
  }
  update(camera, R) {
    const o = this.back.moving.position, cx = camera.position.x - o.x, cy = camera.position.y, cz = camera.position.z - o.z;
    const e = camera.matrixWorld.elements, fx = -e[8], fz = -e[10], ax = -o.x, az = -o.z; // looking along f; active area is centred at a
    for (const t of this.tiles.values()) if (Math.hypot(t.x - cx, cy, t.z - cz) > DROP) this.drop(t);
    const inside = (t) => Math.abs(t.x - ax) < R.w / 2 && Math.abs(t.z - az) < R.d / 2, want = [];
    for (const t of this.list) {
      const dx = t.x - cx, dz = t.z - cz, d = Math.hypot(dx, cy, dz);
      if (d > REACH || inside(t) || this.tiles.has(t.id) || this.failed.get(t.id)?.at > performance.now()) continue;
      want.push([d + (dx * fx + dz * fz < -800 ? 6000 : 0), t]); // what is behind the camera can wait
    }
    for (const t of this.tiles.values()) { // close by: the real shapes; far off: back to blocks
      if (!t.ready || inside(t) || !this.back.O.shapes.has(t.id) || t.asked === true || t.asked > performance.now()) continue;
      const d = Math.hypot(Math.max(0, Math.abs(t.x - cx) - 500), cy, Math.max(0, Math.abs(t.z - cz) - 500));
      if (t.real ? d > CLOSE * 1.6 : d < CLOSE) want.push([d + (t.real ? 9000 : 1500), t, !t.real]);
    }
    want.sort((a, b) => a[0] - b[0]);
    for (const [, t, shapes] of want) {
      const w = this.workers.reduce((a, b) => (b.jobs < a.jobs ? b : a));
      if (w.jobs >= 2) break;
      w.jobs++; this.busy++;
      if (t.ready) t.asked = true; else this.tiles.set(t.id, { ...t, ready: false });
      w.postMessage({ id: t.id, shapes: !!shapes, only: !!t.ready, version: map.version });
    }
    this.waiting = want.length; this.back.cull(cy);
    for (const t of this.tiles.values()) {
      if (!t.ready) continue;
      const show = !inside(t), d = Math.max(0, Math.hypot(t.x - cx, cy, t.z - cz) - 700);
      t.land.visible = show;
      if (t.quay) t.quay.visible = show && d < 6000;
      const s = this.grids[d < 2500 ? 0 : d < 5500 ? 1 : 2];
      if (t.land.geometry.index !== s) t.land.geometry.setIndex(s);
      let a = 0, b = t.sizes.length;
      while (a < b) { const m = (a + b) >> 1; if (t.sizes[m] >= d * FAINT) a = m + 1; else b = m; }
      t.walls.visible = show && a > 0;
      if (a) t.walls.geometry.setDrawRange(0, t.ends[a - 1]);
    }
  }
  height(E, N) { // null where no tile is loaded
    const t = this.tiles.get(`${Math.floor(E / 1000)}_${Math.floor(N / 1000)}`);
    if (!t?.ready) return null;
    const c = Math.round((((E % 1000) + 1000) % 1000) / 10), r = Math.round((1000 - (((N % 1000) + 1000) % 1000)) / 10);
    return t.y[(r * 101 + c) * 4 + 1] / 10;
  }
}

const SUN = new THREE.Vector3(1600, 2600, 1500).normalize();
const waterFS = (first, alpha) => `uniform float uTime; uniform vec3 uSun; uniform sampler2D uCoast; uniform float uWaveOn; uniform vec2 uHome; varying vec3 vP,vG; varying float vH;
  uniform vec4 uPits[16]; uniform vec4 uCuts[8]; uniform vec2 uCutR[8]; uniform sampler2D uCover;
  bool inPit(){ // the sea does not show in a crater, unless it stands higher than the ground around it
    bool hit=false; for(int i=0;i<16&&uPits[i].z>0.;i++) if(vP.y<uPits[i].w&&distance(vP.xz,uPits[i].xy)<uPits[i].z*1.15) hit=true;
    for(int i=0;i<8&&uCutR[i].x>0.;i++){ vec2 b=uCuts[i].zw-uCuts[i].xy, q=vP.xz-uCuts[i].xy; if(vP.y<uCutR[i].y&&distance(q,b*clamp(dot(q,b)/max(dot(b,b),1.),0.,1.))<uCutR[i].x*1.2) hit=true; }
    return hit&&texture2D(uCover,(vP.xz-uHome+vec2(32000.,24000.))/vec2(64000.,48000.)).g>.5; }
  void main(){ ${first}
    vec2 p=mod(vP.xz,62831.853); float t=uTime, dist=distance(cameraPosition,vP), far=1./(1.+dist*dist*.0000008);
    vec2 w=vec2(cos(p.x*.11+t*1.3+sin(p.y*.07))+.6*cos(p.x*.23-p.y*.19+t*2.1), cos(p.y*.13-t*1.1+sin(p.x*.06))+.6*cos(p.y*.27+p.x*.17-t*1.8));
    float big=max(1.,vG.z/12.); vec2 slope=vG.xy*14./max(1.,length(vG.xy)*11.); // a tsunami is shaded steeper than it is, but not a huge one
    vec3 n=normalize(vec3(w.x*.035*far-slope.x,1.,w.y*.035*far-slope.y));
    vec3 v=normalize(cameraPosition-vP);
    float fr=pow(1.-max(dot(n,v),0.),4.), sp=pow(max(dot(reflect(-uSun,n),v),0.),90.);
    float k=1.-exp(-vD*.45);
    vec3 c=mix(vec3(.33,.50,.55),vec3(.05,.22,.34),k);
    float steep=length(vG.xy)/big, lace=.5+.25*sin(p.x*.09+w.y*1.7+t*.7)+.25*sin(p.y*.11-w.x*1.9);
    c=mix(c,vec3(.20,.50,.56),clamp(vG.z*.11,0.,.75)); c*=1.-clamp(-vG.z*.12,0.,.45);
    c=mix(c,vec3(.45,.57,.66),fr*.6)+sp*.35;
    c=mix(c,vec3(.90,.94,.95),smoothstep(.012,.040,steep*step(0.,vG.z)*(.5+lace))*.85);
    c=mix(c,vec3(.80,.88,.90),(1.-smoothstep(.02,.35,vD))*.45);
    c=mix(c,vec3(.423,.485,.533),smoothstep(16000.,110000.,dist));
    gl_FragColor=vec4(c,${alpha});
    #include <colorspace_fragment>
  }`;

export function gridGeometry(R, y) {
  const { nx, ny, cell } = R, pos = new Float32Array(nx * ny * 3), idx = new Uint32Array((nx - 1) * (ny - 1) * 6);
  for (let r = 0, i = 0; r < ny; r++) for (let c = 0; c < nx; c++, i++) {
    pos[i * 3] = (c + 0.5) * cell - R.w / 2; pos[i * 3 + 1] = y ? y[i] : 0; pos[i * 3 + 2] = (r + 0.5) * cell - R.d / 2;
  }
  // 16-cell tiles keep the GPU vertex cache warm; all-sea tiles are flat, so two triangles do
  const T = 16;
  let k = 0;
  const quad = (r, c, h, w) => {
    const a = r * nx + c, b = a + h * nx;
    idx[k++] = a; idx[k++] = b; idx[k++] = a + w; idx[k++] = a + w; idx[k++] = b; idx[k++] = b + w;
  };
  for (let r = 0; r < ny - 1; r += T) for (let c = 0; c < nx - 1; c += T) {
    const h = Math.min(T, ny - 1 - r), w = Math.min(T, nx - 1 - c);
    let sea = r > 0 && c > 0 && r + h < ny - 1 && c + w < nx - 1; // edges stay fine for the block sides
    for (let y = r; sea && y <= r + h; y++) for (let x = c; x <= c + w; x++) if (!(R.flags[y * nx + x] & 1)) { sea = false; break; }
    if (sea) quad(r, c, h, w);
    else for (let y = r; y < r + h; y++) for (let x = c; x < c + w; x++) quad(y, x, 1, 1);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  g.setIndex(new THREE.BufferAttribute(idx.slice(0, k), 1));
  return g;
}

const quad = (a, i) => { const p = a.slice(i, i + 3), q = a.slice(i + 3, i + 6), c = [p[0], -4, p[2]], d = [q[0], -4, q[2]]; return [...p, ...c, ...q, ...q, ...c, ...d]; };
export class Terrain {
  constructor(R) {
    this.R = R; this.y = R.shape.slice(); // the land carries on a little into the sea; the shader cuts it off along the coast
    const g = (this.geo = gridGeometry(R, this.y));
    g.setAttribute("normal", new THREE.BufferAttribute(new Float32Array(this.y.length * 3), 3));
    g.setAttribute("dug", new THREE.BufferAttribute(new Float32Array(this.y.length), 1));
    this.normals(0, R.ny);
    const mat = new THREE.MeshLambertMaterial({ color: 0xffffff });
    const smooth = { magFilter: THREE.LinearFilter, minFilter: THREE.LinearMipmapLinearFilter, generateMipmaps: true, anisotropy: 4, needsUpdate: true };
    const bumps = (this.bumps = new THREE.DataTexture(relief(R.shape.map((v) => v * 10), R.nx, R.ny), R.nx, R.ny));
    this.coast = new THREE.DataTexture(R.coast, ROAD_PIXELS * 4, ROAD_PIXELS * 3, THREE.RedFormat);
    Object.assign(bumps, smooth); Object.assign(this.coast, smooth);
    const P = ROAD_PIXELS, ways = (this.ways = new THREE.DataTexture(R.roads, P * 4, P * 3, THREE.RedFormat));
    Object.assign(ways, smooth);
    this.lakes = Object.assign(new THREE.DataTexture(R.lakes, P * 4, P * 3, THREE.RedFormat), smooth);
    mat.onBeforeCompile = (sh) => {
      share(sh); sh.uniforms.uWays = { value: ways }; sh.uniforms.uRelief = { value: bumps }; sh.uniforms.uCoast = { value: this.coast }; sh.uniforms.uLakes = { value: this.lakes };
      sh.vertexShader = sh.vertexShader
        .replace("#include <common>", `#include <common>\n attribute float dug; varying float vDug; varying vec3 vW; varying float vUp;${QUAKE_GLSL}`)
        .replace("#include <begin_vertex>", `#include <begin_vertex>
          vDug=dug; vW=position; vUp=normal.y; transformed.y+=quakeLift(position.xz);`);
      sh.fragmentShader = sh.fragmentShader
        .replace("#include <common>", `#include <common>
          varying float vDug; varying vec3 vW; varying float vUp; uniform sampler2D uWays,uRelief,uCoast,uLakes;
          ${ROAD_DECL} ${MARKS_DECL} ${LAND}`)
        .replace("#include <color_fragment>", `
          vec2 uv=vW.xz/vec2(4000.,3000.)+.5; if(texture2D(uCoast,uv).r<.502) discard;
          vec3 col=landColour(vW.y,vUp,texture2D(uRelief,uv).b*2.-1.,vW.xz-uHome,length(fwidth(vW.xz)));
          ${lake("texture2D(uLakes,uv).r")}
          ${road("texture2D(uWays,uv).r")}
          ${SCORCH}
          ${EARTH}
          diffuseColor.rgb=col;`)
        .replace("#include <opaque_fragment>", `
          ${MARKS}
          outgoingLight=o;
          #include <opaque_fragment>`);
    };
    this.mesh = new THREE.Mesh(g, mat);
    this.mesh.receiveShadow = this.mesh.castShadow = true;
    this.mesh.frustumCulled = false;
    this.group = new THREE.Group();
    const q = new THREE.BufferGeometry(); q.setAttribute("position", new THREE.Float32BufferAttribute(R.quay.flatMap((_, i, a) => (i % 6 ? [] : quad(a, i))), 3));
    this.quay = new THREE.Mesh(q, QUAY);
    this.group.add(this.mesh, this.skirt(), this.quay);
  }

  skirt() { // wall down from the edge, to close the seam
    const { R } = this, p = [], bottom = -25, ix = [];
    const edge = [];
    this.rim = [];
    const at = (r, c) => { this.rim.push(r * R.nx + c); edge.push([(c + 0.5) * R.cell - R.w / 2, R.ground[r * R.nx + c], (r + 0.5) * R.cell - R.d / 2]); };
    for (let c = 0; c < R.nx; c++) at(0, c);
    for (let r = 0; r < R.ny; r++) at(r, R.nx - 1);
    for (let c = R.nx - 1; c >= 0; c--) at(R.ny - 1, c);
    for (let r = R.ny - 1; r >= 0; r--) at(r, 0);
    edge.forEach(([x, y, z], i) => {
      p.push(x, y, z, x, bottom, z);
      if (i) { const a = i * 2; ix.push(a - 2, a - 1, a, a, a - 1, a + 1); }
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(p, 3)); g.setIndex(ix); this.hem = g;
    return new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: 0x97a48f, side: THREE.DoubleSide }));
  }

  normals(r0, r1) {
    const { nx, ny, cell } = this.R, y = this.y, N = this.geo.attributes.normal;
    for (let r = Math.max(0, r0); r < Math.min(ny, r1); r++) for (let c = 0; c < nx; c++) {
      const i = r * nx + c;
      const a = (y[i - (c ? 1 : 0)] - y[i + (c < nx - 1 ? 1 : 0)]) / (2 * cell), b = (y[i - (r ? nx : 0)] - y[i + (r < ny - 1 ? nx : 0)]) / (2 * cell);
      const l = 1 / Math.hypot(a, 1, b);
      N.array[i * 3] = a * l; N.array[i * 3 + 1] = l; N.array[i * 3 + 2] = b * l;
    }
    N.needsUpdate = true;
  }

  crater(p) {
    const { nx, ny, cell, w, d, flags } = this.R, P = this.geo.attributes.position, f = pitShape(p, true), [x0, z0, x1, z1] = pitBox(p), trench = p.x1 !== undefined;
    const R0 = Math.max(0, Math.floor((z0 + d / 2) / cell)), R1 = Math.min(ny - 1, Math.floor((z1 + d / 2) / cell)), C0 = Math.max(0, Math.floor((x0 + w / 2) / cell)), C1 = Math.min(nx - 1, Math.floor((x1 + w / 2) / cell));
    if (R0 > R1 || C0 > C1) return;
    for (let r = R0; r <= R1; r++) for (let c = C0; c <= C1; c++) {
      const i = r * nx + c;
      if (flags[i] & 1) continue;
      const dy = f((c + 0.5) * cell - w / 2, (r + 0.5) * cell - d / 2);
      this.y[i] = trench ? Math.min(this.y[i], this.R.shape[i] + dy) : this.y[i] + dy; P.array[i * 3 + 1] = this.y[i];
    }
    P.needsUpdate = true;
    this.mark();
    this.normals(R0 - 1, R1 + 2);
  }
  mark() { const D = this.geo.attributes.dug; for (let i = 0; i < this.y.length; i++) D.array[i] = this.R.shape[i] - this.y[i]; D.needsUpdate = true; // for the colour
    const h = this.hem.attributes.position; // and the wall along the edge follows
    this.rim.forEach((i, k) => { const y = this.R.ground[i] - Math.max(0, D.array[i]); h.array[k * 6 + 1] = y; h.array[k * 6 + 4] = Math.min(-25, y - 10); }); h.needsUpdate = true;
  }

  reset() {
    this.y.set(this.R.shape);
    const P = this.geo.attributes.position;
    for (let i = 0; i < this.y.length; i++) P.array[i * 3 + 1] = this.y[i];
    P.needsUpdate = true; this.mark(); this.normals(0, this.R.ny);
  }

  height(x, z) {
    const { nx, ny, cell, w, d } = this.R;
    const c = Math.floor((x + w / 2) / cell), r = Math.floor((z + d / 2) / cell);
    return c < 0 || r < 0 || c >= nx || r >= ny ? null : this.R.flags[r * nx + c] & 1 ? -8 : this.y[r * nx + c];
  }
  solid() { return this.y.map((v, i) => (this.R.flags[i] & 1 ? -8 : v)); } // without the part that is only for drawing
  dispose() { this.geo.dispose(); this.ways.dispose(); this.lakes.dispose(); this.bumps.dispose(); this.coast.dispose(); this.quay.geometry.dispose(); }
}

// Smallest rectangle around a footprint, along one of its edges: x, z, base, height, width, depth, angle
function orientedBox(ring, base, h) {
  let best;
  for (let k = 0; k < ring.length; k++) {
    const p = ring[k], q = ring[(k + 1) % ring.length], l = Math.hypot(q.x - p.x, q.y - p.y);
    if (l < 1 && best) continue;
    const c = l ? (q.x - p.x) / l : 1, s = l ? (q.y - p.y) / l : 0;
    let u0 = 1e9, u1 = -1e9, v0 = 1e9, v1 = -1e9;
    for (const o of ring) { const u = o.x * c + o.y * s, v = o.y * c - o.x * s; u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v); }
    const w = u1 - u0, d = v1 - v0, mu = (u0 + u1) / 2, mv = (v0 + v1) / 2;
    if (!best || w * d < best[4] * best[5]) best = [mu * c - mv * s, mu * s + mv * c, base, h, w, d, Math.atan2(-s, c)];
  }
  return best;
}

const TW = 128, TEXELS = 4; // per building: rest shape, sway+collapse+tint, tilt+drop+residual, road deck
export class Buildings {
  constructor(R, terrain) {
    this.R = R;
    const B = R.blds, n = (this.n = B.length);
    for (const k of ["cx", "cz", "base", "h", "hs", "ground", "rnd", "size"]) this[k] = new Float32Array(n);
    this.type = new Uint8Array(n); this.parent = new Int32Array(n); this.names = B.map((b) => b.n);
    this.level = new Uint8Array(n); this.wet = new Float32Array(n);
    this.p = new Float32Array(n); this.pv = new Float32Array(n); this.wait = new Float32Array(n);
    this.resid = new Float32Array(n).fill(1); this.tiltX = new Float32Array(n); this.tiltZ = new Float32Array(n);
    this.gone = new Uint8Array(n); this.box = new Float32Array(n * 7); this.push = Array(n);
    this.kids = Array.from({ length: n }, () => []);
    this.tex = new THREE.DataTexture(new Float32Array(TW * Math.ceil((n * TEXELS) / TW) * 4), TW, Math.ceil((n * TEXELS) / TW), THREE.RGBAFormat, THREE.FloatType);
    let seed = 12345;
    const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const pos = [], id = [], parts = Array.from({ length: 12 }, () => ({ real: [], plain: [] }));
    let v = 0;
    B.forEach((b, i) => {
      const rings = b.r.map((q) => { const o = []; for (let k = 0; k < q.length; k += 2) o.push(new THREE.Vector2(q[k] / 10 - R.w / 2, q[k + 1] / 10 - R.d / 2)); return o; });
      let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9;
      for (const p of rings[0]) { x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); z0 = Math.min(z0, p.y); z1 = Math.max(z1, p.y); }
      this.cx[i] = (x0 + x1) / 2; this.cz[i] = (z0 + z1) / 2; this.size[i] = Math.hypot(x1 - x0, z1 - z0) / 2;
      this.base[i] = b.b; this.h[i] = Math.max(2, b.h); this.type[i] = b.t; this.parent[i] = b.p;
      this.rnd[i] = Math.max(-2.5, Math.min(2.5, Math.sqrt(-2 * Math.log(rand() + 1e-9)) * Math.cos(6.283 * rand())));
      if (b.d) this.tex.image.data[(i * TEXELS + 3) * 4] = 1; // carries a road
      if (b.p >= 0) this.kids[b.p].push(i);
      this.ground[i] = b.p >= 0 ? this.base[b.p] : b.b;
      this.hs[i] = Math.max(3, this.h[i] + this.base[i] - this.ground[i]);
      this.box.set(orientedBox(rings[0], b.b, this.h[i]), i * 7);
      const { real, plain } = parts[b.tile], idx = [];
      if (b.f) { // its real shape, for when the camera is near
        const s = v - b.first, q = b.v;
        for (let k = 0; k < q.length; k += 4) { pos.push((q[k] + b.x) / 10 - R.w / 2, q[k + 2] / 10, (q[k + 1] + b.y) / 10 - R.d / 2); id.push(i); v++; }
        for (const k of b.f) real.push(s + k);
        if (b.t === BRIDGE) { for (const k of b.f) plain.push(s + k); return; } // no plain block: it would be a wall
      }
      const lo = b.p >= 0 ? b.b - 0.5 : b.b - 4, hi = b.b + this.h[i], first = v;
      for (const ring of rings) {
        const s = v, m = ring.length;
        for (const p of ring) { pos.push(p.x, lo, p.y, p.x, hi, p.y); id.push(i, i); v += 2; }
        for (let k = 0; k < m; k++) { const a = s + k * 2, c = s + ((k + 1) % m) * 2; idx.push(a, c, a + 1, a + 1, c, c + 1); }
      }
      for (const f of THREE.ShapeUtils.triangulateShape(rings[0], rings.slice(1))) idx.push(...f.map((k) => first + k * 2 + 1));
      for (const k of idx) { plain.push(k); if (!b.f) real.push(k); }
    });
    this.cells();
    const aPos = new THREE.Float32BufferAttribute(pos, 3), aId = new THREE.Float32BufferAttribute(id, 1);
    const uni = { uState: { value: this.tex } };
    const vs = (sh) => {
      share(sh); Object.assign(sh.uniforms, uni);
      sh.vertexShader = sh.vertexShader.replace("#include <common>", `#include <common>
        attribute float bid; uniform highp sampler2D uState; varying vec3 vInfo; ${QUAKE_GLSL}
        float hsh(vec3 p){return fract(sin(dot(p,vec3(12.99,78.23,37.72)))*43758.5453);}
        vec4 st(int k){int i=int(bid+.5)*${TEXELS}+k; return texelFetch(uState,ivec2(i%${TW},i/${TW}),0);}`)
        .replace("#include <begin_vertex>", `
        vec4 a=st(0), b=st(1), c=st(2), dk=st(3);
        vec3 transformed=position;
        float y0=position.y-a.z, f=clamp(y0/a.w,0.,1.), p=b.z;
        float j=hsh(position), j2=hsh(position.zyx+3.1);
        float yy=y0*mix(1.,c.w*(1.+(j-.5)*1.1*step(c.w,.35)),p);
        vec2 rel=position.xz-a.xy;
        rel+=(vec2(j,j2)-.5)*p*step(c.w,.35)*min(a.w*.22,16.)*(1.-.5*f);
        float ang=length(c.xy);
        if(ang>1e-4){ vec2 d=c.xy/ang; float al=dot(rel,d), s=sin(ang), k=cos(ang);
          rel+=d*(al*k+max(yy,0.)*s-al); yy=yy*k-al*s*f; }
        rel+=b.xy*pow(f,1.4)*(1.-p);
        transformed=vec3(a.x+rel.x,a.z+yy+c.z+quakeLift(a.xy),a.y+rel.y);
        if(a.w<=0.) transformed=vec3(0.,-900.,0.); // replaced by physics blocks
        vInfo=vec3(b.w,f,dk.x>.5?2.:fract(bid*.6180339));`);
    };
    const mat = new THREE.MeshLambertMaterial({ color: 0xffffff, side: THREE.DoubleSide, flatShading: true });
    mat.onBeforeCompile = (sh) => {
      vs(sh);
      sh.fragmentShader = sh.fragmentShader.replace("#include <common>", `#include <common>
        varying vec3 vInfo;`).replace("#include <color_fragment>", WALL_COLOUR);
    };
    const depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, side: THREE.DoubleSide });
    depth.onBeforeCompile = vs;
    // one mesh per map tile, with the real shapes for close by and plain blocks for far away
    this.mesh = new THREE.Group(); this.mat = mat; this.depth = depth; this.chunks = [];
    parts.forEach(({ real, plain }, k) => {
      if (!real.length) return;
      const g = new THREE.BufferGeometry(), at = new THREE.Vector3((k % 4) * 1000 - 1500, 150, ((k / 4) | 0) * 1000 - 1000);
      g.setAttribute("position", aPos); g.setAttribute("bid", aId);
      const c = { at, mesh: new THREE.Mesh(g, mat), real: new THREE.BufferAttribute(Uint32Array.from(real), 1), plain: new THREE.BufferAttribute(Uint32Array.from(plain), 1) };
      g.setIndex(c.real);
      g.boundingSphere = new THREE.Sphere(at, 1100); // with room for sway and buildings across the edge
      c.mesh.customDepthMaterial = depth;
      c.mesh.castShadow = c.mesh.receiveShadow = true;
      c.mesh.renderOrder = -1; // before the ground, so hidden ground is never shaded
      this.mesh.add(c.mesh); this.chunks.push(c);
    });
    this.sx = new Float32Array(n); this.sz = new Float32Array(n);
    this.moving = false;
    this.write();
  }

  detail(camera) { // true if something changed
    let changed = false;
    for (const { at, mesh, real, plain } of this.chunks) {
      const p = camera.position, dx = Math.max(0, Math.abs(p.x - at.x) - 500), dz = Math.max(0, Math.abs(p.z - at.z) - 500);
      const d = Math.hypot(dx, p.y, dz), now = mesh.geometry.index === real, want = d < (now ? CLOSE * 1.15 : CLOSE) ? real : plain;
      if (mesh.geometry.index !== want) { mesh.geometry.setIndex(want); changed = true; }
    }
    return changed;
  }

  cells() { // which building covers each 5 m cell (for picking and for flood depth)
    const { R } = this, { nx, ny, cell, w, d } = R;
    this.top = new Float32Array(nx * ny).fill(-99); this.owner = new Int32Array(nx * ny).fill(-1);
    this.shore = [];
    R.blds.forEach((b, i) => {
      if (b.t === BRIDGE) { this.shore.push([]); return; } // the ground below stays open
      const q = b.r[0], m = q.length, list = new Set();
      let x0 = 1e9, x1 = 0, y0 = 1e9, y1 = 0;
      for (let k = 0; k < m; k += 2) { x0 = Math.min(x0, q[k]); x1 = Math.max(x1, q[k]); y0 = Math.min(y0, q[k + 1]); y1 = Math.max(y1, q[k + 1]); }
      const s = cell * 10, hi = b.b + b.h;
      for (let r = Math.max(0, (y0 / s) | 0); r <= Math.min(ny - 1, (y1 / s) | 0); r++)
        for (let c = Math.max(0, (x0 / s) | 0); c <= Math.min(nx - 1, (x1 / s) | 0); c++) {
          const x = (c + 0.5) * s, y = (r + 0.5) * s;
          let inside = false;
          for (let k = 0, l = m - 2; k < m; l = k, k += 2)
            if (q[k + 1] > y !== q[l + 1] > y && x < ((q[l] - q[k]) * (y - q[k + 1])) / (q[l + 1] - q[k + 1]) + q[k]) inside = !inside;
          const j = r * nx + c;
          if (inside && hi > this.top[j]) { this.top[j] = hi; this.owner[j] = i; }
          if (b.p < 0) list.add(j); // bounding cells: enough to find the water next to the walls
        }
      this.shore.push(Int32Array.from(list));
    });
  }

  // Set damage 0..4; direction is the way it should lean or fall.
  hit(i, level, dx = 0, dz = 0, delay = 0, push = null) {
    if (level <= this.level[i]) return;
    this.level[i] = level; this.push[i] = push; // what pushed it, for the physics
    const r = Math.random(), l = Math.hypot(dx, dz) || 1, a = Math.random() * 6.283;
    if (!dx && !dz) { dx = Math.cos(a); dz = Math.sin(a); }
    let lean = 0;
    if (level === 4) { this.resid[i] = 0.08 + 0.12 * r; lean = this.h[i] > this.size[i] * 5 ? 0.25 + 0.45 * r : 0.12 * r; }
    else if (level === 3) { this.resid[i] = 0.72 + 0.25 * r; lean = 0.03 + 0.07 * r; }
    else if (level === 2) lean = 0.012 * r;
    if (this.type[i] === BRIDGE) { lean *= 0.06; if (level === 4) this.resid[i] = 0.03; } // long: a small tilt is plenty; the deck drops flat
    this.tiltX[i] = (dx / l) * lean; this.tiltZ[i] = (dz / l) * lean;
    // worse damage later: fall again from the start
    if (this.p[i] >= 1 || this.p[i] === 0) { this.p[i] = 0; this.pv[i] = 0; this.wait[i] = delay; }
    this.moving = true;
    if (level === 4) for (const k of this.kids[i]) this.hit(k, 4, dx, dz, delay, push);
  }

  update(dt, onCollapse) {
    if (!this.moving) return false;
    let live = false;
    for (let i = 0; i < this.n; i++) {
      if (!this.level[i] || this.p[i] >= 1) continue;
      live = true;
      if ((this.wait[i] -= dt) > 0) continue;
      if (this.p[i] === 0 && this.level[i] >= 3) onCollapse?.(i);
      // falls under gravity, somewhat slowed by the structure
      const T = 0.8 + Math.sqrt((2 * this.h[i]) / 9.81) * 1.25;
      this.pv[i] += (2 * dt) / (T * T);
      this.p[i] = Math.min(1, this.p[i] + this.pv[i] * dt + 0.02 * dt);
    }
    this.moving = live;
    return true;
  }

  write() {
    const D = this.tex.image.data;
    for (let i = 0; i < this.n; i++) {
      let k = i * TEXELS * 4;
      const p = this.p[i], q = this.parent[i];
      D[k] = this.cx[i]; D[k + 1] = this.cz[i]; D[k + 2] = this.base[i]; D[k + 3] = this.gone[i] ? 0 : this.h[i];
      D[k + 4] = this.sx[i]; D[k + 5] = this.sz[i]; D[k + 6] = p;
      D[k + 7] = this.level[i] ? this.level[i] * Math.min(1, p * 3) : -this.wet[i];
      D[k + 8] = this.tiltX[i] * p; D[k + 9] = this.tiltZ[i] * p;
      D[k + 10] = q >= 0 ? -this.h[q] * (1 - this.resid[q]) * this.p[q] : 0; D[k + 11] = this.resid[i];
    }
    this.tex.needsUpdate = true;
  }

  // A moment of the recording: whether it stands, sway (2), fall, colour, tilt (2), drop, what is left; each for all buildings
  show(a) {
    const D = this.tex.image.data, n = this.n;
    for (let i = 0; i < n; i++) { D[i * 16 + 3] = a[i] ? this.h[i] : 0; for (let k = 1; k < 9; k++) D[i * 16 + 3 + k] = a[k * n + i]; }
    this.tex.needsUpdate = true;
  }

  inside(i, x, z) { // is this point within the footprint?
    const q = this.R.blds[i].r[0], X = (x + this.R.w / 2) * 10, Y = (z + this.R.d / 2) * 10;
    let hit = false;
    for (let k = 0, l = q.length - 2; k < q.length; l = k, k += 2)
      if (q[k + 1] > Y !== q[l + 1] > Y && X < ((q[l] - q[k]) * (Y - q[k + 1])) / (q[l + 1] - q[k + 1]) + q[k]) hit = !hit;
    return hit;
  }

  soak(surface, ground) { // flood depth against each building's walls; returns how many are wet
    let count = 0;
    for (let i = 0; i < this.n; i++) {
      let d = 0;
      if (this.parent[i] >= 0) { const q = this.parent[i]; d = Math.max(0, this.wet[q] - (this.base[i] - this.base[q])); }
      else for (const j of this.shore[i]) if (!(this.R.flags[j] & 3)) d = Math.max(d, surface[j] - ground[j]);
      this.wet[i] = d > 0.3 ? d : 0;
      if (d > 0.3 && this.parent[i] < 0) count++;
    }
    return count;
  }

  reset() {
    for (const k of ["level", "wet", "p", "pv", "wait", "tiltX", "tiltZ", "sx", "sz", "gone"]) this[k].fill(0);
    this.resid.fill(1); this.moving = false; this.write();
  }
  dispose() { for (const c of this.chunks) c.mesh.geometry.dispose(); this.tex.dispose(); this.mat.dispose(); this.depth.dispose(); }
}

export class Water {
  constructor(R, terrain) {
    this.tex = new THREE.DataTexture(new Float32Array(R.nx * R.ny), R.nx, R.ny, THREE.RedFormat, THREE.FloatType);
    this.bed = new THREE.DataTexture(R.ground.slice(), R.nx, R.ny, THREE.RedFormat, THREE.FloatType);
    this.bed.needsUpdate = true;
    this.geo = new THREE.BufferGeometry();
    this.geo.setAttribute("position", terrain.geo.attributes.position); // share the grid
    this.geo.setIndex(terrain.geo.index);
    this.uni = { uS: { value: this.tex }, uB: { value: this.bed }, uTime: { value: 0 }, uSun: { value: SUN }, uCoast: { value: terrain.coast }, uWave: U.uWave, uWaveOn: U.uWaveOn, uHome: U.uHome };
    this.mesh = new THREE.Mesh(this.geo, new THREE.ShaderMaterial({
      uniforms: this.uni, transparent: true,
      vertexShader: `${WAVE_GLSL} uniform highp sampler2D uS,uB; varying vec3 vP,vG; varying float vH;
        void main(){ ivec2 q=ivec2(gl_VertexID%${R.nx},gl_VertexID/${R.nx});
          float s=texelFetch(uS,q,0).r; vH=s-texelFetch(uB,q,0).r;
          vP=vec3(position.x,s,position.z); vG=waveAt(vP.xz);
          gl_Position=projectionMatrix*viewMatrix*vec4(vP,1.); }`,
      fragmentShader: waterFS("float vD=texture2D(uCoast,vP.xz/vec2(4000.,3000.)+.5).r<.502?max(vH,3.):vH; if(vD<.02) discard;", "mix(mix(.55,.9,k),1.,smoothstep(6.,8.,vD))*smoothstep(.02,.12,vD)"),
    }));
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1;
  }
  dig(ground) { this.bed.image.data.set(ground); this.bed.needsUpdate = true; }
  set(surface) { this.tex.image.data = surface; this.tex.needsUpdate = true; }
  dispose() { this.tex.dispose(); this.bed.dispose(); this.mesh.material.dispose(); }
}
