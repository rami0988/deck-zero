import { Quaternion, Vector3 } from 'three';
import { CEILING, DECK_Y, FLIGHT as F, GEAR_H, LAUNCH_WINDOW, THROTTLE_RATE } from './constants';
import { clamp, damp, smoothstep } from './math';
import { carrierHeight, carrierYaw, LANES, lanePose, launchTime } from './worldgen';
import type { Doctrine, InputFrame, JetState } from './types';

const vb = new Vector3();
const acc = new Vector3();
const iq = new Quaternion();
const dq = new Quaternion();
const old = new Quaternion();

export type StepNote = 'none' | 'catapult' | 'airborne';

/**
 * Advances one jet by one tick. Pure: no globals, no randomness. The server runs it as the
 * truth, and the browser runs the very same code to predict and to replay unacknowledged input.
 */
export function stepJet(j: JetState, i: InputFrame, dt: number, roundTime: number, doctrine: Doctrine): StepNote {
  if (j.mode === 'dead') return 'none';

  j.throttle = clamp(j.throttle + clamp(i.throttle, -1, 1) * THROTTLE_RATE * dt, 0, 1);
  j.abOn = i.ab && j.throttle > 0.97 && j.fuel > 0.5;
  j.fuel = clamp(j.fuel + (j.abOn ? -F.fuelBurn : F.fuelRegen) * dt, 0, 100);
  j.gunCd = Math.max(0, j.gunCd - dt);
  j.missileCd = Math.max(0, j.missileCd - dt);
  j.flareCd = Math.max(0, j.flareCd - dt);

  if (j.mode === 'deck') {
    lanePose(j.team, j.slot, roundTime, 0, j.pos, j.quat);
    j.vel.set(0, 0, 0);
    j.rate.set(0, 0, 0);
    j.g = 1;
    const t0 = launchTime(j.slot, doctrine);
    if (roundTime >= t0 && ((i.launch && j.throttle > 0.6) || roundTime > t0 + LAUNCH_WINDOW)) {
      j.mode = 'catapult';
      j.catTime = 0;
      return 'catapult';
    }
    return 'none';
  }

  if (j.mode === 'catapult') {
    const len = LANES[j.slot % LANES.length].len;
    // End speed depends on throttle: a lazy launch leaves the bow close to the stall.
    const vEnd = 58 + 30 * j.throttle + (j.abOn ? 9 : 0);
    const a = (vEnd * vEnd) / (2 * len);
    j.catTime += dt;
    const d = 0.5 * a * j.catTime * j.catTime;
    lanePose(j.team, j.slot, roundTime, Math.min(d, len), j.pos, j.quat);
    const v = a * j.catTime;
    j.vel.set(0, 0, -1).applyQuaternion(j.quat).multiplyScalar(v);
    j.vel.z += j.team === 0 ? -9 : 9;
    j.g = 1 + a / 9.81;
    if (d >= len) {
      j.mode = 'air';
      j.airTime = 0;
      j.quat.multiply(dq.setFromAxisAngle(vb.set(1, 0, 0), 0.055));
      return 'airborne';
    }
    return 'none';
  }

  /* ---- Airborne ---- */
  j.airTime += dt;
  iq.copy(j.quat).invert();
  vb.copy(j.vel).applyQuaternion(iq); // velocity in body axes; forward is -Z
  const speed = Math.max(1, j.vel.length());
  const fwd = Math.max(1, -vb.z);
  const alpha = Math.atan2(-vb.y, fwd);
  const beta = Math.atan2(vb.x, fwd);
  j.alpha = alpha;
  const thin = 1 - 0.45 * smoothstep(1500, CEILING + 1500, j.pos.y);
  const q = speed * speed * thin;

  // Lift grows with angle of attack, then collapses past the stall angle.
  const aa = Math.abs(alpha);
  let cl = clamp(alpha, -F.alphaStall, F.alphaStall);
  if (aa > F.alphaStall) cl *= 1 - 0.65 * smoothstep(F.alphaStall, F.alphaStall + 0.2, aa);
  j.stalled = (aa > F.alphaStall && speed < 130) || speed < 55;
  const liftA = F.liftSlope * cl * q;

  const dmg = j.hp < 35 ? 0.82 : 1;
  const ceilingCut = 1 - smoothstep(CEILING - 300, CEILING + 500, j.pos.y);
  const thrust = (j.abOn ? F.thrustAB : F.thrustDry * j.throttle) * dmg * (0.3 + 0.7 * ceilingCut);

  acc.set(0, liftA, -thrust);
  acc.x -= F.sideForce * beta * q;
  acc.applyQuaternion(j.quat);
  j.g = damp(j.g, liftA / 9.81, 12, dt);
  const drag = (F.dragParasitic + F.dragInduced * cl * cl + 0.004 * smoothstep(0.3, 0.9, aa)) * speed * thin;
  acc.addScaledVector(j.vel, -drag);
  acc.y -= F.g;

  // Fly-by-wire: the stick asks for a rate, limited by structural G and angle of attack.
  const auth = clamp(speed / 95, 0.15, 1);
  const maxTurn = Math.min(F.pitchRate, (F.maxG * 9.81 * 1.1) / speed);
  let wantPitch = clamp(i.pitch, -1, 1) * (i.pitch > 0 ? maxTurn : maxTurn * 0.55);
  const alphaLim = Math.min(F.alphaMax, (F.maxG * 9.81) / (F.liftSlope * q));
  if (i.pitch > 0) wantPitch = Math.min(wantPitch, (alphaLim - alpha) * 5 + liftA / speed);
  else if (i.pitch < 0) wantPitch = Math.max(wantPitch, (-0.12 - alpha) * 5);
  if (j.stalled) wantPitch = Math.min(wantPitch, -alpha * 1.5) - 0.1; // nose falls through
  const wantYaw = clamp(i.yaw, -1, 1) * F.yawRate + beta * 0.9;
  const wantRoll = clamp(i.roll, -1, 1) * F.rollRate * (j.stalled ? 0.4 : 1);
  j.rate.x = damp(j.rate.x, wantPitch * auth, 7, dt);
  j.rate.y = damp(j.rate.y, wantYaw * auth, 5, dt);
  j.rate.z = damp(j.rate.z, wantRoll * auth, 8, dt);

  old.copy(j.quat);
  dq.set(j.rate.x * dt * 0.5, -j.rate.y * dt * 0.5, -j.rate.z * dt * 0.5, 1).normalize();
  j.quat.copy(old.multiply(dq)).normalize();
  j.vel.addScaledVector(acc, dt);
  j.pos.addScaledVector(j.vel, dt);

  // Just off the catapult the deck still holds the wheels up.
  if (j.airTime < 1.5 && j.pos.y < DECK_Y + GEAR_H && carrierHeight(j.pos.x, j.pos.z, roundTime) >= DECK_Y) {
    j.pos.y = DECK_Y + GEAR_H;
    if (j.vel.y < 0) j.vel.y = 0;
  }
  return 'none';
}

export function forwardOf(j: { quat: Quaternion }, out: Vector3) {
  return out.set(0, 0, -1).applyQuaternion(j.quat);
}
export { carrierYaw };
