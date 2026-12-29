import { Group, Mesh, MeshStandardMaterial, Vector3 } from 'three';
import type { MissileState } from '../sim/types';
import { buildMissileGeometry } from './JetGeometry';
import type { ParticleSystem } from './ParticleSystem';

/** Draws every missile in flight and lays its smoke at an even spacing, whatever the frame rate. */
export class Missiles {
  readonly root = new Group();
  private pool: Mesh[] = [];
  private last = new Map<number, Vector3>();
  private d = new Vector3();
  private geo = buildMissileGeometry();
  private mat = new MeshStandardMaterial({ color: 0xd8dbdd, roughness: 0.4, metalness: 0.2 });

  constructor(private fx: ParticleSystem) {}

  update(list: MissileState[]) {
    while (this.pool.length < list.length) { const m = new Mesh(this.geo, this.mat); this.pool.push(m); this.root.add(m); }
    this.pool.forEach((m, i) => {
      const s = list[i];
      m.visible = !!s;
      if (!s) return;
      m.position.copy(s.rpos);
      m.lookAt(this.d.copy(s.rpos).sub(s.vel)); // geometry points along -Z
      let from = this.last.get(s.id);
      if (!from) this.last.set(s.id, (from = s.rpos.clone()));
      const gap = from.distanceTo(s.rpos), n = Math.min(12, Math.floor(gap / 5));
      for (let k = 1; k <= n; k++) this.fx.missileTrail(this.d.lerpVectors(from, s.rpos, k / n));
      if (n) from.copy(s.rpos);
    });
    if (this.last.size > 40) { const live = new Set(list.map((m) => m.id)); for (const id of this.last.keys()) if (!live.has(id)) this.last.delete(id); }
  }
}
