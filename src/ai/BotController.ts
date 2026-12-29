import { Quaternion, Vector3 } from 'three';
import { ARENA_RADIUS, GUN } from '../sim/constants';
import { clamp, solveLead } from '../sim/math';
import { emptyInput, type Difficulty, type InputFrame, type JetState, type WorldView } from '../sim/types';
import { carrierHeight, launchTime, terrainHeight } from '../sim/worldgen';

export type BotState = 'TAKEOFF' | 'ENGAGE' | 'EVADE' | 'LEAD_TARGET' | 'RECOVER';

interface Skill { aim: number; react: number; stick: number; flare: number; fireCone: number; missileWait: number; gunRange: number }
const SKILL: Record<Difficulty, Skill> = {
  rookie: { aim: 0.03, react: 1.1, stick: 0.62, flare: 0.35, fireCone: 0.03, missileWait: 7, gunRange: 750 },
  veteran: { aim: 0.014, react: 0.55, stick: 0.85, flare: 0.7, fireCone: 0.022, missileWait: 3.5, gunRange: 950 },
  ace: { aim: 0.005, react: 0.25, stick: 1, flare: 0.92, fireCone: 0.016, missileWait: 1.4, gunRange: 1150 },
};

const want = new Vector3(), l = new Vector3(), q = new Quaternion(), aim = new Vector3(), fwd = new Vector3(), rel = new Vector3();

/**
 * Finite state machine: TAKEOFF -> ENGAGE -> LEAD_TARGET, interrupted by EVADE (someone is on
 * me) and RECOVER (about to hit something). It flies through the same InputFrame as a human,
 * so a bot has exactly the aircraft performance a player has.
 */
export class BotController {
  state: BotState = 'TAKEOFF';
  private skill: Skill;
  private wobble = new Vector3();
  private wobbleT = 0;
  private hold = 0; // minimum time left in the current state
  private evadeDir = new Vector3();
  private evadeT = 0;
  private threatFor = 0;
  private flareWait = 0;
  private lockFor = 0;
  private launchDelay = 0;
  private burst = 0;

  constructor(readonly id: number, difficulty: Difficulty, private rng: () => number) {
    this.skill = SKILL[difficulty];
    this.reset();
  }

  reset() {
    this.state = 'TAKEOFF';
    this.launchDelay = 0.3 + this.rng() * 1.2;
    this.hold = this.threatFor = this.flareWait = this.lockFor = this.burst = 0;
  }

  think(j: JetState, w: WorldView, dt: number): InputFrame {
    const i = emptyInput();
    this.hold -= dt;
    this.wobbleT -= dt;
    if (this.wobbleT <= 0) {
      this.wobbleT = 0.4 + this.rng() * 0.6;
      this.wobble.set(this.rng() - 0.5, this.rng() - 0.5, this.rng() - 0.5).multiplyScalar(2 * this.skill.aim);
    }

    const foe = j.target >= 0 ? w.jets[j.target] : undefined;
    this.transition(j, w, foe, dt);

    switch (this.state) {
      case 'TAKEOFF': this.takeoff(j, w, i); break;
      case 'RECOVER': this.recover(j, i); break;
      case 'EVADE': this.evade(j, i, dt); break;
      case 'LEAD_TARGET': this.leadTarget(j, foe!, i, dt); break;
      default: this.engage(j, w, foe, i);
    }
    this.weapons(j, foe, i, dt);
    return i;
  }

