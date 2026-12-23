import * as THREE from "three";
import { fireballRadius } from "./sim/blast.js";

const MAX = 5000;
export const FIRES = 8; // explosions drawn at the same time

// Draws the blocks that the physics worker moves. They are not boxes: every corner is moved by an amount that depends only
// on its place in the building, so that neighbours fit together along jagged cracks and the building starts out whole.
const JAGGED = `attribute vec4 rest; varying vec3 vRest; varying float vOuter;
  vec3 h3(vec3 p){ p=fract(floor(p*4.+.5)*vec3(.1031,.11369,.13787)); p+=dot(p,p.yxz+19.19); return fract((p.xxy+p.yxx)*p.zyx); }
  bool side(float s,float bit){ return mod(floor(s/bit),2.)>.5; }`;
const JAG = `vec3 hs=vec3(length(instanceMatrix[0].xyz),length(instanceMatrix[1].xyz),length(instanceMatrix[2].xyz)), at=rest.xyz+position*hs;
  vec3 mv=(h3(at)-.5)*.62, w=step(.99,abs(position)); // outer faces stay flat
  if(w.x>.5&&side(rest.w,position.x<0.?1.:2.)) mv.x=0.; if(w.y>.5&&side(rest.w,position.y<0.?4.:8.)) mv.y=0.; if(w.z>.5&&side(rest.w,position.z<0.?16.:32.)) mv.z=0.;
  // where a crack reaches the outside the edge is chipped
  bvec3 cut=bvec3(w.x>.5&&!side(rest.w,position.x<0.?1.:2.),w.y>.5&&!side(rest.w,position.y<0.?4.:8.),w.z>.5&&!side(rest.w,position.z<0.?16.:32.));
  vec3 chip=h3(at+7.)*.24;
  if(w.x>.5&&!cut.x&&(cut.y||cut.z)) mv.x=-position.x*chip.x; if(w.z>.5&&!cut.z&&(cut.y||cut.x)) mv.z=-position.z*chip.z; if(w.y>.5&&!cut.y&&(cut.x||cut.z)) mv.y=-position.y*chip.y;
  vRest=at; vec3 an=abs(normal); float bit=an.x>.5?(normal.x<0.?1.:2.):an.y>.5?(normal.y<0.?4.:8.):(normal.z<0.?16.:32.);
  vOuter=side(rest.w,bit)?1.:0.;
  vec3 transformed=position+mv;`;
export class Blocks {
  constructor(scene, max, stride) {
    this.stride = stride;
    const g = new THREE.BoxGeometry(2, 2, 2, 3, 3, 3), jag = (sh) => {
      sh.vertexShader = sh.vertexShader.replace("#include <common>", `#include <common>\n${JAGGED}`).replace("#include <begin_vertex>", JAG);
    };
    this.rest = new THREE.InstancedBufferAttribute(new Float32Array(max * 4), 4).setUsage(THREE.DynamicDrawUsage);
    g.setAttribute("rest", this.rest);
    const mat = new THREE.MeshLambertMaterial({ flatShading: true });
    mat.onBeforeCompile = (sh) => {
      jag(sh);
      // outside as the building was; inside broken concrete with the edges of the floors
      sh.fragmentShader = sh.fragmentShader.replace("#include <common>", "#include <common>\n varying vec3 vRest; varying float vOuter;")
        .replace("#include <color_fragment>", `#include <color_fragment>
          float fl=abs(fract(vRest.y/3.3)-.5), px=fwidth(vRest.y)/3.3, slab=smoothstep(.40-px,.42+px,fl)*(1.-smoothstep(.2,.6,px));
          diffuseColor.rgb*=vOuter>.5?.66-.09*slab:mix(.33,.52,slab);`);
    };
    this.mesh = new THREE.InstancedMesh(g, mat, max);
    this.mesh.customDepthMaterial = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
    this.mesh.customDepthMaterial.onBeforeCompile = jag;
    this.mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(max * 3), 3);
    this.mesh.castShadow = this.mesh.receiveShadow = true;
    this.mesh.frustumCulled = false; this.mesh.count = 0;
    scene.add(this.mesh);
  }
  set(b, n) {
    const M = this.mesh.instanceMatrix.array, C = this.mesh.instanceColor.array, D = this.rest.array, m = new THREE.Matrix4(), p = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3();
    for (let i = 0; i < n; i++) {
      const k = i * this.stride;
      m.compose(p.set(b[k], b[k + 1], b[k + 2]), q.set(b[k + 3], b[k + 4], b[k + 5], b[k + 6]), s.set(b[k + 7], b[k + 8], b[k + 9])).toArray(M, i * 16);
      C[i * 3] = C[i * 3 + 1] = b[k + 10]; C[i * 3 + 2] = b[k + 10] * 0.98;
      D[i * 4] = b[k + 11]; D[i * 4 + 1] = b[k + 12]; D[i * 4 + 2] = b[k + 13]; D[i * 4 + 3] = b[k + 14];
    }
    this.mesh.count = n;
    this.mesh.instanceMatrix.needsUpdate = this.mesh.instanceColor.needsUpdate = this.rest.needsUpdate = true;
  }
}

