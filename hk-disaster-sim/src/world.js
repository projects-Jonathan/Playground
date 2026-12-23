import * as THREE from "three";

export const U = { // shared by the terrain and building shaders
  uTarget: { value: new THREE.Vector4(0, 0, 200, 1) }, // x, z, radius, visible
  uRings: { value: new THREE.Vector3(0, 0, 0) },       // blast damage preview radii
  uShock: { value: new THREE.Vector4(0, 0, 0, 0) },    // x, z, radius, strength
  uScorch: { value: new THREE.Vector3(0, 0, 0) },      // x, z, radius
  uQuake: { value: new THREE.Vector4(0, 0, 0, 0) },    // x, z, time, amplitude (m, exaggerated)
};
const QUAKE_GLSL = `
  uniform vec4 uQuake;
  float quakeLift(vec2 p){
    if(uQuake.w<=0.) return 0.;
    float d=distance(p,uQuake.xy);
    return uQuake.w*(sin(d*.021-uQuake.z*9.)+.5*sin(p.x*.034+uQuake.z*13.)+.4*sin(p.y*.029-uQuake.z*11.));
  }`;
const share = (sh) => Object.assign(sh.uniforms, U);

const DATA = new URL("../data/", import.meta.url).href;
async function unzip(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  return new Response(r.body.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
}

export async function loadOverview() {
  const [index, buf] = await Promise.all([fetch(`${DATA}index.json`).then((r) => r.json()), unzip(`${DATA}overview.bin`)]);
  const nx = 800, ny = 600, n = nx * ny, dm = new Int16Array(buf, 0, n), ground = new Float32Array(n), flags = new Uint8Array(n);
  for (let i = 0; i < n; i++) { ground[i] = dm[i] / 10; flags[i] = dm[i] < 0 ? 1 : 0; }
  return { nx, ny, cell: 80, w: 64000, d: 48000, west: 800000, south: 800000, ground, flags, tall: new Float32Array(buf, n * 2), tiles: new Set(index.tiles), buildings: index.buildings };
}

// The detailed area: 4 x 3 km, put together from 1 km tiles. Corner in HK1980 Grid metres.
export async function loadArea(west, south, tiles) {
  const nx = 800, ny = 600, cell = 5, n = nx * ny, T = 200;
  const ground = new Float32Array(n).fill(-8), flags = new Uint8Array(n).fill(1), blds = [];
  const jobs = [];
  for (let j = 0; j < 3; j++) for (let i = 0; i < 4; i++) {
    const id = `${west / 1000 + i}_${south / 1000 + 2 - j}`;
    if (tiles.has(id)) jobs.push(unzip(`${DATA}tiles/${id}.tile`).then((b) => [i, j, b]));
  }
  for (const [i, j, buf] of await Promise.all(jobs)) {
    const len = new Uint32Array(buf, 0, 1)[0], list = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, len)));
    const dm = new Int16Array(buf, 4 + len, T * T), fl = new Uint8Array(buf, 4 + len + T * T * 2, T * T), first = blds.length;
    for (let r = 0; r < T; r++) for (let c = 0; c < T; c++) { const k = (j * T + r) * nx + i * T + c; ground[k] = dm[r * T + c] / 10; flags[k] = fl[r * T + c]; }
    for (const b of list) {
      for (const q of b.r) { // undo delta coding; decimetres from the area's north-west corner
        let x = i * 10000, y = j * 10000;
        for (let k = 0; k < q.length; k += 2) { x = q[k] += x; y = q[k + 1] += y; }
      }
      b.p = b.p === undefined ? -1 : b.p + first; b.n ??= "";
      blds.push(b);
    }
  }
  return { west, south, nx, ny, cell, ground, flags, blds, w: nx * cell, d: ny * cell };
}