  private transition(j: JetState, w: WorldView, foe: JetState | undefined, dt: number) {
    if (j.mode !== 'air') { this.state = 'TAKEOFF'; return; }
    if (this.state === 'TAKEOFF' && (j.airTime < 5 || j.pos.y < 170)) return;
    if (this.danger(j, w.match.roundTime)) { this.state = 'RECOVER'; this.hold = 0.5; return; }
    if (this.state === 'RECOVER' && this.hold > 0) return;

    // Being hunted: a homing missile, or an enemy camped behind within gun range.
    const tailed = w.jets.some((o) => {
      if (o.team === j.team || o.mode !== 'air') return false;
      rel.subVectors(j.pos, o.pos);
      const r = rel.length();
      if (r > 900) return false;
      rel.divideScalar(r);
      return fwd.set(0, 0, -1).applyQuaternion(o.quat).dot(rel) > 0.965 && fwd.set(0, 0, -1).applyQuaternion(j.quat).dot(rel) > 0.2;
    });
    const missile = j.threat >= 0 && j.threat < 1500;
    this.threatFor = tailed || missile ? this.threatFor + dt : 0;
    if (this.threatFor > this.skill.react) {
      if (this.state !== 'EVADE') { this.evadeT = 0; this.state = 'EVADE'; }
      this.hold = 1.2;
      return;
    }
    if (this.state === 'EVADE' && this.hold > 0) return;

    if (foe && foe.mode === 'air') {
      const r = rel.subVectors(foe.pos, j.pos).length();
      const off = rel.divideScalar(r).angleTo(fwd.set(0, 0, -1).applyQuaternion(j.quat));
      const enter = r < this.skill.gunRange * 1.3 && off < 0.6;
      const stay = this.state === 'LEAD_TARGET' && r < this.skill.gunRange * 1.6 && off < 0.9;
      this.state = enter || stay ? 'LEAD_TARGET' : 'ENGAGE';
    } else this.state = 'ENGAGE';
  }

  /** Looks along the current path for sea, rock or ship, including the room a pull-out needs. */
  private danger(j: JetState, t: number): boolean {
    const v = j.vel.length();
    const sink = Math.max(0, -j.vel.y / v);
    const radius = (v * v) / 62;
    const pullout = radius * (1 - Math.sqrt(1 - sink * sink)) * 1.25 + sink * v * 0.8;
    if (j.pos.y - pullout < 75) return true;
    for (let s = 0.6; s <= 4.2; s += 0.6) {
      const x = j.pos.x + j.vel.x * s, y = j.pos.y + j.vel.y * s, z = j.pos.z + j.vel.z * s;
      if (y < 560 && terrainHeight(x, z) + 55 > y) return true;
      if (y < 90 && carrierHeight(x, z, t) >= 0) return true;
    }
    return false;
  }

  private takeoff(j: JetState, w: WorldView, i: InputFrame) {
    i.throttle = 1;
    i.ab = true;
    const go = launchTime(j.slot, w.match.doctrine[j.team]) + this.launchDelay;
    i.launch = w.match.roundTime > go && j.throttle > 0.95;
    if (j.mode !== 'air') return;
    want.copy(j.vel).setY(0).normalize();
    want.y = j.vel.length() < 110 ? 0.16 : 0.3;
    this.steer(j, want.normalize(), i, 1);
  }

  private recover(j: JetState, i: InputFrame) {
    const s = 2.2;
    const ahead = terrainHeight(j.pos.x + j.vel.x * s, j.pos.z + j.vel.z * s);
    want.copy(j.vel).setY(0).normalize();
    if (ahead > j.pos.y - 40) {
      // Rock ahead: compare both sides, turn towards the lower ground while climbing.
      const lx = want.z, lz = -want.x, r = 380;
      const px = j.pos.x + want.x * 300, pz = j.pos.z + want.z * 300;
      const right = terrainHeight(px - lx * r, pz - lz * r), left = terrainHeight(px + lx * r, pz + lz * r);
      const side = right < left ? -1 : 1;
      want.x += lx * side * 0.9;
      want.z += lz * side * 0.9;
    }
    want.y = j.vel.length() < 100 ? 0.22 : 0.75;
    this.steer(j, want.normalize(), i, 1);
    i.throttle = 1;
    i.ab = j.vel.length() < 210;
  }

  private evade(j: JetState, i: InputFrame, dt: number) {
    this.evadeT -= dt;
    if (this.evadeT <= 0) {
      // Break hard across the attacker's line of flight and change direction often.
      this.evadeT = 1.3 + this.rng() * 1.2;
      const side = this.rng() < 0.5 ? -1 : 1;
      this.evadeDir.set(side, (this.rng() - 0.4) * 0.9, 0.15).applyQuaternion(j.quat);
      if (j.pos.y < 400) this.evadeDir.y = Math.abs(this.evadeDir.y);
      if (j.pos.y > 2600) this.evadeDir.y = -Math.abs(this.evadeDir.y);
      this.evadeDir.normalize();
    }
    this.steer(j, this.evadeDir, i, this.skill.stick);
    i.throttle = 1;
    i.ab = j.vel.length() < 240;
  }

