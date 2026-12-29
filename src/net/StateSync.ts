import { Quaternion, Vector3 } from 'three';
import { DT, GUN, INTERP_DELAY, TICK_RATE } from '../sim/constants';
import { stepJet } from '../sim/flightModel';
import { gunReady, makeJet, muzzle } from '../sim/World';
import type { InputFrame, JetState, MatchState, SimEvent, Team, WorldView } from '../sim/types';
import { applyJet, applyMe, type Snapshot } from './protocol';

const p0 = new Vector3(), p1 = new Vector3(), v0 = new Vector3(), v1 = new Vector3();
const q0 = new Quaternion(), q1 = new Quaternion();

/**
 * Client half of the netcode.
 *  - Own jet: predicted immediately, then corrected by replaying unacknowledged input on top of
 *    each server snapshot. Small corrections are blended away instead of snapping.
 *  - Everyone else: drawn 100 ms in the past, interpolated between two real snapshots.
 */
export class StateSync implements WorldView {
  jets: JetState[];
  missiles: WorldView['missiles'] = [];
  match: MatchState;
  correction = 0; // last prediction error in metres, for the net test
  private snaps: Snapshot[] = [];
  private pending: InputFrame[] = [];
  private events: SimEvent[] = [];
  private queued: { at: number; e: SimEvent }[] = [];
  private clock = 0; // estimated server time, seconds
  private synced = false;
  private err = new Vector3();
  private prevP = new Vector3();
  private prevQ = new Quaternion();
  private round = 0;

  constructor(roster: { id: number; team: Team; slot: number; name: string; bot: boolean }[], readonly me: number) {
    this.jets = roster.map((r) => makeJet(r.id, r.team, r.slot, r.name, r.bot));
    this.match = {
      phase: 'launch', round: 1, wins: [0, 0], phaseTime: 0, roundTime: 0,
      doctrine: ['together', 'together'], lastWinner: -1, matchWinner: -1, endReason: '',
    };
  }

  /** Server tick currently on screen for other aircraft. Sent with input for lag compensation. */
  get viewTick() { return Math.max(0, Math.floor((this.clock - INTERP_DELAY) * TICK_RATE)); }

  receive(s: Snapshot, ping: number) {
    const now = s.tick / TICK_RATE;
    if (!this.synced || Math.abs(now - this.clock) > 0.5) { this.clock = now; this.synced = true; }
    else this.clock += (now - this.clock) * 0.08;
    this.snaps.push(s);
    if (this.snaps.length > 40) this.snaps.shift();

    this.match = { ...s.match };
    s.names.forEach((n, k) => { this.jets[k].name = n; this.jets[k].stats = s.stats[k]; });
    // World events wait until the interpolated picture catches up with them.
    for (const e of s.events) {
      const mine = 'by' in e && e.by === this.me;
      if (e.t === 'shot' && mine) continue; // already predicted locally
      this.queued.push({ at: mine ? 0 : now, e });
    }

    const j = this.jets[this.me];
    if (!j || !s.me) return;
    const newRound = s.match.round !== this.round;
    this.round = s.match.round;
    this.pending = this.pending.filter((i) => i.seq > s.ack);
    const before = p0.copy(j.pos).clone();
    applyMe(j, s.me);
    let t = s.match.roundTime;
    for (const i of this.pending) stepJet(j, i, DT, (t += DT), this.match.doctrine[j.team]);
    if (newRound || j.mode === 'deck' || j.mode === 'dead') {
      this.err.set(0, 0, 0);
      this.prevP.copy(j.pos);
      this.prevQ.copy(j.quat);
    } else {
      this.correction = before.distanceTo(j.pos);
      this.err.add(before.sub(j.pos));
      if (this.err.length() > 60) this.err.set(0, 0, 0);
      this.prevP.copy(j.pos).addScaledVector(j.vel, -DT);
    }
    void ping;
  }

