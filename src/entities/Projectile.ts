import { BoxGeometry, Color, DynamicDrawUsage, InstancedMesh, Matrix4, MeshBasicMaterial, Quaternion, Vector3 } from 'three';
import { GUN } from '../sim/constants';
import type { Team } from '../sim/types';

const Z = new Vector3(0, 0, 1);
/** Tracer rounds: purely visual, one instanced draw call. Damage is decided in the World. */
export class Projectiles {
  readonly mesh: InstancedMesh;
  private list: { p: Vector3; v: Vector3; life: number; team: Team }[] = [];
  private m = new Matrix4();
  private q = new Quaternion();
  private s = new Vector3();
  private d = new Vector3();
  private cols = [new Color(3.2, 6.5, 11), new Color(12, 4.6, 1.3)];

  constructor(private cap = 900) {
    this.mesh = new InstancedMesh(new BoxGeometry(1, 1, 1), new MeshBasicMaterial({ fog: false }), cap);
    this.mesh.setColorAt(0, this.cols[0]);
    this.mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;
  }
  fire(p: Vector3, v: Vector3, team: Team) { if (this.list.length < this.cap) this.list.push({ p, v, life: GUN.life, team }); }
  clear() { this.list = []; }
  /** Ends the tracer nearest to an impact so rounds do not pass through their target. */
  consume(at: Vector3) { const b = this.list.find((x) => x.p.distanceToSquared(at) < 900); if (b) b.life = 0; }

  update(dt: number, cam: Vector3) {
    this.list = this.list.filter((b) => { b.life -= dt; b.v.y -= 9.81 * dt; b.p.addScaledVector(b.v, dt); return b.life > 0 && b.p.y > -2; });
    this.list.forEach((b, i) => {
      // Keep a minimum on-screen thickness so distant tracers stay readable.
      const w = Math.max(0.1, b.p.distanceTo(cam) * 0.0011);
      this.m.compose(b.p, this.q.setFromUnitVectors(Z, this.d.copy(b.v).normalize()), this.s.set(w, w, 15));
      this.mesh.setMatrixAt(i, this.m);
      this.mesh.setColorAt(i, this.cols[b.team]);
    });
    this.mesh.count = this.list.length;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.mesh.instanceColor!.needsUpdate = true;
  }
}
