import * as THREE from "three";
import { fireballRadius } from "./sim/blast.js";

const MAX = 5000;

// Draws the blocks that the physics worker moves
export class Blocks {
  constructor(scene, max, stride) {
    this.stride = stride;
    this.mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(2, 2, 2), new THREE.MeshLambertMaterial(), max);
    this.mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(max * 3), 3);
    this.mesh.castShadow = this.mesh.receiveShadow = true;
    this.mesh.frustumCulled = false; this.mesh.count = 0;
    scene.add(this.mesh);
  }
  set(b, n) {
    const M = this.mesh.instanceMatrix.array, C = this.mesh.instanceColor.array, m = new THREE.Matrix4(), p = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3();
    for (let i = 0; i < n; i++) {
      const k = i * this.stride;
      m.compose(p.set(b[k], b[k + 1], b[k + 2]), q.set(b[k + 3], b[k + 4], b[k + 5], b[k + 6]), s.set(b[k + 7], b[k + 8], b[k + 9])).toArray(M, i * 16);
      C[i * 3] = b[k + 10]; C[i * 3 + 1] = b[k + 10] * 0.97; C[i * 3 + 2] = b[k + 10] * 0.93;
    }
    this.mesh.count = n;
    this.mesh.instanceMatrix.needsUpdate = this.mesh.instanceColor.needsUpdate = true;
  }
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
    this.uni = { uScale: { value: 800 } };
    this.dust = new THREE.Points(g, new THREE.ShaderMaterial({
      uniforms: this.uni, transparent: true, depthWrite: false,
      vertexShader: `attribute vec4 look; uniform float uScale; varying vec4 vL;
        void main(){ vL=look; vec4 m=modelViewMatrix*vec4(position,1.); gl_Position=projectionMatrix*m;
          gl_PointSize=look.y<=0.?0.:min(look.x*uScale/-m.z,1000.); }`,
      fragmentShader: `varying vec4 vL; void main(){ vec2 q=gl_PointCoord*2.-1.; float r=dot(q,q); if(r>1.) discard;
          float lit=.82+.25*(-q.y)*(1.-r);
          vec3 c=mix(vec3(vL.z,vL.z*.96,vL.z*.9)*lit,vec3(1.,.55,.16)*1.3,vL.w);
          gl_FragColor=vec4(c,vL.y*pow(1.-r,1.3));
          #include <colorspace_fragment>
        }`,
    }));
    this.dust.frustumCulled = false; this.dust.renderOrder = 3;
    // fireball
    this.funi = { uAge: { value: 0 } };
    this.ball = new THREE.Mesh(new THREE.IcosahedronGeometry(1, 24), new THREE.ShaderMaterial({
      uniforms: this.funi, transparent: true, depthWrite: false,
      vertexShader: `uniform float uAge; varying vec3 vN; varying float vK; varying vec3 vV;
        float n3(vec3 p){return sin(p.x*4.+uAge*2.)*sin(p.y*5.-uAge*3.)*sin(p.z*4.5+uAge)+.5*sin(p.x*9.-uAge*4.)*sin(p.y*11.)*sin(p.z*10.+uAge*3.);}
        void main(){ vK=n3(position); vec3 p=position*(1.+.13*vK); vec4 m=modelViewMatrix*vec4(p,1.);
          vN=normalize(normalMatrix*normal); vV=normalize(-m.xyz); gl_Position=projectionMatrix*m; }`,
      fragmentShader: `uniform float uAge; varying vec3 vN; varying float vK; varying vec3 vV;
        void main(){ float e=max(dot(vN,vV),0.), h=clamp(1.25-uAge*.9+vK*.55*min(1.,uAge*3.),0.,1.);
          vec3 c=mix(vec3(.12,.05,.03),vec3(1.,.32,.05),smoothstep(0.,.45,h)); c=mix(c,vec3(1.,.93,.7),smoothstep(.45,1.,h));
          gl_FragColor=vec4(c,smoothstep(0.,.45,e)*(1.-smoothstep(.75,1.4,uAge))); }`,
    }));
    this.ball.visible = false; this.ball.renderOrder = 4;
    // shock front
    this.suni = { uA: { value: 0 } };
    this.dome = new THREE.Mesh(new THREE.SphereGeometry(1, 64, 24, 0, Math.PI * 2, 0, Math.PI / 2), new THREE.ShaderMaterial({
      uniforms: this.suni, transparent: true, depthWrite: false, side: THREE.DoubleSide,
      vertexShader: `varying vec3 vN,vV; void main(){ vec4 m=modelViewMatrix*vec4(position,1.); vN=normalize(normalMatrix*normal); vV=normalize(-m.xyz); gl_Position=projectionMatrix*m; }`,
      fragmentShader: `uniform float uA; varying vec3 vN,vV; void main(){ float f=1.-abs(dot(vN,vV)); gl_FragColor=vec4(vec3(.93,.96,1.),uA*(pow(f,3.)*.75+.03)); }`,
    }));
    this.dome.visible = false; this.dome.renderOrder = 2;
    this.light = new THREE.PointLight(0xffa050, 0, 0, 1.2);
    // debris
    this.nd = 700;
    this.debris = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 0.6, 1.4), new THREE.MeshLambertMaterial({ color: 0x57524d }), this.nd);
    this.debris.count = 0; this.debris.frustumCulled = false;
    this.dp = new Float32Array(this.nd * 7);
    this.m = new THREE.Matrix4(); this.q = new THREE.Quaternion(); this.e = new THREE.Euler();
    scene.add(this.dust, this.ball, this.dome, this.light, this.debris);
    this.reset();
  }

  puff(x, y, z, vx, vy, vz, size, life, shade = 0.62, heat = 0, growth = 1.6) {
    const i = this.i; this.i = (i + 1) % MAX;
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

  explode(x, y, z, tonnes, groundAt) {
    const R = (this.R = fireballRadius(tonnes));
    this.o = [x, y, z]; this.age = 0; this.ball.visible = this.dome.visible = true; this.groundAt = groundAt;
    this.slow = Math.max(1, Math.pow(R / 18, 0.6)); // big fireballs evolve more slowly
    const n = Math.min(900, 160 + R * 3) | 0;
    for (let k = 0; k < n; k++) {
      const a = Math.random() * 6.283, up = Math.random(), stem = Math.random() < 0.6;
      if (stem) this.puff(x + Math.cos(a) * R * 0.3 * Math.random(), y + R * up, z + Math.sin(a) * R * 0.3 * Math.random(),
        Math.cos(a) * R * 0.22 * up, (R * (0.25 + 1.1 * up)) / this.slow, Math.sin(a) * R * 0.22 * up, R * (0.2 + 0.3 * Math.random()), (7 + 9 * Math.random()) * this.slow, 0.12 + 0.34 * Math.random(), Math.random() * 0.9, 1.2 + up);
      else { const v = R * (0.5 + 0.9 * Math.random()); // skirt of dust along the ground
        this.puff(x + Math.cos(a) * R * 0.6, y + R * 0.1, z + Math.sin(a) * R * 0.6, Math.cos(a) * v, R * 0.05, Math.sin(a) * v, R * 0.3, 4 + 6 * Math.random(), 0.5 + 0.12 * Math.random(), 0, 2); }
    }
    this.debris.count = Math.min(this.nd, 150 + R * 4) | 0;
    for (let k = 0; k < this.debris.count; k++) {
      const a = Math.random() * 6.283, e = 0.3 + Math.random() * 1.1, v = (14 + 3.5 * Math.sqrt(R)) * (0.4 + Math.random());
      this.dp.set([x, y + 2, z, Math.cos(a) * Math.cos(e) * v, Math.sin(e) * v, Math.sin(a) * Math.cos(e) * v, 0.8 + Math.random() * (1.5 + R * 0.02)], k * 7);
    }
  }

  shock(r, strength) { this.dome.scale.setScalar(Math.max(1, r)); this.suni.uA.value = strength; this.dome.visible = strength > 0.01; }

  update(dt) {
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
        look[m + 1] = Math.min(1, u * 14) * (1 - u) * 0.5;
        look[m + 3] *= Math.exp(-1.6 * dt);
      }
      this.dust.geometry.attributes.position.needsUpdate = this.dust.geometry.attributes.look.needsUpdate = true;
    }
    if (this.age >= 0) {
      this.age += dt;
      const u = this.age / this.slow, [x, y, z] = this.o;
      this.funi.uAge.value = u;
      this.ball.position.set(x, y + this.R * (0.35 + 0.55 * u), z);
      this.ball.scale.setScalar(this.R * (1 - Math.exp(-u * 14)) * (1 + 0.15 * u));
      this.ball.visible = u < 1.4;
      this.light.position.set(x, y + this.R * 1.5, z);
      this.light.intensity = u < 1.4 ? 60 * Math.pow(this.R, 1.25) * Math.exp(-u * 3) : 0;
      let any = false;
      for (let k = 0; k < this.debris.count; k++) {
        const o = k * 7, D = this.dp, gy = this.groundAt(D[o], D[o + 2]) ?? -20;
        if (D[o + 1] > gy || D[o + 4] > 0) {
          any = true; D[o + 4] -= 9.81 * dt;
          D[o] += D[o + 3] * dt; D[o + 1] = Math.max(gy, D[o + 1] + D[o + 4] * dt); D[o + 2] += D[o + 5] * dt;
          this.q.setFromEuler(this.e.set(this.age * (k % 7), this.age * (k % 5), 0));
        } else this.q.setFromEuler(this.e.set(k, k * 2, 0));
        this.debris.setMatrixAt(k, this.m.compose(new THREE.Vector3(D[o], D[o + 1], D[o + 2]), this.q, new THREE.Vector3().setScalar(D[o + 6])));
      }
      this.debris.instanceMatrix.needsUpdate = true;
      if (!any && u > 1.4) this.age = -1;
    }
  }

  reset() {
    this.meta.fill(0); this.look.fill(0); this.live = 0; this.age = -1;
    this.dust.geometry.attributes.look.needsUpdate = true;
    this.ball.visible = this.dome.visible = false; this.light.intensity = 0; this.debris.count = 0;
  }
}