  /** One predicted tick of the local aircraft. */
  predict(i: InputFrame) {
    const j = this.jets[this.me];
    this.pending.push(i);
    if (this.pending.length > 120) this.pending.shift();
    if (!j) return;
    this.prevP.copy(j.pos);
    this.prevQ.copy(j.quat);
    stepJet(j, i, DT, this.match.roundTime + this.pending.length * DT, this.match.doctrine[j.team]);
    if (gunReady(j, i)) {
      j.gunCd += 1 / GUN.rate;
      j.ammo--;
      const p = new Vector3(), v = new Vector3();
      muzzle(j, Math.random, p, v);
      this.events.push({ t: 'shot', by: j.id, p: p.toArray(), v: v.toArray() });
    }
  }

  /** Fills the drawing poses for this frame and returns the events that are now due. */
  sample(dt: number, alpha: number): SimEvent[] {
    this.clock += dt;
    this.match.roundTime += dt;
    this.match.phaseTime += dt;
    const at = this.clock - INTERP_DELAY;
    const tick = at * TICK_RATE;

    let k = this.snaps.length - 1;
    while (k > 0 && this.snaps[k - 1].tick > tick) k--;
    const b = this.snaps[k], a = this.snaps[Math.max(0, k - 1)];
    if (b) {
      const span = Math.max(1, b.tick - a.tick) * DT;
      const u = a === b ? 1 : Math.min(1.6, Math.max(0, (tick - a.tick) / (b.tick - a.tick)));
      for (const j of this.jets) {
        if (j.id === this.me) continue;
        const A = a.jets[j.id], B = b.jets[j.id];
        applyJet(j, u >= 1 ? B : A);
        p0.fromArray(A, 1); p1.fromArray(B, 1);
        v0.fromArray(A, 8); v1.fromArray(B, 8);
        q0.fromArray(A, 4); q1.fromArray(B, 4);
        if (p0.distanceTo(p1) > 400 || a.match.round !== b.match.round) { j.pos.copy(p1); j.quat.copy(q1); }
        else {
          hermite(p0, v0, p1, v1, span, u, j.pos);
          j.quat.slerpQuaternions(q0, q1, u);
        }
        j.vel.lerpVectors(v0, v1, Math.min(1, u));
        j.rpos.copy(j.pos);
        j.rquat.copy(j.quat);
      }
      this.missiles = b.missiles.map((m) => {
        const A = a.missiles.find((x) => x[0] === m[0]) ?? m;
        const pos = new Vector3(m[3], m[4], m[5]), vel = new Vector3(m[6], m[7], m[8]);
        if (A !== m) pos.lerpVectors(p0.set(A[3], A[4], A[5]), p1.copy(pos), Math.min(1.5, u));
        return { id: m[0], owner: m[1], target: m[2], pos, vel, life: 1, rpos: pos };
      });
    }

    const j = this.jets[this.me];
    if (j) {
      this.err.multiplyScalar(Math.exp(-9 * dt));
      j.rpos.lerpVectors(this.prevP, j.pos, alpha).add(this.err);
      j.rquat.slerpQuaternions(this.prevQ, j.quat, alpha);
      if (j.lock > 0 && j.target >= 0 && this.jets[j.target].mode === 'dead') j.lock = 0;
    }
    const due = this.events;
    this.events = [];
    this.queued = this.queued.filter((x) => (x.at <= at ? (due.push(x.e), false) : true));
    return due;
  }
}

function hermite(a: Vector3, va: Vector3, b: Vector3, vb: Vector3, span: number, u: number, out: Vector3) {
  if (u > 1) return out.copy(b).addScaledVector(vb, (u - 1) * span); // starved: dead-reckon briefly
  const u2 = u * u, u3 = u2 * u;
  return out.set(0, 0, 0)
    .addScaledVector(a, 2 * u3 - 3 * u2 + 1).addScaledVector(va, (u3 - 2 * u2 + u) * span)
    .addScaledVector(b, -2 * u3 + 3 * u2).addScaledVector(vb, (u3 - u2) * span);
}