  private engage(j: JetState, w: WorldView, foe: JetState | undefined, i: InputFrame) {
    if (Math.hypot(j.pos.x, j.pos.z) > ARENA_RADIUS * 0.86) want.set(-j.pos.x, 700 - j.pos.y, -j.pos.z);
    else if (foe && foe.mode === 'air') {
      // Lag pursuit when far away or turning in; the lead comes later in LEAD_TARGET.
      want.copy(foe.pos).addScaledVector(foe.vel, clamp(foe.pos.distanceTo(j.pos) / 900, 0, 2.2)).sub(j.pos);
      want.y += (this.id % 3) * 60;
      for (const o of w.jets) {
        if (o === j || o.mode !== 'air') continue;
        const r = rel.subVectors(j.pos, o.pos).length();
        if (r < 140) want.addScaledVector(rel, (140 - r) / 12); // keep the formation from colliding
      }
    } else want.set(-j.pos.x, 900 - j.pos.y, -j.pos.z);
    const dist = want.length();
    want.divideScalar(dist || 1);
    want.y = clamp(want.y, -0.75, 0.62);
    if (j.vel.length() < 115) want.y = Math.min(want.y, 0.05);
    this.steer(j, want.normalize(), i, this.skill.stick);
    const v = j.vel.length();
    i.throttle = v > 265 && dist < 1500 ? -1 : 1;
    i.ab = v < 190 || dist > 2600;
  }

  private leadTarget(j: JetState, foe: JetState, i: InputFrame, dt: number) {
    solveLead(j.pos, j.vel, foe.pos, foe.vel, GUN.speed, aim);
    want.subVectors(aim, j.pos);
    const range = foe.pos.distanceTo(j.pos);
    want.normalize().add(this.wobble).normalize();
    const off = want.angleTo(fwd.set(0, 0, -1).applyQuaternion(j.quat));
    this.steer(j, want, i, this.skill.stick);
    // Match speed so we stay behind instead of overshooting.
    const closing = -rel.subVectors(foe.vel, j.vel).dot(want);
    i.throttle = clamp((range - 330) / 250 - (closing - 45) / 60, -1, 1);
    i.ab = range > 650 && j.vel.length() < 250;
    if (off < this.skill.fireCone + 5 / range && range < this.skill.gunRange) this.burst = 0.35 + this.rng() * 0.3;
    this.burst -= dt;
    i.guns = this.burst > 0 && off < 0.07;
  }

  private weapons(j: JetState, foe: JetState | undefined, i: InputFrame, dt: number) {
    if (j.mode !== 'air') return;
    this.lockFor = j.lock >= 1 && foe ? this.lockFor + dt : 0;
    if (this.lockFor > this.skill.missileWait * (0.4 + this.rng()) && foe && foe.pos.distanceTo(j.pos) > 350) {
      i.missile = true;
      this.lockFor = -this.skill.missileWait;
    }
    this.flareWait -= dt;
    if (j.threat >= 0 && j.threat < 1000 && this.flareWait <= 0) {
      this.flareWait = 0.7 + this.rng() * 0.6;
      i.flare = this.rng() < this.skill.flare;
    }
  }

  /** Banks so that the lift vector points at the target direction, then pulls. */
  private steer(j: JetState, dir: Vector3, i: InputFrame, power: number) {
    l.copy(dir).applyQuaternion(q.copy(j.quat).invert()); // -Z forward, +X right, +Y up
    const off = Math.atan2(Math.hypot(l.x, l.y), -l.z);
    if (off < 0.09) {
      // Small error: fly it with pitch and rudder, and ease the wings level.
      i.pitch = clamp(l.y * 14, -1, 1);
      i.yaw = clamp(l.x * 12, -1, 1);
      const rightY = rel.set(1, 0, 0).applyQuaternion(j.quat).y;
      i.roll = clamp(rightY * 0.9 + l.x * 4, -0.5, 0.5);
      return;
    }
    const bank = Math.atan2(l.x, l.y);
    if (l.y < 0 && off < 0.3 && Math.abs(bank) > 2.4) { i.pitch = clamp(l.y * 6, -1, 0); return; } // slight push
    i.roll = clamp(bank * 2.4 - j.rate.z * 0.22, -1, 1);
    i.pitch = clamp(off * 4, 0, 1) * power * clamp(Math.cos(bank) * 1.25 + 0.1, 0, 1);
    if (off < 0.4) i.yaw = clamp(l.x * 2, -1, 1);
  }
}
