import { Quaternion, Vector3 } from 'three';
import { CARRIER_SPEED, DECK_Y, GEAR_H, LAUNCH_COUNTDOWN, STAGGER_DELAY } from './constants';
import { fbm2, makeRng, smoothstep } from './math';
import type { Doctrine, Team } from './types';

/* ---------- Islands: one height function drives both the mesh and the collisions ---------- */
export interface Island { x: number; z: number; r: number; h: number; seed: number; steep: number }

export const ISLANDS: Island[] = (() => {
  const rng = makeRng(90210);
  const out: Island[] = [
    { x: 0, z: 0, r: 520, h: 430, seed: 3, steep: 0.55 },
    { x: -1150, z: 850, r: 170, h: 390, seed: 11, steep: 0.8 },
    { x: 1180, z: -760, r: 180, h: 410, seed: 17, steep: 0.8 },
  ];
  let guard = 0;
  while (out.length < 19 && guard++ < 900) {
    const a = rng() * Math.PI * 2, d = 900 + rng() * 4300;
    const stack = rng() < 0.7;
    const i: Island = {
      x: Math.cos(a) * d, z: Math.sin(a) * d,
      r: stack ? 70 + rng() * 90 : 260 + rng() * 260,
      h: stack ? 180 + rng() * 260 : 130 + rng() * 260,
      seed: Math.floor(rng() * 1000), steep: stack ? 0.86 : 0.45,
    };
    // Keep both carrier lanes and their departure corridors clear.
    if (Math.abs(Math.abs(i.x) - 600) < i.r + 330 && Math.abs(i.z) < 5200) continue;
    if (out.some((o) => Math.hypot(o.x - i.x, o.z - i.z) < o.r + i.r + 220)) continue;
    out.push(i);
  }
  return out;
})();

export function islandHeight(i: Island, x: number, z: number): number {
  const dx = x - i.x, dz = z - i.z;
  const d = Math.hypot(dx, dz) / i.r;
  if (d >= 1.25) return -30;
  const warp = (fbm2(dx / i.r * 2.1 + i.seed, dz / i.r * 2.1 - i.seed, 4) - 0.5) * 0.55;
  const e = d + warp * smoothstep(0, 0.4, d);
  const wall = 1 - smoothstep(i.steep, 1, e);
  const top = 0.62 + 0.5 * fbm2(x / (i.r * 0.42) + i.seed * 3, z / (i.r * 0.42), 4);
  const ledges = (fbm2(x / 23 + i.seed, z / 23, 3) - 0.5) * 26 * wall;
  return -30 + (i.h * top + 30 + ledges) * wall;
}

export function terrainHeight(x: number, z: number): number {
  let h = -30;
  for (const i of ISLANDS) {
    if (Math.abs(x - i.x) < i.r * 1.25 && Math.abs(z - i.z) < i.r * 1.25) h = Math.max(h, islandHeight(i, x, z));
  }
  return h;
}

/** True when rock blocks the straight line between two points. */
export function terrainBlocks(a: Vector3, b: Vector3): boolean {
  if (a.y > 620 && b.y > 620) return false;
  const n = Math.min(24, Math.ceil(a.distanceTo(b) / 90));
  for (let k = 1; k < n; k++) {
    const t = k / n;
    if (terrainHeight(a.x + (b.x - a.x) * t, a.z + (b.z - a.z) * t) > a.y + (b.y - a.y) * t) return true;
  }
  return false;
}

/* ---------- Clouds: the same clusters are drawn and block infrared locks ---------- */
export interface CloudCluster { x: number; y: number; z: number; r: number; seed: number }
export const CLOUDS: CloudCluster[] = (() => {
  const rng = makeRng(4711);
  return Array.from({ length: 74 }, () => {
    const a = rng() * Math.PI * 2, d = Math.sqrt(rng()) * 9500;
    return { x: Math.cos(a) * d, y: 780 + rng() * rng() * 1500, z: Math.sin(a) * d, r: 190 + rng() * 330, seed: Math.floor(rng() * 1e6) };
  });
})();

