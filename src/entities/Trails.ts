import { BufferAttribute, BufferGeometry, DoubleSide, DynamicDrawUsage, Mesh, ShaderMaterial, Vector3 } from 'three';
import type { JetState } from '../sim/types';

const LEN = 46, STEP = 0.028;
const a = new Vector3(), side = new Vector3(), dir = new Vector3();

/** Condensation ribbons that stream off the wingtips in hard turns. One mesh for all aircraft. */
export class WingtipTrails {
  readonly mesh: Mesh;
  private hist: { p: Vector3; a: number }[][];
  private pos: BufferAttribute;
  private al: BufferAttribute;
  private t = 0;

  constructor(private jets: number) {
    const ribbons = jets * 2, g = new BufferGeometry(), idx: number[] = [];
    this.hist = Array.from({ length: ribbons }, () => Array.from({ length: LEN }, () => ({ p: new Vector3(), a: 0 })));
    this.pos = new BufferAttribute(new Float32Array(ribbons * LEN * 6), 3).setUsage(DynamicDrawUsage) as BufferAttribute;
    this.al = new BufferAttribute(new Float32Array(ribbons * LEN * 2), 1).setUsage(DynamicDrawUsage) as BufferAttribute;
    for (let r = 0; r < ribbons; r++) for (let k = 0; k < LEN - 1; k++) { const o = (r * LEN + k) * 2; idx.push(o, o + 1, o + 2, o + 1, o + 3, o + 2); }
    g.setAttribute('position', this.pos); g.setAttribute('al', this.al); g.setIndex(idx);
    this.mesh = new Mesh(g, new ShaderMaterial({
      transparent: true, depthWrite: false, side: DoubleSide,
      vertexShader: 'attribute float al; varying float vA; void main(){ vA = al; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: 'varying float vA; void main(){ gl_FragColor = vec4(vec3(0.92, 0.90, 0.90), vA); }',
    }));
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 8;
  }

  update(jets: JetState[], dt: number, cam: Vector3) {
    this.t += dt;
    const push = this.t >= STEP;
    if (push) this.t = 0;
    for (let i = 0; i < Math.min(jets.length, this.jets); i++) {
      const j = jets[i];
      const strength = j.mode === 'air' ? Math.min(0.55, Math.max(0, (Math.abs(j.g) - 3.4) * 0.13)) : 0;
      for (let s = 0; s < 2; s++) {
        const h = this.hist[i * 2 + s];
        a.set(s ? 6.4 : -6.4, 0.05, 4.3).applyQuaternion(j.rquat).add(j.rpos);
        if (h[0].p.distanceToSquared(a) > 40000) for (const x of h) { x.p.copy(a); x.a = 0; }
        if (push) { const old = h.pop()!; old.p.copy(h[0].p); old.a = h[0].a; h.splice(1, 0, old); }
        h[0].p.copy(a); h[0].a = strength;
        for (let k = 0; k < LEN; k++) {
          const c = h[k], n = h[Math.min(LEN - 1, k + 1)], o = (i * 2 + s) * LEN + k;
          dir.subVectors(c.p, n.p);
          side.subVectors(cam, c.p).cross(dir);
          const l = side.length(), w = 0.09 + k * 0.011;
          side.multiplyScalar(l > 1e-4 ? w / l : 0);
          this.pos.setXYZ(o * 2, c.p.x + side.x, c.p.y + side.y, c.p.z + side.z);
          this.pos.setXYZ(o * 2 + 1, c.p.x - side.x, c.p.y - side.y, c.p.z - side.z);
          const al = c.a * (1 - k / LEN) ** 1.5;
          this.al.setX(o * 2, al); this.al.setX(o * 2 + 1, al);
        }
      }
    }
    this.pos.needsUpdate = this.al.needsUpdate = true;
  }
}