// Small flying pieces. The graphics card works out where they are from when and how they were thrown; the CPU only starts them.
const SHARDS = 9000;
class Shards {
  constructor(scene) {
    const box = new THREE.BoxGeometry(1, 0.22, 0.75), g = new THREE.InstancedBufferGeometry();
    const p = box.attributes.position; // skewed, so that they are not little bricks
    for (let i = 0; i < p.count; i++) p.setXYZ(i, p.getX(i) + p.getZ(i) * 0.45, p.getY(i), p.getZ(i) * (p.getX(i) > 0 ? 0.45 : 1.1));
    g.setIndex(box.index); g.setAttribute("position", p);
    this.a = new Float32Array(SHARDS * 4).fill(-1e4); this.b = new Float32Array(SHARDS * 4); this.c = new Float32Array(SHARDS * 2);
    ["a", "b", "c"].forEach((k, i) => g.setAttribute(k + "0", new THREE.InstancedBufferAttribute(this[k], [4, 4, 2][i]).setUsage(THREE.DynamicDrawUsage)));
    this.uni = { uNow: { value: 0 } }; this.g = g; this.i = 0; this.until = 0; this.fresh = false;
    const m = new THREE.MeshLambertMaterial({ flatShading: true, side: THREE.DoubleSide });
    m.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, this.uni);
      sh.vertexShader = sh.vertexShader.replace("#include <common>", `#include <common>
        attribute vec4 a0,b0; attribute vec2 c0; uniform float uNow; varying float vShade; // start and time; speed and size; ground, shade`)
        .replace("#include <begin_vertex>", `float t=max(uNow-a0.w,0.), k=.35, e=(1.-exp(-k*t))/k; // slowed by the air
        vec3 o=a0.xyz+b0.xyz*e; o.y-=9.81*(t-e)/k; float land=step(o.y,c0.x+.1); o.y=max(o.y,c0.x+.1);
        float s=b0.w*(uNow<a0.w?0.:1.-smoothstep(9.,13.,t)), w=mix(t*(3.+fract(b0.w*7.)*9.),fract(b0.w*3.)*6.,land), v=fract(b0.w*13.)*6.283;
        vec3 q=position*s, ax=normalize(vec3(cos(v),.4*(1.-land)+land*20.,sin(v)));
        q=q*cos(w)+cross(ax,q)*sin(w)+ax*dot(ax,q)*(1.-cos(w));
        vec3 transformed=o+q; vShade=c0.y;`);
      sh.fragmentShader = sh.fragmentShader.replace("#include <common>", "#include <common>\n varying float vShade;")
        .replace("#include <color_fragment>", "diffuseColor.rgb=vec3(vShade,vShade*.98,vShade*.95);");
    };
    this.mesh = new THREE.Mesh(g, m); this.mesh.frustumCulled = false; this.mesh.visible = false;
    scene.add(this.mesh);
  }
  add(x, y, z, vx, vy, vz, size, ground, shade, wait = 0) {
    const i = this.i; this.i = (i + 1) % SHARDS;
    this.a.set([x, y, z, this.uni.uNow.value + wait], i * 4); this.b.set([vx, vy, vz, size], i * 4); this.c.set([ground, shade], i * 2);
    this.until = this.uni.uNow.value + 13.5; this.fresh = true;
  }
  update(dt) {
    this.uni.uNow.value += dt;
    this.mesh.visible = this.uni.uNow.value < this.until;
    if (this.fresh) for (const k of ["a0", "b0", "c0"]) this.g.attributes[k].needsUpdate = true;
    this.fresh = false;
  }
  reset() { this.a.fill(-1e4); this.until = 0; this.uni.uNow.value = 0; this.fresh = true; }
}

