import { AdditiveBlending, BoxGeometry, DynamicDrawUsage, Group, InstancedBufferAttribute, InstancedMesh, Matrix4, MeshStandardMaterial, NormalBlending, PlaneGeometry, PointLight, Quaternion, ShaderMaterial, type Texture, Vector3 } from 'three';
import { ATMOSPHERE_GLSL, FOG_DENSITY } from '../engine/Atmosphere';
import { puffTexture } from '../engine/ProceduralPBR';
import type { Team } from '../sim/types';

interface Emit { p: Vector3; v?: Vector3; life: number; size: number; grow?: number; drag?: number; g?: number; r: number; gr: number; b: number; a?: number; fadeIn?: number }

/** Fixed-size pool of camera-facing sprites in one InstancedMesh. Oldest particles are recycled. */
class Pool {
  readonly mesh: InstancedMesh;
  private d: Float32Array; // px py pz vx vy vz age life size grow drag gravity r g b a rot fade
  private col: InstancedBufferAttribute;
  private info: InstancedBufferAttribute;
  private next = 0;
  private live: number; // sprites in use, up to cap
  static readonly N = 18;

  constructor(private cap: number, map: Texture, additive: boolean) {
    this.live = cap;
    this.d = new Float32Array(cap * Pool.N);
    const g = new PlaneGeometry(1, 1);
    this.col = new InstancedBufferAttribute(new Float32Array(cap * 4), 4).setUsage(DynamicDrawUsage) as InstancedBufferAttribute;
    this.info = new InstancedBufferAttribute(new Float32Array(cap), 1).setUsage(DynamicDrawUsage) as InstancedBufferAttribute;
    g.setAttribute('tint', this.col);
    g.setAttribute('rot', this.info);
    this.mesh = new InstancedMesh(g, new ShaderMaterial({
      transparent: true, depthWrite: false, blending: additive ? AdditiveBlending : NormalBlending,
      uniforms: { map: { value: map }, dens: { value: FOG_DENSITY } }, defines: additive ? { ADD: 1 } : {},
      vertexShader: `attribute vec4 tint; attribute float rot; varying vec2 vUv, vQ; varying vec4 vC; varying vec3 vW;
        void main(){ vUv = uv; vQ = position.xy * 2.0; vC = tint; vec4 c = viewMatrix * vec4(instanceMatrix[3].xyz, 1.0); float s = instanceMatrix[0][0];
          float cs = cos(rot), sn = sin(rot); c.xy += mat2(cs, sn, -sn, cs) * position.xy * s; vW = instanceMatrix[3].xyz; gl_Position = projectionMatrix * c;
          if (tint.a <= 0.0) gl_Position = vec4(2.0, 2.0, 2.0, 1.0); }`,
      fragmentShader: `${ATMOSPHERE_GLSL} uniform sampler2D map; uniform float dens; varying vec2 vUv, vQ; varying vec4 vC; varying vec3 vW;
        void main(){
          #ifdef ADD
            float r = length(vQ); float a = smoothstep(1.0, 0.0, r); a = a * a * (0.6 + 0.8 * texture2D(map, vUv).g);
            gl_FragColor = vec4(vC.rgb * vC.a * a * exp(-length(vW - cameraPosition) * dens * 0.6), 1.0);
          #else
            vec4 t = texture2D(map, vUv); float a = t.b * vC.a; if (a < 0.004) discard;
            float li = 0.62 + 0.75 * t.r * (0.6 + 0.4 * vQ.y);
            gl_FragColor = vec4(aerial(vC.rgb * li, vW - cameraPosition, cameraPosition.y, dens), a);
          #endif
        }`,
    }), cap);
    this.mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = additive ? 9 : 8;
    const m = this.mesh.instanceMatrix.array;
    m.fill(0);
    for (let i = 0; i < cap; i++) m[i * 16 + 15] = 1;
  }

  /** Uses only part of the pool, so a phone neither simulates, uploads nor draws the rest. */
  setLimit(k: number) {
    this.live = Math.max(1, Math.round(this.cap * k));
    this.next %= this.live;
    this.mesh.count = this.live;
    for (let i = this.live; i < this.cap; i++) this.d[i * Pool.N + 7] = 0;
  }

