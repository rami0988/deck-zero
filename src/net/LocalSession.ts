import { Quaternion, Vector3 } from 'three';
import { DT } from '../sim/constants';
import { World } from '../sim/World';
import type { Doctrine, InputFrame, MatchConfig, SimEvent, Team } from '../sim/types';
import type { Session } from './Session';

/** Solo play: the authoritative world runs inside the page. No server needed. */
export class LocalSession implements Session {
  readonly view: World;
  readonly me: number;
  readonly ping = 0;
  readonly online = false;
  fastForward = false;
  private acc = 0;
  private paused = false;
  private frame: InputFrame | null = null;
  private seq = 0;
  private prev: { p: Vector3; q: Quaternion }[];

  constructor(name: string, team: Team, config: MatchConfig, doctrine: Doctrine) {
    this.view = new World([{ controller: 'me', name, team }], config, [doctrine, doctrine]);
    this.me = this.view.jetOf('me');
    this.view.inputs = (id) => (id === this.me && this.frame ? [this.frame] : null);
    this.prev = this.view.jets.map((j) => ({ p: j.pos.clone(), q: j.quat.clone() }));
  }

  setPaused(p: boolean) { this.paused = p; }

  update(dt: number, read: () => InputFrame): SimEvent[] {
    if (this.paused) return [];
    const w = this.view;
    const skip = this.fastForward && w.jets[this.me].mode === 'dead';
    this.acc += Math.min(dt, 0.1) * (skip ? 5 : 1);
    while (this.acc >= DT) {
      this.acc -= DT;
      this.frame = read();
      this.frame.seq = ++this.seq;
      this.frame.viewTick = w.tick + 1;
      w.jets.forEach((j, n) => { this.prev[n].p.copy(j.pos); this.prev[n].q.copy(j.quat); });
      for (const m of w.missiles) m.rpos.copy(m.pos);
      const round = w.match.round;
      w.step();
      if (w.match.round !== round) w.jets.forEach((j, n) => { this.prev[n].p.copy(j.pos); this.prev[n].q.copy(j.quat); });
    }
    const t = this.acc / DT;
    w.jets.forEach((j, n) => {
      j.rpos.lerpVectors(this.prev[n].p, j.pos, t);
      j.rquat.slerpQuaternions(this.prev[n].q, j.quat, t);
    });
    for (const m of w.missiles) m.rpos.copy(m.pos).addScaledVector(m.vel, (t - 1) * DT);
    return w.drainEvents();
  }

  dispose() {}
}