// One soft, lumpy puff of smoke: how thick it is, and how much light it catches
function puffTexture() {
  const N = 128, d = new Uint8Array(N * N * 2), blobs = Array.from({ length: 46 }, (_, i) => {
    const a = i * 2.4, r = 0.6 * Math.sqrt(i / 46), s = 0.15 + 0.16 * Math.abs(Math.sin(i * 12.9));
    return [Math.cos(a) * r, Math.sin(a) * r, s];
  });
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const u = (x + 0.5) / N * 2 - 1, v = (y + 0.5) / N * 2 - 1;
    let thick = 0, top = 0, lit = 0.5;
    for (const [a, b, s] of blobs) {
      const q = ((u - a) ** 2 + (v - b) ** 2) / (s * s);
      if (q >= 1) continue;
      const h = Math.sqrt(1 - q) * s; // a small ball: the highest one is seen, lit from above
      thick += h * 2.4;
      if (h + (0.6 - Math.hypot(a, b)) * 0.5 > top) { top = h + (0.6 - Math.hypot(a, b)) * 0.5; lit = 0.5 - ((v - b) / s) * 0.5; }
    }
    const edge = Math.max(0, 1 - Math.hypot(u, v));
    d.set([255 * Math.min(1, thick) * Math.min(1, edge * 3), 255 * (0.25 + 0.75 * lit)], (y * N + x) * 2);
  }
  const t = new THREE.DataTexture(d, N, N, THREE.RGFormat);
  Object.assign(t, { magFilter: THREE.LinearFilter, minFilter: THREE.LinearMipmapLinearFilter, generateMipmaps: true, needsUpdate: true });
  return t;
}