  emit(e: Emit) {
    const o = this.next * Pool.N, d = this.d;
    this.next = (this.next + 1) % this.live;
    d[o] = e.p.x; d[o + 1] = e.p.y; d[o + 2] = e.p.z;
    d[o + 3] = e.v?.x ?? 0; d[o + 4] = e.v?.y ?? 0; d[o + 5] = e.v?.z ?? 0;
    d[o + 6] = 0; d[o + 7] = e.life; d[o + 8] = e.size; d[o + 9] = e.grow ?? 0; d[o + 10] = e.drag ?? 0; d[o + 11] = e.g ?? 0;
    d[o + 12] = e.r; d[o + 13] = e.gr; d[o + 14] = e.b; d[o + 15] = e.a ?? 1; d[o + 16] = Math.random() * 6.28; d[o + 17] = e.fadeIn ?? 0;
  }

  update(dt: number) {
    const d = this.d, m = this.mesh.instanceMatrix.array, c = this.col.array, r = this.info.array;
    for (let i = 0; i < this.live; i++) {
      const o = i * Pool.N, k = i * 16;
      if (d[o + 7] <= 0) { c[i * 4 + 3] = 0; continue; }
      d[o + 6] += dt;
      const t = d[o + 6] / d[o + 7];
      if (t >= 1) { d[o + 7] = 0; c[i * 4 + 3] = 0; continue; }
      const f = Math.exp(-d[o + 10] * dt);
      d[o + 3] *= f; d[o + 4] = d[o + 4] * f - d[o + 11] * dt; d[o + 5] *= f;
      d[o] += d[o + 3] * dt; d[o + 1] += d[o + 4] * dt; d[o + 2] += d[o + 5] * dt;
      const s = d[o + 8] + d[o + 9] * (1 - Math.exp(-t * 3)) * 1.05;
      m[k] = m[k + 5] = m[k + 10] = s; m[k + 12] = d[o]; m[k + 13] = d[o + 1]; m[k + 14] = d[o + 2];
      const fi = d[o + 17] > 0 ? Math.min(1, t / d[o + 17]) : 1;
      c[i * 4] = d[o + 12]; c[i * 4 + 1] = d[o + 13]; c[i * 4 + 2] = d[o + 14]; c[i * 4 + 3] = d[o + 15] * (1 - t) * (1 - t * 0.4) * fi;
      r[i] = d[o + 16] + t * 0.8;
    }
    for (const [a, n] of [[this.mesh.instanceMatrix, 16], [this.col, 4], [this.info, 1]] as const) { a.clearUpdateRanges(); a.addUpdateRange(0, this.live * n); }
    this.mesh.instanceMatrix.needsUpdate = this.col.needsUpdate = this.info.needsUpdate = true;
  }
}

interface Chunk { p: Vector3; v: Vector3; q: Quaternion; w: Vector3; life: number; s: number; smoke: number }
const rnd = (s: number) => (Math.random() - 0.5) * 2 * s;
const v = new Vector3(), p = new Vector3();

/** Fire, smoke, spray, sparks, flares and tumbling wreckage. */
export class ParticleSystem {
  readonly root = new Group();
  private fire: Pool;
  private smoke: Pool;
  private chunks: Chunk[] = [];
  private chunkMesh: InstancedMesh;
  private flares: { p: Vector3; v: Vector3; life: number }[] = [];
  private lights: PointLight[] = [];
  private M = new Matrix4();
  private S = new Vector3();
  private density = 1;

  constructor() {
    const map = puffTexture(128);
    this.fire = new Pool(2600, map, true);
    this.smoke = new Pool(3400, map, false);
    this.chunkMesh = new InstancedMesh(new BoxGeometry(1, 0.16, 0.7), new MeshStandardMaterial({ color: 0x3a3c3f, metalness: 0.8, roughness: 0.45 }), 160);
    this.chunkMesh.frustumCulled = false;
    this.chunkMesh.count = 0;
    this.root.add(this.smoke.mesh, this.fire.mesh, this.chunkMesh);
    for (let i = 0; i < 2; i++) { const l = new PointLight(0xffa050, 0, 650, 1.7); this.lights.push(l); this.root.add(l); }
  }