const WIN = "abs(P.x)<1997.&&abs(P.y)<1497."; // inside the detailed area
// Everything beyond the detailed area: all of Hong Kong on an 80 m grid, tall buildings, open sea.
export class Backdrop {
  constructor(O) {
    this.O = O;
    const g = gridGeometry(O, O.ground);
    g.computeVertexNormals();
    const mat = new THREE.MeshLambertMaterial({ side: THREE.DoubleSide }); // underside closes gaps at the seam
    mat.onBeforeCompile = (sh) => {
      sh.vertexShader = sh.vertexShader.replace("#include <common>", "#include <common>\n varying vec3 vW; varying float vUp;")
        .replace("#include <begin_vertex>", "#include <begin_vertex>\n vW=(modelMatrix*vec4(position,1.)).xyz; vUp=normal.y;");
      sh.fragmentShader = sh.fragmentShader.replace("#include <common>", "#include <common>\n varying vec3 vW; varying float vUp;")
        .replace("#include <color_fragment>", `vec2 P=vW.xz; if(${WIN}) discard;
          float hill=smoothstep(14.,70.,vW.y)*.75+smoothstep(.96,.8,vUp)*.35;
          diffuseColor.rgb=mix(vec3(.50,.51,.52),vec3(.27,.35,.27),clamp(hill,0.,1.));`)
        .replace("#include <opaque_fragment>", "if(!gl_FrontFacing) outgoingLight=diffuseColor.rgb*.95;\n#include <opaque_fragment>");
    };
    const land = new THREE.Mesh(g, mat);
    const n = O.tall.length / 7, box = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
    const bm = new THREE.MeshLambertMaterial({ color: new THREE.Color().setRGB(0.6, 0.6, 0.6) });
    bm.onBeforeCompile = (sh) => {
      sh.vertexShader = sh.vertexShader.replace("#include <begin_vertex>", `#include <begin_vertex>
        vec2 P=(modelMatrix*vec4(instanceMatrix[3].xyz,1.)).xz; if(${WIN}) transformed*=0.;`);
    };
    const far = new THREE.InstancedMesh(box, bm, n), m = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0);
    for (let i = 0; i < n; i++) {
      const [x, z, b, h, w, d, a] = O.tall.subarray(i * 7, i * 7 + 7);
      far.setMatrixAt(i, m.compose(new THREE.Vector3(x - 32000, b - 4, z - 24000), q.setFromAxisAngle(up, a), new THREE.Vector3(w, h + 4, d)));
    }
    this.seaUni = { uTime: { value: 0 }, uSun: { value: SUN } };
    this.sea = new THREE.Mesh(new THREE.PlaneGeometry(160000, 160000).rotateX(-Math.PI / 2), new THREE.ShaderMaterial({
      uniforms: this.seaUni,
      vertexShader: "varying vec3 vP; varying float vD; void main(){ vec4 w=modelMatrix*vec4(position,1.); vP=w.xyz; vD=9.; gl_Position=projectionMatrix*viewMatrix*w; }",
      fragmentShader: waterFS(`vec2 P=vP.xz; if(${WIN}) discard;`, "1."),
    }));
    far.frustumCulled = land.frustumCulled = this.sea.frustumCulled = false;
    far.renderOrder = -1;
    this.moving = new THREE.Group();
    this.moving.add(land, far);
    this.group = new THREE.Group();
    this.group.add(this.moving, this.sea);
  }
  place(R) { this.moving.position.set(832000 - R.west - R.w / 2, 0, R.south + R.d / 2 - 824000); }
  smooth(E, N) { // height between grid points, as drawn
    const x = Math.min(798.99, Math.max(0, (E - 800000) / 80 - 0.5)), y = Math.min(598.99, Math.max(0, (848000 - N) / 80 - 0.5));
    const c = x | 0, r = y | 0, u = x - c, v = y - r, g = this.O.ground, i = r * 800 + c;
    return (g[i] * (1 - u) + g[i + 1] * u) * (1 - v) + (g[i + 800] * (1 - u) + g[i + 801] * u) * v;
  }
  height(E, N) {
    const c = Math.floor((E - 800000) / 80), r = Math.floor((848000 - N) / 80);
    return c < 0 || r < 0 || c >= 800 || r >= 600 ? null : this.O.ground[r * 800 + c];
  }
}

