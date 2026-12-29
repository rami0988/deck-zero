import { Vector3 } from 'three';

export const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const smoothstep = (a: number, b: number, v: number) => {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
export const damp = (a: number, b: number, rate: number, dt: number) => lerp(a, b, 1 - Math.exp(-rate * dt));

/** Deterministic random generator (mulberry32). */
export function makeRng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash2(x: number, y: number) {
  let h = Math.imul(x, 374761393) + Math.imul(y, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
export function noise2(x: number, y: number) {
  const xi = Math.floor(x), yi = Math.floor(y);
  let u = x - xi, v = y - yi;
  u = u * u * (3 - 2 * u);
  v = v * v * (3 - 2 * v);
  return lerp(
    lerp(hash2(xi, yi), hash2(xi + 1, yi), u),
    lerp(hash2(xi, yi + 1), hash2(xi + 1, yi + 1), u), v);
}
export function fbm2(x: number, y: number, oct = 4) {
  let a = 0.5, s = 0, n = 0;
  for (let i = 0; i < oct; i++) {
    s += a * noise2(x, y);
    n += a;
    a *= 0.5;
    x = x * 2.03 + 17.1;
    y = y * 2.03 + 9.7;
  }
  return s / n;
}

/**
 * Ballistic firing solution. Returns time of flight, and writes the point to aim the
 * barrel at into `out`. Bullets inherit the shooter's velocity and drop with gravity.
 */
export function solveLead(sp: Vector3, sv: Vector3, tp: Vector3, tv: Vector3, muzzle: number, out: Vector3): number {
  const rx = tp.x - sp.x, ry = tp.y - sp.y, rz = tp.z - sp.z;
  const vx = tv.x - sv.x, vy = tv.y - sv.y, vz = tv.z - sv.z;
  const a = vx * vx + vy * vy + vz * vz - muzzle * muzzle;
  const b = 2 * (rx * vx + ry * vy + rz * vz);
  const c = rx * rx + ry * ry + rz * rz;
  const d = b * b - 4 * a * c;
  let t = Math.sqrt(c) / muzzle;
  if (d >= 0 && Math.abs(a) > 1e-6) {
    const s = Math.sqrt(d);
    const t1 = (-b - s) / (2 * a), t2 = (-b + s) / (2 * a);
    const best = Math.min(t1 > 0 ? t1 : Infinity, t2 > 0 ? t2 : Infinity);
    if (best < Infinity) t = best;
  }
  out.set(tp.x + vx * t, tp.y + vy * t + 4.905 * t * t, tp.z + vz * t);
  return t;
}