export function cloudBlocks(a: Vector3, b: Vector3): boolean {
  const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
  const len2 = dx * dx + dy * dy + dz * dz || 1;
  for (const c of CLOUDS) {
    const t = Math.max(0, Math.min(1, ((c.x - a.x) * dx + (c.y - a.y) * dy + (c.z - a.z) * dz) / len2));
    const ex = a.x + dx * t - c.x, ey = (a.y + dy * t - c.y) * 2.6, ez = a.z + dz * t - c.z;
    if (ex * ex + ey * ey + ez * ez < c.r * c.r * 0.55) return true;
  }
  return false;
}

/* ---------- Carriers ---------- */
/** Deck outline in carrier space (bow = -Z, starboard = +X). */
export const DECK_OUTLINE: [number, number][] = [
  [-17, -168], [17, -168], [22, -122], [38, -62], [40, 92], [35, 165], [-30, 165],
  [-37, 112], [-50, 62], [-52, -42], [-42, -70], [-23, -74], [-20, -122],
];
export interface Lane { x: number; z: number; yaw: number; len: number }
/** Catapults: two on the bow, two on the angled deck. */
export const LANES: Lane[] = [
  { x: 9, z: -48, yaw: 0, len: 120 },
  { x: -9, z: -48, yaw: 0, len: 120 },
  { x: -18, z: 52, yaw: 0.14, len: 121 },
  { x: -32, z: 74, yaw: 0.14, len: 117 },
];
export const ISLAND_BOX = { x0: 24, x1: 37, z0: 22, z1: 74, top: 47 };

const UP = new Vector3(0, 1, 0);
export const carrierYaw = (team: Team) => (team === 0 ? 0 : Math.PI);
export function carrierPos(team: Team, t: number, out: Vector3): Vector3 {
  const s = team === 0 ? 1 : -1;
  return out.set(600 * s, 0, s * (3600 - CARRIER_SPEED * t));
}
const tq = new Quaternion();
export function lanePose(team: Team, slot: number, t: number, dist: number, pos: Vector3, quat: Quaternion) {
  const l = LANES[slot % LANES.length];
  carrierPos(team, t, pos);
  const s = team === 0 ? 1 : -1;
  const lx = l.x - Math.sin(l.yaw) * dist, lz = l.z - Math.cos(l.yaw) * dist;
  pos.x += lx * s;
  pos.z += lz * s;
  pos.y = DECK_Y + GEAR_H;
  quat.setFromAxisAngle(UP, carrierYaw(team)).multiply(tq.setFromAxisAngle(UP, l.yaw));
}

function insideDeck(x: number, z: number): boolean {
  let c = false;
  for (let i = 0, j = DECK_OUTLINE.length - 1; i < DECK_OUTLINE.length; j = i++) {
    const [xi, zi] = DECK_OUTLINE[i], [xj, zj] = DECK_OUTLINE[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) c = !c;
  }
  return c;
}
const cp = new Vector3();
/** Height of the ship under a world position, or -1 when there is only water. */
export function carrierHeight(x: number, z: number, t: number): number {
  for (const team of [0, 1] as Team[]) {
    carrierPos(team, t, cp);
    const s = team === 0 ? 1 : -1;
    const lx = (x - cp.x) * s, lz = (z - cp.z) * s;
    if (Math.abs(lx) > 60 || Math.abs(lz) > 175) continue;
    if (lx > ISLAND_BOX.x0 && lx < ISLAND_BOX.x1 && lz > ISLAND_BOX.z0 && lz < ISLAND_BOX.z1) return ISLAND_BOX.top;
    if (insideDeck(lx, lz)) return DECK_Y;
  }
  return -1;
}

/** Seconds into the round at which a slot may fire its catapult. */
export const launchTime = (slot: number, d: Doctrine) =>
  LAUNCH_COUNTDOWN + (d === 'staggered' && slot % 2 === 1 ? STAGGER_DELAY : 0);
