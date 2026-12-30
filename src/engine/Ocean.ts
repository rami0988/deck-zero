import { BufferAttribute, BufferGeometry, Color, InstancedBufferAttribute, InstancedMesh, Matrix4, Mesh, PlaneGeometry, Quaternion, ShaderMaterial, Vector3, Vector4 } from 'three';
import { makeRng } from '../sim/math';
import { carrierPos, ISLANDS, terrainHeight } from '../sim/worldgen';
import type { Team } from '../sim/types';
import { ATMOSPHERE_GLSL, FOG_DENSITY } from './Atmosphere';
import type { PlanarReflections } from './PlanarReflections';
import { foamTexture, waterNormal } from './ProceduralPBR';

/** direction (degrees), wavelength (m), amplitude (m), steepness */
const WAVES: [number, number, number, number][] = [[18, 148, 0.95, 0.5], [-24, 91, 0.6, 0.55], [52, 57, 0.36, 0.6], [-58, 34, 0.22, 0.6], [8, 21, 0.13, 0.6], [81, 13, 0.08, 0.6]];
const WAVE_GLSL = `
  uniform float time;
  const int NW = ${WAVES.length};
  vec4 waveD(int i) { ${WAVES.map(([a, l, h, q], i) => {
    const k = (2 * Math.PI) / l, r = (a * Math.PI) / 180;
    return `if (i == ${i}) return vec4(${Math.cos(r).toFixed(5)}, ${Math.sin(r).toFixed(5)}, ${k.toFixed(6)}, ${h.toFixed(3)}); // q ${q}`;
  }).join('\n    ')}
    return vec4(0.0); }
  float waveQ(int i) { ${WAVES.map((w, i) => `if (i == ${i}) return ${(w[3] / (((2 * Math.PI) / w[1]) * w[2] * WAVES.length)).toFixed(4)};`).join(' ')} return 0.0; }
  /* Bends the wave fronts so long swells never line up into a visible grid. */
  vec2 bend(vec2 p) { return p + 17.0 * vec2(sin(p.y / 211.0 + sin(p.x / 397.0)), sin(p.x / 257.0 + 1.7 * sin(p.y / 331.0))) + 5.0 * vec2(sin(p.y / 47.0), sin(p.x / 61.0 + 2.0)); }
  /* Sum of Gerstner waves: circular motion pulls the crests sharp and leaves the troughs flat. */
  vec3 gerstner(vec2 p) {
    vec3 o = vec3(0.0); p = bend(p);
    for (int i = 0; i < NW; i++) { vec4 w = waveD(i); float ph = w.z * dot(w.xy, p) + time * sqrt(9.81 * w.z);
      o += vec3(waveQ(i) * w.w * w.xy * cos(ph), w.w * sin(ph)).xzy; }
    return o;
  }
  vec3 gerstnerNormal(vec2 p, float dist) {
    vec3 n = vec3(0.0, 1.0, 0.0); p = bend(p);
    for (int i = 0; i < NW; i++) { vec4 w = waveD(i); float ph = w.z * dot(w.xy, p) + time * sqrt(9.81 * w.z);
      float keep = 1.0 - smoothstep(0.2, 1.0, dist * w.z * 0.0042); float a = w.z * w.w * keep;
      n.xz -= w.xy * a * cos(ph); n.y -= waveQ(i) * a * sin(ph); }
    return normalize(n);
  }`;

function radialGrid(rings: number, spokes: number, inner: number, outer: number): BufferGeometry {
  const pos = new Float32Array((rings + 1) * spokes * 3 + 3), idx: number[] = [];
  let p = 3;
  for (let r = 0; r <= rings; r++) {
    const rad = inner * Math.pow(outer / inner, r / rings);
    for (let s = 0; s < spokes; s++) { const a = ((s + (r % 2) * 0.5) / spokes) * Math.PI * 2; pos[p++] = Math.cos(a) * rad; pos[p++] = 0; pos[p++] = Math.sin(a) * rad; }
  }
  const at = (r: number, s: number) => 1 + r * spokes + (s % spokes);
  for (let s = 0; s < spokes; s++) idx.push(0, at(0, s + 1), at(0, s));
  for (let r = 0; r < rings; r++) for (let s = 0; s < spokes; s++) idx.push(at(r, s), at(r, s + 1), at(r + 1, s), at(r, s + 1), at(r + 1, s + 1), at(r + 1, s));
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(pos, 3));
  g.setIndex(idx);
  return g;
}

export class Ocean {
  readonly mesh: Mesh;
  readonly foam: InstancedMesh;
  private mat: ShaderMaterial;
  private foamMat: ShaderMaterial;
  private v = new Vector3();
  private carrierFoam = 0;

  constructor(refl: PlanarReflections) {
    const foamTex = foamTexture();
    this.mat = new ShaderMaterial({
      defines: { MIRROR: 1 },
      uniforms: {
        time: { value: 0 }, refl: { value: refl.target.texture }, reflMat: { value: refl.matrix },
        nMap: { value: waterNormal() }, foamMap: { value: foamTex }, ships: { value: [new Vector4(), new Vector4()] },
        deep: { value: new Color(0.004, 0.030, 0.055) }, scatter: { value: new Color(0.012, 0.115, 0.125) }, dens: { value: FOG_DENSITY },
      },
      vertexShader: `${WAVE_GLSL}
        uniform mat4 reflMat; varying vec4 vRefl; varying vec3 vW; varying vec2 vB; varying float vH;
        void main() {
          vec3 w = (modelMatrix * vec4(position, 1.0)).xyz; vB = w.xz;
          float d = length(w.xz - cameraPosition.xz);
          vec3 o = gerstner(w.xz) * (1.0 - smoothstep(500.0, 2600.0, d));
          vH = o.y; vRefl = reflMat * vec4(w.x, 0.0, w.z, 1.0); vW = w + o;
          gl_Position = projectionMatrix * viewMatrix * vec4(vW, 1.0);
        }`,
      fragmentShader: `${ATMOSPHERE_GLSL}${WAVE_GLSL}
        uniform sampler2D refl, nMap, foamMap; uniform vec4 ships[2]; uniform vec3 deep, scatter; uniform float dens;
        varying vec4 vRefl; varying vec3 vW; varying vec2 vB; varying float vH;
        vec2 rip(vec2 uv) { return texture2D(nMap, uv).xy * 2.0 - 1.0; }
        void main() {
          vec3 toP = vW - cameraPosition; float dist = length(toP); vec3 V = -toP / dist;
          vec3 N = gerstnerNormal(vB, dist);
          float near = exp(-dist / 260.0), mid = exp(-dist / 1500.0), far = exp(-dist / 6500.0);
          vec2 r = (rip(vB / 9.0 + time * vec2(0.05, 0.03)) + rip(vB / 13.7 - time * vec2(0.02, 0.045))) * 0.16 * near
                 + (rip(vB / 47.0 + time * vec2(0.012, 0.018)) + rip(vB.yx / 71.0 - time * 0.011)) * 0.13 * mid
                 + (rip(vB / 390.0 + time * 0.002) + rip(vB.yx / 673.0)) * 0.08 * far;
          N = normalize(N + vec3(r.x, 0.0, r.y));
          float nv = max(dot(N, V), 0.02);
          // Schlick Fresnel, softened with distance because we no longer resolve each wave facet.
          float rough = mix(0.07, 0.30, 1.0 - mid);
          float F = 0.02 + 0.98 * pow(1.0 - nv, 5.0) * mix(0.96, 0.62, 1.0 - mid);

          vec3 R = reflect(-V, N); R.y = abs(R.y) + 0.02;
          vec3 mirror = atmosphere(normalize(R));
          #ifdef MIRROR
          vec2 ruv = vRefl.xy / vRefl.w + N.xz * mix(0.05, 0.16, clamp(dist / 900.0, 0.0, 1.0)) * vec2(1.0, 0.75);
          vec3 scene = min(texture2D(refl, clamp(ruv, 0.002, 0.998)).rgb, vec3(6.0));
          vec2 e = smoothstep(vec2(0.0), vec2(0.04), ruv) * smoothstep(vec2(0.0), vec2(0.04), 1.0 - ruv);
          mirror = mix(mirror, scene, e.x * e.y);
          #endif

          float crest = clamp(vH * 0.45 + 0.35, 0.0, 1.0);
          vec3 body = deep + scatter * (0.18 + 0.75 * crest * crest * (0.35 + 0.65 * pow(max(dot(-V, SUN), 0.0), 3.0))) * max(SUN.y * 3.0, 0.0);
          body += scatter * 0.22 * pow(nv, 1.5);
          vec3 col = mix(body, mirror, F);

          // Sun glitter (GGX).
          vec3 H = normalize(V + SUN); float nh = max(dot(N, H), 0.0), a2 = pow(rough, 4.0), dn = nh * nh * (a2 - 1.0) + 1.0;
          float spec = a2 / (3.1416 * dn * dn) * (0.02 + 0.98 * pow(1.0 - max(dot(H, V), 0.0), 5.0));
          col += vec3(1.0, 0.70, 0.42) * min(spec * 0.55, 14.0);

          // Whitecaps, then ship wakes.
          float ft = texture2D(foamMap, vB / 31.0 + time * 0.006).r * 0.65 + texture2D(foamMap, vB.yx / 13.0 - time * 0.008).r * 0.5;
          float patchy = texture2D(foamMap, vB / 610.0).r + texture2D(nMap, vB / 1100.0).x;
          float foam = smoothstep(0.75, 1.75, vH) * smoothstep(0.35, 0.95, ft + vH * 0.1) * smoothstep(0.55, 1.0, patchy) * 0.8;
          for (int i = 0; i < 2; i++) {
            vec2 q = (vB - ships[i].xy) * ships[i].z; float back = q.y - 120.0, half_ = 19.0 + max(back, 0.0) * 0.055;
            float edge = abs(abs(q.x) - half_ * 0.9);
            float wake = smoothstep(half_, half_ * 0.35, abs(q.x)) * smoothstep(-30.0, 30.0, back) * exp(-max(back, 0.0) / 420.0);
            wake += smoothstep(7.0 + max(back, 0.0) * 0.02, 0.0, edge) * smoothstep(-280.0, -240.0, back) * exp(-max(back, 0.0) / 750.0) * 0.8;
            float slick = smoothstep(half_ * 1.1, half_ * 0.6, abs(q.x)) * smoothstep(0.0, 200.0, back) * exp(-max(back, 0.0) / 1500.0);
            foam = max(foam, wake * smoothstep(0.12, 0.8, ft + wake * 0.38)); col = mix(col, scatter * 0.9 + mirror * 0.12, slick * 0.30);
          }
          vec3 foamCol = vec3(0.60, 0.62, 0.62) * (0.45 + 0.7 * max(dot(N, SUN), 0.0));
          col = mix(col, foamCol, clamp(foam, 0.0, 0.92) * exp(-dist / 6000.0));
          gl_FragColor = vec4(aerial(col, toP, cameraPosition.y, dens), 1.0);
        }`,
    });
    this.mesh = new Mesh(new BufferGeometry(), this.mat);
    this.mesh.frustumCulled = false;
    this.setDetail(1);

    // Instanced foam: surf breaking round every sea stack, and wash along both hulls.
    const spots: { x: number; z: number; s: number; ship: number }[] = [], rng = makeRng(6);
    for (const i of ISLANDS) {
      const n = Math.round(i.r * 0.42);
      for (let k = 0; k < n; k++) {
        const a = (k / n) * Math.PI * 2, c = Math.cos(a), s = Math.sin(a);
        let r = i.r * 1.24;
        while (r > i.r * 0.4 && terrainHeight(i.x + c * r, i.z + s * r) < -1) r -= 4;
        spots.push({ x: i.x + c * (r + 3 + rng() * 5), z: i.z + s * (r + 3 + rng() * 5), s: 15 + rng() * 20, ship: -1 });
      }
    }
    this.carrierFoam = spots.length;
    for (const ship of [0, 1]) for (const side of [-1, 1]) for (let z = -160; z < 165; z += 7) spots.push({ x: side * (z < -110 ? 6 + (z + 160) * 0.26 : 20.5), z, s: 9 + rng() * 7, ship });
    this.foamMat = new ShaderMaterial({
      transparent: true, depthWrite: false, uniforms: { time: { value: 0 }, map: { value: foamTex }, dens: { value: FOG_DENSITY } },
      vertexShader: `${WAVE_GLSL} attribute float seed; varying vec2 vUv; varying float vS; varying vec3 vW;
        void main(){ vUv = uv; vS = seed; vec3 w = (modelMatrix * instanceMatrix * vec4(position, 1.0)).xyz;
          w += gerstner(w.xz); w.y += 0.45; vW = w; gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0); }`,
      fragmentShader: `${ATMOSPHERE_GLSL} uniform float time, dens; uniform sampler2D map; varying vec2 vUv; varying float vS; varying vec3 vW;
        void main(){ vec2 c = vUv * 2.0 - 1.0; float pulse = 0.65 + 0.35 * sin(time * 0.8 + vS * 40.0);
          float f = texture2D(map, vW.xz / 24.0 + time * 0.012).r + texture2D(map, vW.zx / 11.0 - time * 0.01).r * 0.7;
          float m = smoothstep(1.0, 0.15, length(c)) * pulse; float a = m * smoothstep(0.25, 0.95, f + m * 0.45);
          if (a < 0.01) discard;
          gl_FragColor = vec4(aerial(vec3(0.66, 0.67, 0.66), vW - cameraPosition, cameraPosition.y, dens), a * 0.85); }`,
    });
    const g = new PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
    g.setAttribute('seed', new InstancedBufferAttribute(Float32Array.from(spots, () => rng()), 1));
    this.foam = new InstancedMesh(g, this.foamMat, spots.length);
    this.foam.frustumCulled = false;
    this.foam.renderOrder = 1;
    this.spots = spots;
    const m = new Matrix4(), q = new Quaternion();
    spots.forEach((s, k) => this.foam.setMatrixAt(k, m.compose(this.v.set(s.x, 0, s.z), q, new Vector3(s.s, 1, s.s))));
  }
  private spots: { x: number; z: number; s: number; ship: number }[];

  /** Without the planar pass the sea reflects the sky formula alone, which costs no extra render. */
  setMirror(on: boolean) {
    if (on === 'MIRROR' in this.mat.defines) return;
    if (on) this.mat.defines.MIRROR = 1; else delete this.mat.defines.MIRROR;
    this.mat.needsUpdate = true;
  }

  setDetail(d: number) {
    this.mesh.geometry.dispose();
    this.mesh.geometry = radialGrid(Math.round(210 * d), Math.round(220 * d), 1.5, 60000);
  }

  update(time: number, roundTime: number, cam: Vector3) {
    this.mat.uniforms.time.value = this.foamMat.uniforms.time.value = time;
    this.mesh.position.set(cam.x, 0, cam.z);
    const ships = this.mat.uniforms.ships.value as Vector4[];
    for (const t of [0, 1] as Team[]) { carrierPos(t, roundTime, this.v); ships[t].set(this.v.x, this.v.z, t === 0 ? 1 : -1, 0); }
    const a = this.foam.instanceMatrix.array;
    for (let k = this.carrierFoam; k < this.spots.length; k++) {
      const s = this.spots[k], sh = ships[s.ship];
      a[k * 16 + 12] = sh.x + s.x * sh.z; a[k * 16 + 14] = sh.y + s.z * sh.z;
    }
    this.foam.instanceMatrix.needsUpdate = true;
  }
}
