import { AdditiveBlending, BufferGeometry, CanvasTexture, CircleGeometry, ConeGeometry, DoubleSide, Group, type Material, Mesh, MeshBasicMaterial, MeshPhysicalMaterial, MeshStandardMaterial, Quaternion, ShaderMaterial, SphereGeometry, Vector3 } from 'three';
import { jetTextures } from '../engine/ProceduralPBR';
import { clamp, damp } from '../sim/math';
import type { JetState, Team } from '../sim/types';
import { buildJetGeometry } from './JetGeometry';

let shared: ReturnType<typeof makeShared> | null = null;
function makeShared() {
  const geo = buildJetGeometry();
  const paint = ([0, 1] as Team[]).map((t) => new MeshStandardMaterial({ ...jetTextures(t), roughness: 1, metalness: 1, envMapIntensity: 1.1 }));
  return {
    geo, paint,
    metal: new MeshStandardMaterial({ color: 0x4d4944, roughness: 0.34, metalness: 1, side: DoubleSide }),
    dark: new MeshStandardMaterial({ color: 0x08090a, roughness: 0.9 }),
    stores: new MeshStandardMaterial({ color: 0xc9cdd0, roughness: 0.45, metalness: 0.15 }),
    glass: new MeshPhysicalMaterial({ color: 0x1c1408, roughness: 0.04, metalness: 0.4, transparent: true, opacity: 0.62, envMapIntensity: 2.2, clearcoat: 1 }),
    cockpit: new MeshStandardMaterial({ color: 0x2b3026, roughness: 0.8 }),
    gear: new MeshStandardMaterial({ color: 0xb9bdbf, roughness: 0.5, metalness: 0.4 }),
  };
}
export const jetAssets = () => (shared ??= makeShared());

/** Turbine face seen up the tailpipe: hot core, dark flame-holder rings. */
let burner: CanvasTexture | null = null;
function burnerMap() {
  if (burner) return burner;
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const x = c.getContext('2d')!, g = x.createRadialGradient(64, 64, 4, 64, 64, 64);
  ([[0, '#888'], [0.2, '#fff'], [0.34, '#777'], [0.5, '#f4f4f4'], [0.62, '#666'], [0.8, '#aaa'], [1, '#111']] as [number, string][]).forEach(([a, k]) => g.addColorStop(a, k));
  x.fillStyle = g; x.fillRect(0, 0, 128, 128); x.strokeStyle = 'rgba(0,0,0,.5)'; x.lineWidth = 2;
  for (let k = 0; k < 18; k++) { x.beginPath(); x.moveTo(64, 64); x.lineTo(64 + Math.cos(k / 2.865) * 64, 64 + Math.sin(k / 2.865) * 64); x.stroke(); }
  return (burner = new CanvasTexture(c));
}

/** Afterburner plume: additive HDR cone with shock diamonds that lengthen with thrust. */
export function flameMaterial(): ShaderMaterial {
  return new ShaderMaterial({
    transparent: true, depthWrite: false, blending: AdditiveBlending, side: DoubleSide,
    uniforms: { power: { value: 0 }, time: { value: 0 } },
    vertexShader: 'varying vec2 vUv; varying vec3 vN, vV; void main(){ vUv = uv; vec4 m = modelViewMatrix * vec4(position, 1.0); vN = normalMatrix * normal; vV = -m.xyz; gl_Position = projectionMatrix * m; }',
    fragmentShader: `uniform float power, time; varying vec2 vUv; varying vec3 vN, vV;
      void main(){ float t = 1.0 - vUv.y; float face = pow(abs(dot(normalize(vN), normalize(vV))), 1.6);
        float dia = 0.55 + 0.45 * cos(t * 34.0 - 1.0); dia = mix(1.0, dia * 1.5, smoothstep(0.5, 1.0, power) * (1.0 - t));
        float fl = 0.88 + 0.12 * sin(time * 71.0 + t * 19.0) * sin(time * 113.0);
        vec3 hot = mix(vec3(1.6, 2.4, 6.5), vec3(6.5, 2.0, 0.55), smoothstep(0.0, 0.55, t));
        float a = pow(1.0 - t, 1.7) * face * power * dia * fl;
        gl_FragColor = vec4(hot * a * 1.8, 1.0); }`,
  });
}

/** Visual half of an aircraft. It reads a JetState each frame and never changes it. */
export class Jet {
  readonly root = new Group();
  private flames: Mesh[] = [];
  private glow: MeshBasicMaterial;
  private flameMat = flameMaterial();
  private stabs: [Mesh, Mesh];
  private gear: Mesh;
  private lights: Mesh[] = [];
  private canopy: Mesh;
  private burn = 0;
  private lastQ = new Quaternion();
  private pitchRate = 0;
  private rollRate = 0;
  private dq = new Quaternion();