  /** 0..1: how many sprites and pieces of wreckage the graphics preset allows. */
  setDensity(k: number) { this.density = k; this.fire.setLimit(k); this.smoke.setLimit(k); this.chunks.length = Math.min(this.chunks.length, this.maxChunks); }
  private get maxChunks() { return Math.round(160 * this.density); }

  private n = (k: number) => Math.max(1, Math.round(k * this.density));

  flash(at: Vector3, power: number) {
    const l = this.lights.reduce((a, b) => (a.intensity < b.intensity ? a : b));
    l.position.copy(at);
    l.intensity = power;
  }

  explosion(at: Vector3, vel: Vector3, big: boolean) {
    const s = big ? 1 : 0.42, carry = v.copy(vel).multiplyScalar(0.35).clone();
    this.flash(at, big ? 26000 : 9000);
    this.fire.emit({ p: at, life: 0.16, size: 95 * s, r: 9, gr: 6.5, b: 4 });
    this.fire.emit({ p: at, v: carry, life: 0.5, size: 30 * s, grow: 60 * s, r: 5, gr: 2.2, b: 0.7 });
    for (let i = 0; i < this.n(big ? 34 : 12); i++) this.fire.emit({ p: p.copy(at), v: v.set(rnd(46), rnd(46), rnd(46)).multiplyScalar(s).add(carry), life: 0.45 + Math.random() * 0.75, size: 11 * s, grow: 22 * s, drag: 2.2, r: 5.2, gr: 1.55 + Math.random(), b: 0.3 });
    for (let i = 0; i < this.n(big ? 34 : 12); i++) { const g = 0.05 + Math.random() * 0.1; this.smoke.emit({ p: p.copy(at), v: v.set(rnd(34), rnd(34) + 5, rnd(34)).multiplyScalar(s).add(carry), life: 2.2 + Math.random() * 3.2, size: 11 * s, grow: 48 * s, drag: 1.5, r: g, gr: g * 0.95, b: g * 0.92, a: 0.85, fadeIn: 0.06 }); }
    for (let i = 0; i < this.n(big ? 46 : 16); i++) this.fire.emit({ p: p.copy(at), v: v.set(rnd(150), rnd(150), rnd(150)).add(carry), life: 0.5 + Math.random() * 1.1, size: 1.5, drag: 0.8, g: 22, r: 9, gr: 4.4, b: 1.2 });
    if (big) for (let i = 0; i < this.n(16) && this.chunks.length < this.maxChunks; i++) this.chunks.push({ p: at.clone(), v: new Vector3(rnd(75), rnd(60) + 15, rnd(75)).add(carry).addScaledVector(vel, 0.25), q: new Quaternion().random(), w: new Vector3(rnd(9), rnd(9), rnd(9)), life: 5 + Math.random() * 3, s: 0.6 + Math.random() * 2.6, smoke: i < 6 ? 1 : 0 });
  }

  splash(at: Vector3, big: boolean) {
    const s = big ? 1 : 0.16;
    for (let i = 0; i < this.n(big ? 52 : 5); i++) {
      const h = Math.random();
      this.smoke.emit({ p: p.copy(at).setY(0.5), v: v.set(rnd(17 * (1.2 - h)), 14 + h * 62, rnd(17 * (1.2 - h))).multiplyScalar(big ? 1 : 0.4), life: 1.3 + h * 2, size: 7 * s + 0.6, grow: 24 * s + 1, drag: 0.9, g: 24, r: 0.72, gr: 0.76, b: 0.8, a: 0.72 });
    }
    if (big) for (let i = 0; i < this.n(26); i++) { const a = Math.random() * 6.28; this.smoke.emit({ p: p.copy(at).setY(1), v: v.set(Math.cos(a) * 34, 2, Math.sin(a) * 34), life: 2.4, size: 9, grow: 20, drag: 1.5, r: 0.7, gr: 0.74, b: 0.77, a: 0.5 }); }
  }

