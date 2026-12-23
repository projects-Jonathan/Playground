import * as THREE from "three";
import { U } from "./world.js";
// Draws what the God mode powers bring: everything comes from a list of plain numbers per thing, so that a moment of the recording looks the same.
export const NUKE = 1, METEOR = 2, BUBBLE = 3, TWISTER = 4, LASER = 5;
const NOISE = `float hv(vec3 p){ p=fract(p*.3183+.1); p*=17.; return fract(p.x*p.y*p.z*(p.x+p.y+p.z)); }
  float vn(vec3 x){ vec3 i=floor(x), f=fract(x); f=f*f*(3.-2.*f);
    return mix(mix(mix(hv(i),hv(i+vec3(1,0,0)),f.x),mix(hv(i+vec3(0,1,0)),hv(i+vec3(1,1,0)),f.x),f.y),mix(mix(hv(i+vec3(0,0,1)),hv(i+vec3(1,0,1)),f.x),mix(hv(i+vec3(0,1,1)),hv(i+vec3(1,1,1)),f.x),f.y),f.z); }`;
const UP = new THREE.Vector3(0, 1, 0), dir = new THREE.Vector3();

function bomb() { // nose down
  const g = new THREE.Group(), steel = new THREE.MeshLambertMaterial({ color: 0x3f4a3c }), band = new THREE.MeshLambertMaterial({ color: 0xd8b13a });
  const at = [[0, -1], [0.13, -0.96], [0.24, -0.82], [0.29, -0.55], [0.29, 0.1], [0.24, 0.45], [0.13, 0.8], [0.11, 1]].map(([x, y]) => new THREE.Vector2(x, y));
  g.add(new THREE.Mesh(new THREE.LatheGeometry(at, 20), steel));
  const ring = new THREE.Mesh(new THREE.CylinderGeometry(0.297, 0.297, 0.1, 20, 1, true), band); ring.position.y = -0.35; g.add(ring);
  for (let k = 0; k < 4; k++) { const fin = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.42, 0.03), steel); fin.position.set(Math.cos(k * Math.PI / 2) * 0.2, 0.86, Math.sin(k * Math.PI / 2) * 0.2); fin.rotation.y = -k * Math.PI / 2; g.add(fin); }
  const box = new THREE.Mesh(new THREE.CylinderGeometry(0.36, 0.36, 0.22, 20, 1, true), new THREE.MeshLambertMaterial({ color: 0x3f4a3c, side: THREE.DoubleSide })); box.position.y = 0.98; g.add(box);
  return { group: g };
}
function rock() {
  const g = new THREE.Group(), geo = new THREE.IcosahedronGeometry(1, 4), p = geo.attributes.position, v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) { v.fromBufferAttribute(p, i); const k = 0.82 + 0.13 * Math.sin(v.x * 3.1 + v.y * 2.3) + 0.09 * Math.sin(v.y * 5.7 - v.z * 4.1) + 0.05 * Math.sin(v.z * 9.3 + v.x * 7.7); p.setXYZ(i, v.x * k, v.y * k, v.z * k); }
  geo.computeVertexNormals();
  const body = new THREE.Mesh(geo, new THREE.ShaderMaterial({
    vertexShader: "varying vec3 vP,vN; void main(){ vP=position; vN=normalize(mat3(modelMatrix)*normal); gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }",
    fragmentShader: `${NOISE} varying vec3 vP,vN; void main(){ float n=vn(vP*4.)*.6+vn(vP*11.)*.4, hot=smoothstep(.45,.75,n)*.6+smoothstep(.1,-.9,vN.y)*.9; // the front glows
      vec3 c=vec3(.10,.085,.075)*(.6+n)+mix(vec3(.9,.18,.02),vec3(1.3,1.0,.55),hot)*hot; gl_FragColor=vec4(c,1.);
      #include <colorspace_fragment>
    }` }));
  const glow = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 16), new THREE.ShaderMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: "varying vec3 vN,vV; void main(){ vec4 m=modelViewMatrix*vec4(position,1.); vN=normalize(normalMatrix*normal); vV=normalize(-m.xyz); gl_Position=projectionMatrix*m; }",
    fragmentShader: "varying vec3 vN,vV; void main(){ gl_FragColor=vec4(vec3(1.,.55,.2)*pow(max(dot(vN,vV),0.),3.)*.85,1.); }" }));
  glow.scale.setScalar(3.2); glow.renderOrder = 5; g.add(body, glow);
  return { group: g, body };
}
function bubble() {
  const u = { uT: { value: 0 }, uWob: { value: 1 }, uLow: { value: 0 } };
  const m = new THREE.Mesh(new THREE.IcosahedronGeometry(1, 40), new THREE.ShaderMaterial({ uniforms: u, transparent: true, depthWrite: false,
    vertexShader: `${NOISE} uniform float uT,uWob; varying vec3 vW,vN,vV; varying float vD;
      float bulge(vec3 p){ return 1.+uWob*(.055*sin(p.y*3.1+uT*2.1)+.045*sin(p.x*4.3-uT*1.7+p.z*2.)+.06*(vn(p*2.6+vec3(0.,uT*.7,0.))-.5)); }
      void main(){ vec3 n=normalize(position), a=normalize(abs(n.y)>.9?cross(n,vec3(1,0,0)):cross(n,vec3(0,1,0))), b=cross(n,a);
        vec3 p=n*bulge(n), pa=normalize(n+a*.04)*bulge(normalize(n+a*.04)), pb=normalize(n+b*.04)*bulge(normalize(n+b*.04));
        vec3 q=normalize(cross(pa-p,pb-p)); if(dot(q,n)<0.) q=-q;
        vec4 w=modelMatrix*vec4(p,1.); vW=w.xyz; vN=normalize(mat3(modelMatrix)*q); vV=normalize(cameraPosition-w.xyz); gl_Position=projectionMatrix*viewMatrix*w; }`,
    fragmentShader: `${NOISE} uniform float uT,uLow; varying vec3 vW,vN,vV; const vec3 S=vec3(.473,.769,.443);
      void main(){ vec3 n=normalize(vN+(vec3(vn(vW*.09+uT*.6),vn(vW*.09+7.-uT*.5),vn(vW*.09+13.))-.5)*.28); float e=max(dot(n,vV),0.), fr=pow(1.-e,2.6);
        vec3 r=reflect(-vV,n); float sky=smoothstep(-.5,.9,r.y), sp=pow(max(dot(r,S),0.),70.);
        float light=.5+.5*dot(n,S), caustic=pow(vn(vec3(n.xy*5.,uT*.8)+n.z*4.),3.)*.5;
        vec3 c=mix(vec3(.02,.20,.36),vec3(.10,.50,.66),light)+caustic*vec3(.25,.45,.5); c=mix(c,mix(vec3(.30,.44,.50),vec3(.88,.95,1.),sky),fr*.85)+sp;
        gl_FragColor=vec4(c,mix(.72,.97,fr));
        #include <colorspace_fragment>
      }` }));
  m.renderOrder = 2;
  return { group: m, u };
}
function twister() {
  const u = { uT: { value: 0 }, uA: { value: 1 } }, g = new THREE.Group();
  for (const [k, wide, alpha] of [[0, 1, 0.9], [1, 1.5, 0.42]]) {
    const m = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 1, 56, 48, true).translate(0, 0.5, 0), new THREE.ShaderMaterial({ uniforms: u, transparent: true, depthWrite: false, side: THREE.DoubleSide,
      vertexShader: `uniform float uT; varying vec3 vP; varying vec3 vN,vV;
        void main(){ float h=position.y, r=(.30+.10*h+2.3*pow(h,2.6)+.25*exp(-h*22.))*${wide.toFixed(2)};
          vec2 c=vec2(sin(h*3.2+uT*.9),cos(h*2.6+uT*.7))*h*.75; vP=vec3(atan(position.z,position.x),h,r);
          vec4 w=modelMatrix*vec4(position.x*r+c.x,h,position.z*r+c.y,1.); vN=normalize(vec3(position.x,-.2,position.z)); vV=normalize(cameraPosition-w.xyz); gl_Position=projectionMatrix*viewMatrix*w; }`,
      fragmentShader: `${NOISE} uniform float uT,uA; varying vec3 vP,vN,vV;
        void main(){ float a=vP.x+uT*${(k ? 2.1 : 3.4).toFixed(1)}/(.35+vP.z*.5)+vP.y*7.; vec3 q=vec3(cos(a)*2.2,vP.y*9.-uT*.8,sin(a)*2.2);
          float n=vn(q)*.55+vn(q*2.3+4.)*.3+vn(vec3(q.x*5.,q.y*2.,q.z*5.))*.15, e=abs(dot(vN,vV));
          vec3 c=mix(vec3(.20,.185,.17),vec3(.56,.55,.53),n*.9+.25*vP.y); c=mix(c,vec3(.33,.27,.21),exp(-vP.y*9.)*.7);
          gl_FragColor=vec4(c,uA*${alpha}*smoothstep(.12,.62,n+e*.45)*smoothstep(.0,.5,e)*(1.-smoothstep(.72,1.,vP.y)));
          #include <colorspace_fragment>
        }` }));
    m.renderOrder = 4; m.frustumCulled = false; g.add(m);
  }
  return { group: g, u };
}
function beam() {
  const u = { uT: { value: 0 }, uA: { value: 0 } }, g = new THREE.Group();
  for (const [w, core] of [[1, 1], [3.4, 0]]) {
    const m = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 1, 32, 1, true).translate(0, 0.5, 0), new THREE.ShaderMaterial({ uniforms: u, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      vertexShader: `varying vec3 vN,vV; varying float vY; void main(){ vec4 w=modelMatrix*vec4(position.x*${w.toFixed(1)},position.y,position.z*${w.toFixed(1)},1.); vY=w.y; vN=normalize(vec3(position.x,0.,position.z)); vV=normalize(cameraPosition-w.xyz); vV.y=0.; vV=normalize(vV+1e-5); gl_Position=projectionMatrix*viewMatrix*w; }`,
      fragmentShader: `uniform float uT,uA; varying vec3 vN,vV; varying float vY; void main(){ float e=max(dot(vN,vV),0.), f=.9+.1*sin(vY*.05+uT*40.);
        gl_FragColor=vec4(${core ? "mix(vec3(1.,.25,.12),vec3(1.4,1.25,1.1),smoothstep(.35,.9,e))*smoothstep(0.,.3,e)" : "vec3(1.,.16,.08)*pow(e,3.)*.45"}*uA*f,1.); }` }));
    m.renderOrder = 6; m.frustumCulled = false; g.add(m);
  }
  const spot = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 12), new THREE.ShaderMaterial({ uniforms: u, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: "varying vec3 vN,vV; void main(){ vec4 m=modelViewMatrix*vec4(position,1.); vN=normalize(normalMatrix*normal); vV=normalize(-m.xyz); gl_Position=projectionMatrix*m; }",
    fragmentShader: "uniform float uA; varying vec3 vN,vV; void main(){ gl_FragColor=vec4(vec3(1.,.55,.3)*uA*pow(max(dot(vN,vV),0.),2.5)*1.2,1.); }" }));
  spot.renderOrder = 6; g.add(spot);
  return { group: g, u, spot };
}
const MAKE = { [NUKE]: bomb, [METEOR]: rock, [BUBBLE]: bubble, [TWISTER]: twister, [LASER]: beam };