  constructor(readonly team: Team) {
    const a = jetAssets(), g = a.geo;
    const add = (geo: BufferGeometry, m: Material, shadow = true) => {
      const x = new Mesh(geo, m); x.castShadow = x.receiveShadow = shadow; this.root.add(x); return x;
    };
    add(g.paint, a.paint[team]); add(g.metal, a.metal); add(g.dark, a.dark, false); add(g.stores, a.stores); add(g.pilot, a.cockpit, false);
    this.canopy = add(g.canopy, a.glass, false);
    this.canopy.renderOrder = 6;
    this.stabs = [add(g.stabR, a.paint[team]), add(g.stabL, a.paint[team])];
    this.gear = add(g.gear, a.gear);
    this.glow = new MeshBasicMaterial({ color: 0x000000, fog: false, map: burnerMap() });
    const disc = new CircleGeometry(0.5, 24);
    const cone = new ConeGeometry(0.5, 1, 20, 12, true).rotateX(Math.PI / 2).translate(0, 0, 0.5);
    for (const s of [1, -1]) {
      const d = new Mesh(disc, this.glow); d.position.set(s * 0.72, -0.03, 7.72); this.root.add(d);
      const f = new Mesh(cone, this.flameMat); f.position.set(s * 0.72, -0.03, 8.6); f.renderOrder = 7; f.frustumCulled = false; this.root.add(f); this.flames.push(f);
    }
    const lamp = new SphereGeometry(0.09, 8, 6);
    ([[6.4, 0.12, 2.3, 0.2, 7, 1.2], [-6.4, 0.12, 2.3, 7, 0.3, 0.2], [0, 0.95, 3, 7, 6.5, 6]] as number[][]).forEach(([x, y, z, r, gg, b]) => {
      const m = new MeshBasicMaterial({ fog: false }); m.color.setRGB(r, gg, b);
      const l = new Mesh(lamp, m); l.position.set(x, y, z); this.root.add(l); this.lights.push(l);
    });
  }

  update(j: JetState, dt: number, time: number, firstPerson: boolean) {
    this.root.visible = j.mode !== 'dead';
    if (!this.root.visible) return;
    this.root.position.copy(j.rpos);
    this.root.quaternion.copy(j.rquat);
    this.canopy.visible = !firstPerson;

    // Move the tailplanes from observed motion, so remote jets animate too.
    if (dt > 0) {
      this.dq.copy(this.lastQ).invert().multiply(j.rquat);
      this.pitchRate = damp(this.pitchRate, clamp((this.dq.x * 2) / dt, -2, 2), 10, dt);
      this.rollRate = damp(this.rollRate, clamp((-this.dq.z * 2) / dt, -4, 4), 10, dt);
      this.lastQ.copy(j.rquat);
    }
    const set = (m: Mesh, v: number) => { m.rotation.x = v; m.position.set(0, 0.0, 0); m.position.y = Math.sin(v) * 7; m.position.z = 7 * (1 - Math.cos(v)); };
    set(this.stabs[0], clamp(this.pitchRate * 0.35 - this.rollRate * 0.05, -0.35, 0.35));
    set(this.stabs[1], clamp(this.pitchRate * 0.35 + this.rollRate * 0.05, -0.35, 0.35));

    const up = j.mode === 'air' ? clamp((j.airTime - 1.6) / 1.4, 0, 1) : 0;
    this.gear.visible = up < 1;
    this.gear.position.y = up * 1.7;

    this.burn = damp(this.burn, j.abOn ? 1 : j.throttle * 0.42, j.abOn ? 9 : 5, dt);
    this.flameMat.uniforms.power.value = this.burn;
    this.flameMat.uniforms.time.value = time + j.id;
    for (const f of this.flames) f.scale.set(0.8 + this.burn * 0.25, 0.8 + this.burn * 0.25, 0.8 + this.burn * this.burn * 6.4);
    this.glow.color.setRGB(this.burn * this.burn * 10 + 0.05, this.burn * this.burn * 4 + 0.012, this.burn * this.burn * 1.7);
    this.lights[2].visible = (time * 1.1 + j.id * 0.37) % 1 < 0.08;
  }
  readonly nozzle = (out: Vector3) => out.set(0, 0, 9).applyQuaternion(this.root.quaternion).add(this.root.position);
}