export class Effects {
  constructor(scene) {
    // dust and smoke
    this.i = 0; this.live = 0;
    this.pos = new Float32Array(MAX * 3); this.vel = new Float32Array(MAX * 3);
    this.look = new Float32Array(MAX * 4); // size, alpha, shade, heat
    this.meta = new Float32Array(MAX * 4); // age, life, size0, growth
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute("look", new THREE.BufferAttribute(this.look, 4).setUsage(THREE.DynamicDrawUsage));
    this.uni = { uScale: { value: 800 }, uPuff: { value: puffTexture() } };
    this.dust = new THREE.Points(g, new THREE.ShaderMaterial({
      uniforms: this.uni, transparent: true, depthWrite: false,
      vertexShader: `attribute vec4 look; uniform float uScale; varying vec4 vL; varying vec2 vR;
        void main(){ vL=look; float a=float(gl_VertexID)*2.4+look.x*.012*(mod(float(gl_VertexID),2.)-.5); vR=vec2(cos(a),sin(a)); vec4 m=modelViewMatrix*vec4(position,1.); gl_Position=projectionMatrix*m;
          gl_PointSize=look.y<=0.?0.:min(look.x*uScale/-m.z,1000.); }`,
      fragmentShader: `uniform sampler2D uPuff; varying vec4 vL; varying vec2 vR;
        void main(){ vec2 q=gl_PointCoord*2.-1.; if(dot(q,q)>1.) discard;
          vec2 s=texture2D(uPuff,vec2(q.x*vR.x-q.y*vR.y,q.x*vR.y+q.y*vR.x)*.5+.5).rg; if(s.r<.01) discard;
          float lit=.62+.34*s.g+.2*-q.y, h=vL.w*(.55+.75*s.g); // hot parts glow from white to red as they cool
          vec3 c=vec3(vL.z,vL.z*.965,vL.z*.91)*lit;
          vec3 f=mix(vec3(.75,.10,.015),vec3(1.4,.55,.10),smoothstep(.15,.55,h)); f=mix(f,vec3(1.9,1.6,1.05),smoothstep(.6,1.1,h));
          gl_FragColor=vec4(mix(c,f,smoothstep(.04,.4,h)),min(1.,vL.y*1.45)*s.r);
          #include <colorspace_fragment>
        }`,
    }));
    this.dust.frustumCulled = false; this.dust.renderOrder = 3;
    // fireball
    const BOIL = `uniform float uAge; float hv(vec3 p){ p=fract(p*.3183+.1); p*=17.; return fract(p.x*p.y*p.z*(p.x+p.y+p.z)); }
      float vn(vec3 x){ vec3 i=floor(x), f=fract(x); f=f*f*(3.-2.*f);
        return mix(mix(mix(hv(i),hv(i+vec3(1,0,0)),f.x),mix(hv(i+vec3(0,1,0)),hv(i+vec3(1,1,0)),f.x),f.y),mix(mix(hv(i+vec3(0,0,1)),hv(i+vec3(1,0,1)),f.x),mix(hv(i+vec3(0,1,1)),hv(i+vec3(1,1,1)),f.x),f.y),f.z); }
      float boil(vec3 p){ vec3 q=p*2.6+vec3(3.7,-uAge*1.3,1.9); float n=vn(q)*.5; q=q*2.1+n; n+=vn(q)*.27; q=q*2.2+n; n+=vn(q)*.15; return n+.04; }`;
    const ball = new THREE.Mesh(new THREE.IcosahedronGeometry(1, 28), new THREE.ShaderMaterial({
      uniforms: { uAge: { value: 0 } }, transparent: true, depthWrite: false,
      vertexShader: `${BOIL} varying vec3 vN,vV,vP;
        void main(){ vP=position; float k=boil(position); vec3 p=position*(.72+.62*k); vec4 m=modelViewMatrix*vec4(p,1.);
          vN=normalize(normalMatrix*normal); vV=normalize(-m.xyz); gl_Position=projectionMatrix*m; }`,
      // lumps glow white-hot, then orange, and cool to dark smoke from the hollows outwards
      fragmentShader: `${BOIL} varying vec3 vN,vV,vP;
        void main(){ float k=boil(vP), fine=vn(vP*19.+vec3(0.,-uAge*4.,0.)), e=max(dot(vN,vV),0.);
          float h=1.55-uAge*1.45+(k-.5)*2.1+(fine-.5)*.35;
          vec3 c=mix(vec3(.10,.085,.075)*(.6+k),vec3(.62,.07,.01),smoothstep(-.1,.3,h)); c=mix(c,vec3(1.,.36,.05),smoothstep(.25,.65,h));
          c=mix(c,vec3(1.,.80,.38),smoothstep(.6,1.05,h)); c=mix(c,vec3(1.,.97,.88),smoothstep(1.,1.5,h));
          gl_FragColor=vec4(c,smoothstep(.02,.42,e+(k-.5)*.5)*(1.-smoothstep(.75,1.4,uAge+(.5-k)*.5)));
          #include <colorspace_fragment>
        }`,
    }));
    ball.visible = false; ball.renderOrder = 4;
    // shock front
    const dome = new THREE.Mesh(new THREE.SphereGeometry(1, 64, 48), new THREE.ShaderMaterial({
      uniforms: { uA: { value: 0 }, uLow: { value: 0 } }, transparent: true, depthWrite: false, side: THREE.DoubleSide,
      vertexShader: `varying vec3 vN,vV; varying float vY; void main(){ vY=(modelMatrix*vec4(position,1.)).y; vec4 m=modelViewMatrix*vec4(position,1.); vN=normalize(normalMatrix*normal); vV=normalize(-m.xyz); gl_Position=projectionMatrix*m; }`,
      fragmentShader: `uniform float uA,uLow; varying vec3 vN,vV; varying float vY; void main(){ if(vY<uLow) discard; float f=1.-abs(dot(vN,vV)); gl_FragColor=vec4(vec3(.93,.96,1.),uA*(pow(f,3.)*.75+.03)); }`,
    }));
    dome.visible = false; dome.renderOrder = 2;
    this.lights = [0, 1].map(() => new THREE.PointLight(0xffa050, 0, 0, 1.2));
    this.shards = new Shards(scene);
    const flash = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 16), new THREE.ShaderMaterial({
      uniforms: { uA: { value: 0 } }, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      vertexShader: "varying vec3 vN,vV; void main(){ vec4 m=modelViewMatrix*vec4(position,1.); vN=normalize(normalMatrix*normal); vV=normalize(-m.xyz); gl_Position=projectionMatrix*m; }",
      fragmentShader: "uniform float uA; varying vec3 vN,vV; void main(){ gl_FragColor=vec4(vec3(1.,.86,.62)*uA*pow(max(dot(vN,vV),0.),2.5),1.); }",
    }));
    flash.visible = false; flash.renderOrder = 5;
    const twin = (m) => { const o = m.clone(); o.material = m.material.clone(); return o; }; // same shape, its own state
    this.sets = Array.from({ length: FIRES }, (_, k) => (k ? { ball: twin(ball), dome: twin(dome), flash: twin(flash) } : { ball, dome, flash }));
    scene.add(this.dust, ...this.lights, ...this.sets.flatMap((s) => [s.ball, s.dome, s.flash]));
    this.reset();
  }

  puff(x, y, z, vx, vy, vz, size, life, shade = 0.62, heat = 0, growth = 1.6) {
    let i = this.i;
    for (let k = 0, worst = -1; k < 8; k++) { // take a free place, or that of the most faded puff nearby
      const q = (this.i + k) % MAX, l = this.meta[q * 4 + 1], u = l > 0 ? this.meta[q * 4] / l : 2;
      if (u > worst) { worst = u; i = q; }
      if (u >= 2) break;
    }
    this.i = (i + 1) % MAX;
    this.pos.set([x, y, z], i * 3); this.vel.set([vx, vy, vz], i * 3);
    this.meta.set([0, life, size, growth], i * 4); this.look.set([size, 0.01, shade, heat], i * 4);
    this.live = Math.max(this.live, life);
  }

  collapse(x, y, z, size, h) {
    const n = Math.min(14, 3 + (h / 14) | 0);
    for (let k = 0; k < n; k++) {
      const a = Math.random() * 6.283, s = size * (0.5 + 0.6 * Math.random()), v = 3 + Math.random() * (5 + h * 0.06);
      this.puff(x + Math.cos(a) * s, y + Math.random() * h * 0.25, z + Math.sin(a) * s, Math.cos(a) * v, 1 + Math.random() * 4, Math.sin(a) * v,
        8 + size * 0.7 + h * 0.08, 5 + Math.random() * 6, 0.5 + Math.random() * 0.16);
    }
  }

  explode(x, y, z, tonnes, groundAt, up = 0, column = true) { // column: of smoke; false when a mushroom cloud follows
    const R = fireballRadius(tonnes), slow = Math.max(1, Math.pow(R / 18, 0.6)); // big fireballs evolve more slowly
    const fire = { id: (this.id = (this.id ?? 0) + 1), x, y, z, R, slow, age: 0, r: 1, s: 0, up, over: false }; // r, s: the shock front; over: it has passed
    this.fires.push(fire);
    const n = Math.min(850, 150 + R * 3) | 0;
    for (let k = 0; k < n; k++) {
      const a = Math.random() * 6.283, f = Math.random(), stem = Math.random() < 0.6;
      if (stem) { if (column) this.puff(x + Math.cos(a) * R * 0.3 * Math.random(), y + R * f, z + Math.sin(a) * R * 0.3 * Math.random(),
        Math.cos(a) * R * 0.22 * f, (R * (0.25 + 1.1 * f)) / slow, Math.sin(a) * R * 0.22 * f, R * (0.24 + 0.3 * Math.random()), (12 + 16 * Math.random()) * slow, 0.07 + 0.2 * Math.random() ** 1.5, 0.3 + Math.random() * 0.9, 1.5 + f); }
      else if (!up) { const v = R * (0.5 + 0.9 * Math.random()); // skirt of dust along the ground
        this.puff(x + Math.cos(a) * R * 0.6, y + R * 0.1, z + Math.sin(a) * R * 0.6, Math.cos(a) * v, R * 0.05, Math.sin(a) * v, R * 0.3, 4 + 6 * Math.random(), 0.5 + 0.12 * Math.random(), 0, 2); }
    }
    if (!up) for (let k = 0, m = Math.min(1500, 400 + R * 9); k < m; k++) { // earth and rubble thrown up in an arc
      const a = Math.random() * 6.283, e = 0.25 + Math.random() * 1.15, v = (16 + 4.5 * Math.sqrt(R)) * (0.35 + Math.random()), c = Math.cos(e) * v;
      this.shards.add(x + Math.cos(a) * R * 0.3 * Math.random(), y + 1, z + Math.sin(a) * R * 0.3 * Math.random(), Math.cos(a) * c, Math.sin(e) * v, Math.sin(a) * c,
        0.5 + Math.random() ** 3 * (2.5 + R * 0.03), groundAt(x + Math.cos(a) * c * 3, z + Math.sin(a) * c * 3) ?? y, 0.16 + 0.2 * Math.random(), Math.random() * 0.12);
    }
    for (let k = 0; k < 26; k++) { // streaks of burning pieces that trail smoke
      const a = Math.random() * 6.283, e = 0.4 + Math.random() * 0.9, v = R * (1.1 + 0.9 * Math.random()) / slow;
      for (let j = 0; j < 7; j++) this.puff(x, y + R * 0.2, z, Math.cos(a) * Math.cos(e) * v * (1 + j * 0.16), Math.sin(e) * v * (1 + j * 0.16), Math.sin(a) * Math.cos(e) * v * (1 + j * 0.16),
        R * (0.17 - j * 0.017), (2.5 + 2 * Math.random()) * slow, 0.2 + 0.15 * Math.random(), 1.1 - j * 0.05, 1);
    }
    return fire;
  }

  // The cloud of a nuclear explosion: a rolling ring as cap on a stem. Its puffs do not drift but are put in place each frame
  mushroom(x, y, z, R, ground) {
    const c = { x, y, z, R, ground, slow: Math.min(8, Math.max(1, Math.pow(R / 18, 0.6))), age: 0, puffs: [] };
    this.clouds.push(c);
    for (let k = 0; k < 560; k++) {
      const cap = k < 360, life = c.slow * (8 + Math.random() * 2), f = Math.random(), q = Math.sqrt(Math.random());
      this.puff(x, y, z, 0, 0, 0, R * (cap ? 0.3 + 0.26 * Math.random() : 0.2 + 0.14 * Math.random()), life, cap ? 0.42 + 0.3 * Math.random() : 0.34 + 0.2 * Math.random(), 0, cap ? 0.7 : 0.5);
      const i = (this.i + MAX - 1) % MAX;
      c.puffs.push({ i, life: this.meta[i * 4 + 1], cap, a: Math.random() * 6.283, b: Math.random() * 6.283, q, f });
    }
  }
  grow(dt) {
    const { pos, look, meta } = this;
    for (const c of this.clouds) {
      c.age += dt;
      const { R } = c, u = c.age / c.slow, H = c.y + R * (0.8 + 2.7 * (1 - Math.exp(-u / 2.6))), W = R * (0.35 + 0.75 * (1 - Math.exp(-u / 3))), m = R * (0.4 + 0.28 * (1 - Math.exp(-u / 3))), roll = 2.6 * (1 - Math.exp(-u / 1.8)) + u * 0.12, hot = 1.2 * Math.exp(-u / 1.5);
      for (const p of c.puffs) {
        const o = p.i * 3, l = p.i * 4;
        if (meta[l + 1] !== p.life) continue; // its place was needed for another
        if (p.cap) { // in at the bottom, up through the middle, out over the top
          const b = p.b - roll, d = W + m * p.q * Math.cos(b), a = p.a;
          pos[o] = c.x + Math.cos(a) * d; pos[o + 1] = H + m * 0.8 * p.q * Math.sin(b) + (d < W ? (1 - d / W) * m * 0.35 : 0); pos[o + 2] = c.z + Math.sin(a) * d;
          look[l + 3] = hot * (0.45 + 0.55 * Math.max(0, -Math.sin(b))) * (1.3 - p.q * 0.6);
        } else {
          const f = p.f, d = R * p.q * (0.17 + 0.5 * Math.exp(-f * 9) * Math.min(1, u) + 0.16 * f ** 4), a = p.a + u * 0.25;
          pos[o] = c.x + Math.cos(a) * d; pos[o + 1] = c.ground + (H - c.ground) * f; pos[o + 2] = c.z + Math.sin(a) * d;
          look[l + 3] = hot * f * 0.8;
        }
      }
    }
    if (this.clouds.length) this.dust.geometry.attributes.position.needsUpdate = this.dust.geometry.attributes.look.needsUpdate = true;
    this.clouds = this.clouds.filter((c) => c.age < c.slow * 10);
  }

  // The side of a building that faces the blast bursts: box = x, z, base, height, width, depth, angle
  facade(box, dx, dz, level, near, ground) {
    const [cx, cz, base, h, w, d, a] = box, l = Math.hypot(dx, dz) || 1, nx = dx / l, nz = dz / l, cos = Math.cos(a), sin = Math.sin(a);
    const busy = Math.max(0.15, 1 - this.spent / 2500), n = Math.min(90, (level >= 3 ? 14 + h * 0.5 : level === 2 ? 8 + h * 0.12 : 3) * (near ? 1.5 : 1)) * busy;
    for (let k = 0; k < n; k++) {
      let u = (Math.random() - 0.5) * w, v = (Math.random() - 0.5) * d;
      if (Math.random() < w / (w + d)) v = (Math.random() < 0.5 ? -0.5 : 0.5) * d; else u = (Math.random() < 0.5 ? -0.5 : 0.5) * w; // on a wall
      if ((u * cos + v * sin) * nx + (v * cos - u * sin) * nz > 0 && Math.random() < 0.7) { u = -u; v = -v; } // mostly the near side
      const y = base + Math.random() * h, s = 4 + Math.random() * (level * 5 + (near ? 22 : 4)), back = Math.random() < 0.35 ? -0.5 : 1;
      this.shards.add(cx + u * cos + v * sin, y, cz + v * cos - u * sin, nx * s * back + (Math.random() - 0.5) * 9, 1 + Math.random() * (near ? 20 : 8), nz * s * back + (Math.random() - 0.5) * 9,
        0.5 + Math.random() ** 2 * (level >= 3 ? 3 : 1.1), ground, 0.3 + 0.32 * Math.random(), Math.random() * 0.35);
    }
    this.spent += n;
    if (level < 3 || this.spent > 2600) return;
    const m = Math.min(9, 2 + h / 16) * busy, size = Math.min(34, 7 + Math.hypot(w, d) * 0.32); // dust over the moment it breaks
    for (let k = 0; k < m; k++) {
      const u = (Math.random() - 0.5) * w, v = (Math.random() - 0.5) * d;
      this.puff(cx + u * cos + v * sin - nx * size * 0.3, base + ((k + Math.random()) / m) * h, cz + v * cos - u * sin - nz * size * 0.3,
        nx * (3 + 7 * Math.random()), 1 + Math.random() * 3, nz * (3 + 7 * Math.random()), size, 3.5 + 4 * Math.random(), 0.46 + 0.16 * Math.random(), near ? 0.5 : 0, 1.3);
    }
  }

  update(dt) {
    this.shards.update(dt); this.spent = Math.max(0, this.spent - 2500 * dt);
    if (this.live > 0) {
      this.live -= dt;
      const { pos, vel, look, meta } = this, drag = Math.exp(-0.55 * dt);
      for (let i = 0; i < MAX; i++) {
        const m = i * 4, p = i * 3;
        if (meta[m + 1] <= 0) continue;
        const u = (meta[m] += dt) / meta[m + 1];
        if (u >= 1) { meta[m + 1] = 0; look[m + 1] = 0; continue; }
        for (let k = 0; k < 3; k++) { vel[p + k] *= drag; pos[p + k] += vel[p + k] * dt; }
        look[m] = meta[m + 2] * (1 + meta[m + 3] * Math.sqrt(u));
        look[m + 1] = Math.min(1, u * 14) * (1 - u * u) * 0.5;
        look[m + 3] *= Math.exp(-1.6 * dt);
      }
      this.dust.geometry.attributes.position.needsUpdate = this.dust.geometry.attributes.look.needsUpdate = true;
    }
    this.grow(dt);
    for (const f of this.fires) f.age += dt;
    this.fires = this.fires.filter((f) => !f.over || f.age < f.slow * 1.4);
  }
  // The explosions of a moment: fireball, flash and shock front of each; the newest ones when there are too many
  draw(list, more = []) { // more: other lights
    const glow = [...more];
    this.sets.forEach(({ ball, dome, flash }, k) => {
      const f = list[list.length - 1 - k];
      ball.visible = dome.visible = flash.visible = false;
      if (!f) return;
      const { x, y, z, R } = f, u = f.age / f.slow;
      dome.position.set(x, y, z); dome.scale.setScalar(Math.max(1, f.r)); dome.material.uniforms.uA.value = f.s; dome.material.uniforms.uLow.value = f.up ? 1.5 : y; dome.visible = f.s > 0.01;
      if (u >= 1.4) return;
      ball.material.uniforms.uAge.value = u;
      ball.position.set(x, y + R * (0.35 + 0.55 * u), z);
      ball.scale.setScalar(R * (1 - Math.exp(-u * 14)) * (1 + 0.15 * u));
      ball.visible = true;
      flash.position.copy(ball.position); flash.scale.setScalar(R * 3.6);
      flash.material.uniforms.uA.value = 1.1 * Math.exp(-u * 11); flash.visible = u < 0.5;
      glow.push([26 * Math.pow(R, 1.25) * Math.exp(-u * 3.2), x, y + R * 1.5, z]);
    });
    glow.sort((a, b) => b[0] - a[0]); // the brightest ones light up the city
    this.lights.forEach((l, k) => { const g = glow[k]; l.intensity = g ? g[0] : 0; if (g) l.position.set(g[1], g[2], g[3]); });
  }

  // Smoke for the recording: x, y, z, size, alpha, shade, heat of each puff
  smoke() {
    const o = new Float32Array(MAX * 7), { pos, look } = this;
    for (let i = 0; i < MAX; i++) if (look[i * 4 + 1] > 0) { o[i * 7] = pos[i * 3]; o[i * 7 + 1] = pos[i * 3 + 1]; o[i * 7 + 2] = pos[i * 3 + 2]; for (let k = 0; k < 4; k++) o[i * 7 + 3 + k] = look[i * 4 + k]; }
    return o;
  }
  showSmoke(o) { // null: none. Draws into copies, so that the live smoke is kept
    const g = this.dust.geometry.attributes, p = (this.oldPos ??= new Float32Array(MAX * 3)), l = (this.oldLook ??= new Float32Array(MAX * 4));
    if (!o) l.fill(0);
    else for (let i = 0; i < MAX; i++) { for (let k = 0; k < 3; k++) p[i * 3 + k] = o[i * 7 + k]; for (let k = 0; k < 4; k++) l[i * 4 + k] = o[i * 7 + 3 + k]; }
    g.position.array = p; g.look.array = l; g.position.needsUpdate = g.look.needsUpdate = true;
  }
  showLive() { const g = this.dust.geometry.attributes; g.position.array = this.pos; g.look.array = this.look; g.position.needsUpdate = g.look.needsUpdate = true; }

  reset() {
    this.meta.fill(0); this.look.fill(0); this.live = 0; this.fires = []; this.clouds = [];
    this.dust.geometry.attributes.position.array = this.pos; this.dust.geometry.attributes.look.array = this.look;
    this.dust.geometry.attributes.look.needsUpdate = true;
    this.draw([]); this.spent = 0; this.shards.reset();
  }
}
