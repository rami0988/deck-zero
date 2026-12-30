import { DynamicDrawUsage, InstancedBufferAttribute, InstancedMesh, PlaneGeometry, ShaderMaterial, type Vector3 } from 'three';
import { makeRng } from '../sim/math';
import { CLOUDS } from '../sim/worldgen';
import { ATMOSPHERE_GLSL, FOG_DENSITY } from './Atmosphere';
import { puffTexture } from './ProceduralPBR';

interface Puff { x: number; y: number; z: number; s: number; rot: number; h: number; d: number }

/** Thousands of lit, instanced puffs in one draw call, re-sorted back to front as you move. */
export class Clouds {
  readonly mesh: InstancedMesh;
  private puffs: Puff[] = [];
  private info: InstancedBufferAttribute;
  private lastSort = { x: 1e9, y: 0, z: 0 };
  private count = 0;

  constructor() {
    for (const c of CLOUDS) {
      const rng = makeRng(c.seed), n = Math.round(24 + c.r / 14);
      for (let k = 0; k < n; k++) {
        const a = rng() * Math.PI * 2, d = Math.pow(rng(), 0.6), up = rng() * (1 - d * 0.75);
        this.puffs.push({
          x: c.x + Math.cos(a) * d * c.r, y: c.y + (up - 0.12) * c.r * 0.55, z: c.z + Math.sin(a) * d * c.r * 0.8,
          s: c.r * (0.62 + rng() * 0.5) * (1 - d * 0.42), rot: rng() * 6.28, h: up, d: 0,
        });
      }
    }
    // Shuffle so lower quality settings thin every cloud evenly.
    const rng = makeRng(1);
    for (let i = this.puffs.length - 1; i > 0; i--) { const j = (rng() * (i + 1)) | 0; [this.puffs[i], this.puffs[j]] = [this.puffs[j], this.puffs[i]]; }

    const g = new PlaneGeometry(1, 1);
    this.info = new InstancedBufferAttribute(new Float32Array(this.puffs.length * 2), 2);
    g.setAttribute('info', this.info);
    this.mesh = new InstancedMesh(g, new ShaderMaterial({
      transparent: true, depthWrite: false, uniforms: { map: { value: puffTexture() }, dens: { value: FOG_DENSITY } },
      vertexShader: `attribute vec2 info; varying vec2 vUv, vQ; varying vec3 vW; varying float vH, vNear; varying vec3 vR, vU;
        void main(){ vUv = uv; vQ = position.xy * 2.0; vH = info.y;
          vec3 c = instanceMatrix[3].xyz; float s = instanceMatrix[0][0];
          vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]), up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
          float cs = cos(info.x), sn = sin(info.x); vR = right * cs + up * sn; vU = up * cs - right * sn;
          vW = c + (vR * position.x + vU * position.y) * s;
          float d = length(c - cameraPosition); vNear = smoothstep(s * 0.12, s * 0.75, d);
          gl_Position = projectionMatrix * viewMatrix * vec4(vW, 1.0); }`,
      fragmentShader: `${ATMOSPHERE_GLSL} uniform sampler2D map; uniform float dens; varying vec2 vUv, vQ; varying vec3 vW, vR, vU; varying float vH, vNear;
        void main(){
          vec4 t = texture2D(map, vUv); float a = t.b * vNear;
          if (a < 0.012) discard;
          vec3 V = normalize(cameraPosition - vW);
          float z = sqrt(max(0.0, 1.0 - dot(vQ, vQ)));
          vec3 N = normalize(vR * (vQ.x + (t.r - 0.5) * 1.1) + vU * (vQ.y + (t.g - 0.5) * 1.1) + V * (z + 0.25));
          float wrap = clamp(dot(N, SUN) * 0.5 + 0.5, 0.0, 1.0);
          float mu = max(dot(-V, SUN), 0.0);
          vec3 shade = mix(vec3(0.20, 0.27, 0.38), vec3(0.36, 0.44, 0.56), clamp(vH * 1.3 + N.y * 0.3, 0.0, 1.0));
          vec3 c = shade + vec3(0.86, 0.60, 0.40) * wrap * wrap * (0.45 + 0.55 * clamp(vH * 1.6 + 0.2, 0.0, 1.0));
          c += vec3(1.5, 0.95, 0.52) * pow(mu, 10.0) * (1.0 - t.b * 0.8) * 0.9; // silver lining: thin edges scatter light forward
          gl_FragColor = vec4(aerial(c, vW - cameraPosition, cameraPosition.y, dens), a * 0.86);
        }`,
    }), this.puffs.length);
    this.mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 5;
    this.setDensity(1);
  }

  setDensity(k: number) { this.count = Math.floor(this.puffs.length * k); this.lastSort.x = 1e9; }

  update(cam: Vector3) {
    const l = this.lastSort;
    if (Math.abs(cam.x - l.x) + Math.abs(cam.y - l.y) + Math.abs(cam.z - l.z) < 25) return;
    l.x = cam.x; l.y = cam.y; l.z = cam.z;
    const list = this.puffs.slice(0, this.count);
    for (const p of list) p.d = (p.x - cam.x) ** 2 + (p.y - cam.y) ** 2 + (p.z - cam.z) ** 2;
    list.sort((a, b) => b.d - a.d);
    const m = this.mesh.instanceMatrix.array, f = this.info.array;
    list.forEach((p, i) => {
      const o = i * 16;
      m[o] = m[o + 5] = m[o + 10] = p.s; m[o + 12] = p.x; m[o + 13] = p.y; m[o + 14] = p.z; m[o + 15] = 1;
      f[i * 2] = p.rot; f[i * 2 + 1] = p.h;
    });
    this.mesh.count = list.length;
    // Send only the puffs in use to the GPU.
    this.mesh.instanceMatrix.clearUpdateRanges(); this.mesh.instanceMatrix.addUpdateRange(0, list.length * 16);
    this.info.clearUpdateRanges(); this.info.addUpdateRange(0, list.length * 2);
    this.mesh.instanceMatrix.needsUpdate = true;
    this.info.needsUpdate = true;
  }
}