  sparks(at: Vector3) {
    for (let i = 0; i < 7; i++) this.fire.emit({ p: at, v: v.set(rnd(40), rnd(40), rnd(40)), life: 0.16 + Math.random() * 0.25, size: 1.3, r: 9, gr: 6, b: 2.4 });
    this.fire.emit({ p: at, life: 0.09, size: 6, r: 6, gr: 4.4, b: 2 });
    this.smoke.emit({ p: at, life: 0.7, size: 2, grow: 5, r: 0.2, gr: 0.2, b: 0.2, a: 0.5 });
  }
  muzzle(at: Vector3, vel: Vector3) { this.fire.emit({ p: at, v: vel, life: 0.045, size: 2.6, r: 7, gr: 4.4, b: 1.7 }); }
  flare(at: Vector3, vel: Vector3) { for (const s of [-1, 1]) this.flares.push({ p: at.clone(), v: vel.clone().add(new Vector3(s * 14 + rnd(6), rnd(6), rnd(6))), life: 3.4 }); }
  missileTrail(at: Vector3) {
    this.fire.emit({ p: at, life: 0.07, size: 3.8, r: 7, gr: 3.4, b: 1.1 });
    this.smoke.emit({ p: at, v: v.set(rnd(1.5), rnd(1.5), rnd(1.5)), life: 2.1 + Math.random(), size: 1.8, grow: 7, r: 0.75, gr: 0.72, b: 0.7, a: 0.55 });
  }
  damageSmoke(at: Vector3, vel: Vector3, critical: boolean) {
    const g = critical ? 0.045 : 0.22;
    this.smoke.emit({ p: at, v: v.copy(vel).multiplyScalar(0.15), life: 1.7, size: 2.4, grow: 11, drag: 1, r: g, gr: g, b: g, a: critical ? 0.75 : 0.35 });
    if (critical) this.fire.emit({ p: at, v: v.copy(vel).multiplyScalar(0.7), life: 0.2, size: 4.5, r: 4.4, gr: 1.4, b: 0.25 });
  }
  steam(at: Vector3) { this.smoke.emit({ p: p.set(at.x + rnd(1), at.y - 2, at.z + rnd(1)), v: v.set(rnd(3), 2.4, rnd(3)), life: 2 + Math.random() * 1.6, size: 2.6, grow: 12, drag: 0.6, r: 0.8, gr: 0.8, b: 0.8, a: 0.42 }); }
  vapour(at: Vector3, vel: Vector3) { this.smoke.emit({ p: at, v: v.copy(vel).multiplyScalar(0.92), life: 0.2, size: 4, grow: 4, r: 0.8, gr: 0.82, b: 0.86, a: 0.2 }); }

  update(dt: number) {
    for (const l of this.lights) l.intensity *= Math.exp(-7 * dt);
    this.flares = this.flares.filter((f) => {
      f.life -= dt;
      f.v.multiplyScalar(1 - 1.1 * dt); f.v.y -= 9.81 * dt; f.p.addScaledVector(f.v, dt);
      this.fire.emit({ p: f.p, life: 0.08, size: 7.5, r: 9, gr: 6.5, b: 4.4 });
      if (Math.random() < 0.7) this.smoke.emit({ p: f.p, life: 1.6, size: 1.4, grow: 5, r: 0.7, gr: 0.7, b: 0.7, a: 0.4 });
      return f.life > 0 && f.p.y > 0;
    });
    this.chunks = this.chunks.filter((c) => {
      c.life -= dt; c.v.multiplyScalar(1 - 0.35 * dt); c.v.y -= 9.81 * dt; c.p.addScaledVector(c.v, dt);
      const w = c.w.length();
      c.q.multiply(new Quaternion().setFromAxisAngle(v.copy(c.w).divideScalar(w || 1), w * dt));
      if (c.smoke && Math.random() < 0.75) { this.smoke.emit({ p: c.p, life: 1.7, size: 1.6, grow: 8, r: 0.07, gr: 0.07, b: 0.07, a: 0.6 }); this.fire.emit({ p: c.p, life: 0.16, size: 3, r: 5, gr: 1.7, b: 0.3 }); }
      if (c.p.y < 0) { this.splash(c.p, false); return false; }
      return c.life > 0;
    });
    this.chunkMesh.count = this.chunks.length;
    this.chunks.forEach((c, i) => this.chunkMesh.setMatrixAt(i, this.M.compose(c.p, c.q, this.S.setScalar(c.s))));
    this.chunkMesh.instanceMatrix.needsUpdate = true;
    this.fire.update(dt);
    this.smoke.update(dt);
  }
}
export type { Team };