export class God {
  constructor(scene) { this.scene = scene; this.pool = { [NUKE]: [], [METEOR]: [], [BUBBLE]: [], [TWISTER]: [], [LASER]: [] }; }
  // Each thing: { id, k: kind, x, y, z, r: size, age, s: strength 0..1, ... }. Returns lights: [intensity, x, y, z]
  draw(list, camera) {
    const used = { [NUKE]: 0, [METEOR]: 0, [BUBBLE]: 0, [TWISTER]: 0, [LASER]: 0 }, lights = [], melt = [];
    for (const f of list) {
      if (f.k === LASER && f.glow > 0.01) melt.push(f);
      if (f.s <= 0.001) continue;
      const pool = this.pool[f.k], m = (pool[used[f.k]++] ??= this.make(f.k)), g = m.group;
      g.visible = true; g.position.set(f.x, f.y, f.z);
      if (m.u) m.u.uT.value = f.age;
      if (f.k === NUKE) { g.scale.setScalar(Math.max(9, camera.position.distanceTo(g.position) * 0.022)); g.rotation.set(0.05 * Math.sin(f.age * 5), f.age * 0.8, 0.05 * Math.cos(f.age * 4)); } // drawn larger than it is, to be seen
      else if (f.k === METEOR) { g.scale.setScalar(Math.max(f.r, camera.position.distanceTo(g.position) * 0.008)); m.body.rotation.set(f.age * 2.1, f.age * 1.3, 0); lights.push([45 * f.r ** 1.25, f.x, f.y, f.z]); }
      else if (f.k === BUBBLE) { g.scale.set(f.r * f.s, f.r * f.s, f.r * f.s); m.u.uWob.value = f.wob; }
      else if (f.k === TWISTER) { g.scale.set(f.r, 1150 + f.r, f.r); m.u.uA.value = f.s; }
      else { m.group.children[0].scale.set(f.r * 0.55, 9000, f.r * 0.55); m.group.children[1].scale.copy(m.group.children[0].scale); m.spot.scale.setScalar(f.r * 3.2); m.u.uA.value = f.s; lights.push([320 * f.s * Math.sqrt(f.r), f.x, f.y + f.r * 3, f.z]); }
    }
    for (const k in this.pool) this.pool[k].forEach((m, i) => { if (i >= used[k]) m.group.visible = false; });
    for (let i = 0; i < 3; i++) { const f = melt[melt.length - 1 - i]; if (f) U.uMelt.value[i].set(f.x0, f.z0, f.x, f.z); U.uMeltR.value[i].set(f ? f.r : 0, f ? f.glow : 0); }
    return lights;
  }
  make(k) { const m = MAKE[k](); this.scene.add(m.group); return m; }
}