const SUN = new THREE.Vector3(1600, 2600, 1500).normalize();
const waterFS = (first, alpha) => `uniform float uTime; uniform vec3 uSun; varying vec3 vP; varying float vD;
  void main(){ ${first}
    vec2 p=mod(vP.xz,62831.853); float t=uTime, dist=distance(cameraPosition,vP), far=1./(1.+dist*dist*.0000008);
    vec2 w=vec2(cos(p.x*.11+t*1.3+sin(p.y*.07))+.6*cos(p.x*.23-p.y*.19+t*2.1), cos(p.y*.13-t*1.1+sin(p.x*.06))+.6*cos(p.y*.27+p.x*.17-t*1.8));
    vec3 n=normalize(vec3(w.x*.035*far,1.,w.y*.035*far));
    vec3 v=normalize(cameraPosition-vP);
    float fr=pow(1.-max(dot(n,v),0.),4.), sp=pow(max(dot(reflect(-uSun,n),v),0.),90.);
    float k=1.-exp(-vD*.45);
    vec3 c=mix(vec3(.33,.50,.55),vec3(.05,.22,.34),k);
    c=mix(c,vec3(.45,.57,.66),fr*.6)+sp*.35;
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

export class Terrain {
  constructor(R, outside) { // outside(x, z): height of the far map, to close the seam
    this.R = R; this.outside = outside; this.y = R.ground.slice();
    const g = (this.geo = gridGeometry(R, this.y));
    g.setAttribute("normal", new THREE.BufferAttribute(new Float32Array(this.y.length * 3), 3));
    this.normals(0, R.ny);
    const mat = new THREE.MeshLambertMaterial({ color: 0xffffff });
    mat.onBeforeCompile = (sh) => {
      share(sh);
      sh.vertexShader = sh.vertexShader
        .replace("#include <common>", `#include <common>\n varying vec3 vW; varying float vUp;${QUAKE_GLSL}`)
        .replace("#include <begin_vertex>", `#include <begin_vertex>
          vW=position; vUp=normal.y; transformed.y+=quakeLift(position.xz);`);
      sh.fragmentShader = sh.fragmentShader
        .replace("#include <common>", `#include <common>
          varying vec3 vW; varying float vUp;
          uniform vec4 uTarget; uniform vec3 uRings; uniform vec4 uShock; uniform vec3 uScorch;
          float band(float d,float r,float w){return 1.-smoothstep(0.,w,abs(d-r));}`)
        .replace("#include <color_fragment>", `
          float hill=smoothstep(14.,70.,vW.y)*.75+smoothstep(.96,.8,vUp)*.35;
          vec3 col=mix(vec3(.50,.51,.52),vec3(.27,.35,.27),clamp(hill,0.,1.));
          col=mix(col,vec3(.30,.31,.28),smoothstep(1.5,-1.,vW.y));
          float ds=distance(vW.xz,uScorch.xy);
          col=mix(col,vec3(.07,.065,.06),(1.-smoothstep(uScorch.z*.4,uScorch.z+.01,ds))*.9*step(.1,uScorch.z));
          diffuseColor.rgb=col;`)
        .replace("#include <opaque_fragment>", `
          float d=distance(vW.xz,uTarget.xy), px=max(fwidth(d)*1.6,2.);
          vec3 o=outgoingLight;
          if(uTarget.w>0.){
            o=mix(o,vec3(1.,.42,.12),band(d,uTarget.z,px)*.95+step(d,uTarget.z)*.13);
            if(uRings.x>0.) o=mix(o,vec3(1.,.72,.2),band(d,uRings.x,px)*.8);
            if(uRings.y>0.) o=mix(o,vec3(1.,.92,.5),band(d,uRings.y,px)*.65);
          }
          float sd=distance(vW.xz,uShock.xy);
          o+=vec3(1.,.93,.8)*uShock.w*band(sd,uShock.z,40.);
          outgoingLight=o;
          #include <opaque_fragment>`);
    };
    this.mesh = new THREE.Mesh(g, mat);
    this.mesh.receiveShadow = this.mesh.castShadow = true;
    this.mesh.frustumCulled = false;
    this.group = new THREE.Group();
    this.group.add(this.mesh, this.skirt());
  }

  skirt() { // wall along the edge, up to whichever map is higher there
    const { R } = this, p = [], bottom = -25, ix = [];
    const edge = [];
    const at = (r, c) => edge.push([(c + 0.5) * R.cell - R.w / 2, this.y[r * R.nx + c], (r + 0.5) * R.cell - R.d / 2]);
    for (let c = 0; c < R.nx; c++) at(0, c);
    for (let r = 0; r < R.ny; r++) at(r, R.nx - 1);
    for (let c = R.nx - 1; c >= 0; c--) at(R.ny - 1, c);
    for (let r = R.ny - 1; r >= 0; r--) at(r, 0);
    edge.forEach(([x, y, z], i) => {
      p.push(x, Math.max(y, this.outside(x, z)), z, x, bottom, z);
      if (i) { const a = i * 2; ix.push(a - 2, a - 1, a, a, a - 1, a + 1); }
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(p, 3)); g.setIndex(ix);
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

  crater(x, z, radius) {
    const { nx, ny, cell, w, d } = this.R, P = this.geo.attributes.position;
    const c0 = (x + w / 2) / cell, r0 = (z + d / 2) / cell, k = Math.ceil((radius * 1.7) / cell);
    for (let r = Math.max(0, (r0 | 0) - k); r <= Math.min(ny - 1, (r0 | 0) + k); r++)
      for (let c = Math.max(0, (c0 | 0) - k); c <= Math.min(nx - 1, (c0 | 0) + k); c++) {
        const u = (Math.hypot(c + 0.5 - c0, r + 0.5 - r0) * cell) / radius, i = r * nx + c;
        const dy = u < 1 ? -0.28 * radius * (1 - u * u) + 0.06 * radius * u * u : u < 1.7 ? 0.06 * radius * (1 - (u - 1) / 0.7) : 0;
        this.y[i] += dy; P.array[i * 3 + 1] = this.y[i];
      }
    P.needsUpdate = true;
    this.normals((r0 | 0) - k - 1, (r0 | 0) + k + 2);
  }

  reset() {
    this.y.set(this.R.ground);
    const P = this.geo.attributes.position;
    for (let i = 0; i < this.y.length; i++) P.array[i * 3 + 1] = this.y[i];
    P.needsUpdate = true; this.normals(0, this.R.ny);
  }

  height(x, z) {
    const { nx, ny, cell, w, d } = this.R;
    const c = Math.floor((x + w / 2) / cell), r = Math.floor((z + d / 2) / cell);
    return c < 0 || r < 0 || c >= nx || r >= ny ? null : this.y[r * nx + c];
  }
  dispose() { this.geo.dispose(); }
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

const TW = 128, TEXELS = 4; // per building: rest shape, sway+collapse+tint, tilt+drop+residual, spare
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
    const pos = [], id = [], idx = [];
    let v = 0;
    B.forEach((b, i) => {
      const rings = b.r.map((q) => { const o = []; for (let k = 0; k < q.length; k += 2) o.push(new THREE.Vector2(q[k] / 10 - R.w / 2, q[k + 1] / 10 - R.d / 2)); return o; });
      let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9;
      for (const p of rings[0]) { x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); z0 = Math.min(z0, p.y); z1 = Math.max(z1, p.y); }
      this.cx[i] = (x0 + x1) / 2; this.cz[i] = (z0 + z1) / 2; this.size[i] = Math.hypot(x1 - x0, z1 - z0) / 2;
      this.base[i] = b.b; this.h[i] = Math.max(2, b.h); this.type[i] = b.t; this.parent[i] = b.p;
      this.rnd[i] = Math.max(-2.5, Math.min(2.5, Math.sqrt(-2 * Math.log(rand() + 1e-9)) * Math.cos(6.283 * rand())));
      if (b.p >= 0) this.kids[b.p].push(i);
      this.ground[i] = b.p >= 0 ? this.base[b.p] : b.b;
      this.hs[i] = Math.max(3, this.h[i] + this.base[i] - this.ground[i]);
      this.box.set(orientedBox(rings[0], b.b, this.h[i]), i * 7);
      const lo = b.p >= 0 ? b.b - 0.5 : b.b - 4, hi = b.b + this.h[i], first = v;
      for (const ring of rings) {
        const s = v, m = ring.length;
        for (const p of ring) { pos.push(p.x, lo, p.y, p.x, hi, p.y); id.push(i, i); v += 2; }
        for (let k = 0; k < m; k++) { const a = s + k * 2, c = s + ((k + 1) % m) * 2; idx.push(a, c, a + 1, a + 1, c, c + 1); }
      }
      for (const f of THREE.ShapeUtils.triangulateShape(rings[0], rings.slice(1))) idx.push(...f.map((k) => first + k * 2 + 1));
    });
    this.cells();
    const g = (this.geo = new THREE.BufferGeometry());
    g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute("bid", new THREE.Float32BufferAttribute(id, 1));
    g.setIndex(idx);
    this.triangles = idx.length / 3;
    const uni = { uState: { value: this.tex } };
    const vs = (sh) => {
      share(sh); Object.assign(sh.uniforms, uni);
      sh.vertexShader = sh.vertexShader.replace("#include <common>", `#include <common>
        attribute float bid; uniform highp sampler2D uState; varying vec3 vInfo; ${QUAKE_GLSL}
        float hsh(vec3 p){return fract(sin(dot(p,vec3(12.99,78.23,37.72)))*43758.5453);}
        vec4 st(int k){int i=int(bid+.5)*${TEXELS}+k; return texelFetch(uState,ivec2(i%${TW},i/${TW}),0);}`)
        .replace("#include <begin_vertex>", `
        vec4 a=st(0), b=st(1), c=st(2);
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
        vInfo=vec3(b.w,f,fract(bid*.6180339));`);
    };
    const mat = new THREE.MeshLambertMaterial({ color: 0xffffff, side: THREE.DoubleSide, flatShading: true });
    mat.onBeforeCompile = (sh) => {
      vs(sh);
      sh.fragmentShader = sh.fragmentShader.replace("#include <common>", `#include <common>
        varying vec3 vInfo;`).replace("#include <color_fragment>", `
        float t=vInfo.x; vec3 col=vec3(.60+.14*vInfo.z)*mix(.72,1.,smoothstep(0.,.35,vInfo.y));
        col=mix(col,vec3(.78,.70,.42),smoothstep(0.,1.,t));
        col=mix(col,vec3(.80,.45,.16),smoothstep(1.,2.,t));
        col=mix(col,vec3(.55,.17,.10),smoothstep(2.,3.,t));
        col=mix(col,vec3(.24,.21,.20),smoothstep(3.,4.,t));
        col=mix(col,vec3(.22,.48,.72),clamp(-t*.35+step(t,-.01)*.3,0.,.85));
        diffuseColor.rgb=col;`);
    };
    const depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, side: THREE.DoubleSide });
    depth.onBeforeCompile = vs;
    this.mesh = new THREE.Mesh(g, mat);
    this.mesh.customDepthMaterial = depth;
    this.mesh.castShadow = this.mesh.receiveShadow = true;
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -1; // before the ground, so hidden ground is never shaded
    this.sx = new Float32Array(n); this.sz = new Float32Array(n);
    this.moving = false;
    this.write();
  }

  cells() { // which building covers each 5 m cell (for picking and for flood depth)
    const { R } = this, { nx, ny, cell, w, d } = R;
    this.top = new Float32Array(nx * ny).fill(-99); this.owner = new Int32Array(nx * ny).fill(-1);
    this.shore = [];
    R.blds.forEach((b, i) => {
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
  dispose() { this.geo.dispose(); this.tex.dispose(); this.mesh.material.dispose(); }
}

export class Water {
  constructor(R, terrain) {
    this.tex = new THREE.DataTexture(new Float32Array(R.nx * R.ny), R.nx, R.ny, THREE.RedFormat, THREE.FloatType);
    this.bed = new THREE.DataTexture(R.ground, R.nx, R.ny, THREE.RedFormat, THREE.FloatType);
    this.bed.needsUpdate = true;
    this.geo = new THREE.BufferGeometry();
    this.geo.setAttribute("position", terrain.geo.attributes.position); // share the grid
    this.geo.setIndex(terrain.geo.index);
    this.uni = { uS: { value: this.tex }, uB: { value: this.bed }, uTime: { value: 0 }, uSun: { value: SUN } };
    this.mesh = new THREE.Mesh(this.geo, new THREE.ShaderMaterial({
      uniforms: this.uni, transparent: true,
      vertexShader: `uniform highp sampler2D uS,uB; varying vec3 vP; varying float vD;
        void main(){ ivec2 q=ivec2(gl_VertexID%${R.nx},gl_VertexID/${R.nx});
          float s=texelFetch(uS,q,0).r; vD=s-texelFetch(uB,q,0).r;
          vP=vec3(position.x,s,position.z);
          gl_Position=projectionMatrix*viewMatrix*vec4(vP,1.); }`,
      fragmentShader: waterFS("if(vD<.02) discard;", "mix(.55,.9,k)*smoothstep(.02,.12,vD)"),
    }));
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1;
  }
  set(surface) { this.tex.image.data = surface; this.tex.needsUpdate = true; }
  dispose() { this.tex.dispose(); this.bed.dispose(); this.mesh.material.dispose(); }
}
