import { type PerspectiveCamera, Vector3 } from 'three';
import { FLARE, GUN, LAUNCH_WINDOW, MISSILE, TEAM_NAMES, TOTAL_ROUNDS } from '../sim/constants';
import { clamp, solveLead } from '../sim/math';
import type { JetState, WorldView } from '../sim/types';
import { safeInsets } from './device';
import { carrierPos, ISLANDS, launchTime } from '../sim/worldgen';

const INK = '#b9ffd2', WARN = '#ff5a43', AMBER = '#ffc23d', TEAM = ['#9ad0ff', '#ff806c'];
const FONT = '"B612 Mono", ui-monospace, monospace', HEAD = '"Saira Extra Condensed", "Arial Narrow", sans-serif';
const v = new Vector3(), a = new Vector3(), f = new Vector3(), r = new Vector3();
interface Pt { x: number; y: number; ok: boolean }

export interface HudInfo { me: number; follow: number; ping: number; online: boolean; stick: { x: number; y: number } | null; pad: boolean; pullUp: boolean; fastForward: boolean; debug: string; touch: boolean; invert: boolean }

/** Conformal head-up display on a 2D canvas: symbols sit on the real things they describe. */
export class HUD {
  readonly canvas = document.createElement('canvas');
  private c = this.canvas.getContext('2d')!;
  private w = 0;
  private h = 0;
  private u = 1;
  private px = 12; // smallest text
  private safe = { t: 0, r: 0, b: 0, l: 0 };
  /** Rearranges the display around the on-screen controls: corners free, numbers on the buttons. */
  touch = false;
  private cam!: PerspectiveCamera;
  private feed: { text: string; col: string; t: number }[] = [];
  private notes: { text: string; col: string; t: number }[] = [];
  private hitT = 0;
  private killT = 0;
  private hurtDirs: { p: Vector3; t: number }[] = [];
  visible = false;

  constructor() { this.canvas.className = 'hud'; this.resize(); }
  resize() {
    const d = Math.min(2, devicePixelRatio);
    this.w = innerWidth; this.h = innerHeight;
    this.canvas.width = this.w * d; this.canvas.height = this.h * d;
    this.c.setTransform(d, 0, 0, d, 0, 0);
    this.safe = safeInsets();
    const small = this.touch || this.h < 520;
    this.u = small ? clamp(Math.min(this.h / 620, this.w / 1150), 0.5, 1.1) : clamp(Math.min(this.h / 860, this.w / 1100), 0.82, 1.35);
    this.px = small ? 10 : 12;
  }
  push(text: string, col: string) { this.feed.push({ text, col, t: 6 }); if (this.feed.length > 6) this.feed.shift(); }
  note(text: string, col = INK) { this.notes = [{ text, col, t: 2.4 }]; }
  hit() { this.hitT = 0.16; }
  kill() { this.killT = 0.7; }
  hurt(from: Vector3) { this.hurtDirs.push({ p: from.clone(), t: 1 }); }
  reset() { this.feed = []; this.notes = []; this.hurtDirs = []; }

  private project(p: Vector3): Pt {
    v.copy(p).applyMatrix4(this.cam.matrixWorldInverse);
    const ok = v.z < -0.5;
    v.applyMatrix4(this.cam.projectionMatrix);
    return { x: (v.x * 0.5 + 0.5) * this.w, y: (-v.y * 0.5 + 0.5) * this.h, ok };
  }
  private text(s: string, x: number, y: number, size: number, col = INK, align: CanvasTextAlign = 'left', font = FONT, weight = 400) {
    const c = this.c;
    c.font = `${weight} ${Math.max(this.px, size * this.u)}px ${font}`; c.textAlign = align; c.textBaseline = 'middle';
    c.lineWidth = 2; c.strokeStyle = 'rgba(4,14,16,.4)'; c.strokeText(s, x, y);
    c.fillStyle = col; c.fillText(s, x, y);
  }
  private path(pts: number[][], close = false) { const c = this.c; c.beginPath(); pts.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y))); if (close) c.closePath(); }
  /** Dark underlay, then the bright line: readable over cloud and sea alike. */
  private stroke(col = INK, w = 1.6) { const c = this.c; c.lineWidth = w * this.u + 2.4; c.strokeStyle = 'rgba(4,14,16,.38)'; c.stroke(); c.lineWidth = w * this.u; c.strokeStyle = col; c.stroke(); }

  draw(view: WorldView, cam: PerspectiveCamera, dt: number, time: number, info: HudInfo) {
    const c = this.c;
    c.clearRect(0, 0, this.w, this.h);
    this.hitT -= dt; this.killT -= dt;
    for (const l of [this.feed, this.notes, this.hurtDirs]) for (const x of l) x.t -= dt;
    this.feed = this.feed.filter((x) => x.t > 0); this.notes = this.notes.filter((x) => x.t > 0); this.hurtDirs = this.hurtDirs.filter((x) => x.t > 0);
    if (!this.visible) return;
    this.cam = cam;
    c.lineJoin = c.lineCap = 'round';
    const me = view.jets[info.me], j = view.jets[info.follow] ?? me;
    if (!j) return;
    const own = j === me;
    if (j.mode !== 'dead') {
      if (j.mode === 'air') this.ladder(j);
      this.markers(view, j, own);
      if (own && j.mode === 'air') this.aiming(view, j);
      this.gauges(j, own);
      if (own && j.mode === 'air') { if (this.touch) this.hull(j); else this.weapons(j); }
      this.radar(view, j);
    }
    this.score(view, info);
    this.messages(view, me, j, time, info);
    if (own && info.stick && j.mode === 'air' && Math.hypot(info.stick.x, info.stick.y) > 0.03) {
      const R = 74 * this.u, x = this.w / 2 + info.stick.x * R, y = this.h / 2 - info.stick.y * R;
      c.globalAlpha = 0.55; c.beginPath(); c.arc(x, y, 4 * this.u, 0, 7); this.stroke(INK, 1.4); c.globalAlpha = 1;
    }
  }

  /** Pitch ladder and artificial horizon, aligned with the true horizon. */
  private ladder(j: JetState) {
    f.set(0, 0, -1).applyQuaternion(j.rquat);
    const flat = a.copy(f).setY(0);
    if (flat.lengthSq() < 1e-5) return;
    flat.normalize();
    const pitch = (Math.asin(clamp(f.y, -1, 1)) * 180) / Math.PI, u = this.u, fx = flat.x, fz = flat.z;
    const at = (deg: number, side: number) => { const e = (deg * Math.PI) / 180; return this.project(r.set(fx * Math.cos(e) - fz * side, Math.sin(e), fz * Math.cos(e) + fx * side).multiplyScalar(4000).add(this.cam.position)); };
    const mid = Math.round(pitch / 10) * 10;
    for (let d = mid - 20; d <= mid + 20; d += 10) {
      if (Math.abs(d) > 80) continue;
      const w = d === 0 ? 0.34 : 0.13, L = at(d, -w), R = at(d, w), l = at(d, -0.055), rr = at(d, 0.055);
      if (!L.ok || !R.ok) continue;
      this.c.globalAlpha = d === 0 ? 0.8 : 0.5;
      this.c.setLineDash(d < 0 ? [7 * u, 6 * u] : []);
      this.path([[L.x, L.y], [l.x, l.y]]); this.stroke(INK, 1.3);
      this.path([[rr.x, rr.y], [R.x, R.y]]); this.stroke(INK, 1.3);
      this.c.setLineDash([]);
      if (d) { const dx = (R.x - rr.x) * 0.16, dy = (R.y - rr.y) * 0.16; this.text(String(Math.abs(d)), R.x + dx, R.y + dy, 11, INK, 'center'); this.text(String(Math.abs(d)), L.x - dx, L.y - dy, 11, INK, 'center'); }
    }
    this.c.globalAlpha = 1;
    // Flight-path marker: where the aircraft is actually going.
    if (j.vel.lengthSq() > 400) {
      const p = this.project(r.copy(j.vel).normalize().multiplyScalar(2500).add(j.rpos));
      if (p.ok) { const R = 6 * u; this.c.beginPath(); this.c.arc(p.x, p.y, R, 0, 7); this.c.moveTo(p.x - R, p.y); this.c.lineTo(p.x - R * 2.4, p.y); this.c.moveTo(p.x + R, p.y); this.c.lineTo(p.x + R * 2.4, p.y); this.c.moveTo(p.x, p.y - R); this.c.lineTo(p.x, p.y - R * 1.9); this.stroke(INK, 1.4); }
    }
  }

  private markers(view: WorldView, j: JetState, own: boolean) {
    const c = this.c, u = this.u;
    for (const o of view.jets) {
      if (o === j || o.mode === 'dead') continue;
      const p = this.project(o.rpos), d = o.rpos.distanceTo(j.rpos), foe = o.team !== j.team, col = TEAM[o.team];
      const isT = own && foe && o.id === j.target;
      const on = p.ok && p.x > 0 && p.x < this.w && p.y > 0 && p.y < this.h;
      if (!on) { if (isT) this.arrow(p, col, d); continue; }
      const s = clamp(9000 / Math.max(60, d), 9, 42) * u;
      if (!foe) { c.globalAlpha = 0.85; this.path([[p.x - 4 * u, p.y - s - 9 * u], [p.x, p.y - s - 4 * u], [p.x + 4 * u, p.y - s - 9 * u]]); this.stroke(col, 1.6); if (d < 2500) this.text(o.name, p.x, p.y - s - 18 * u, 11, col, 'center'); c.globalAlpha = 1; continue; }
      if (!isT) { c.globalAlpha = 0.75; this.corners(p, s * 0.8, col, 1.2); c.globalAlpha = 1; continue; }
      this.corners(p, s, col, 2);
      this.text(`${o.name}  ${(d / 1000).toFixed(1)}`, p.x, p.y + s + 14 * u, 12, col, 'center');
      const hw = 30 * u, hy = p.y + s + 25 * u;
      c.fillStyle = 'rgba(4,14,16,.5)'; c.fillRect(p.x - hw, hy, hw * 2, 4 * u); c.fillStyle = col; c.fillRect(p.x - hw, hy, hw * 2 * clamp(o.hp / 100, 0, 1), 4 * u);
      // Infrared seeker: the ring closes, then turns solid when locked.
      if (j.lock > 0.02) {
        const locked = j.lock >= 1, R = locked ? s + 9 * u : s + 9 * u + (1 - j.lock) * 60 * u;
        c.save(); c.translate(p.x, p.y); c.rotate(locked ? Math.PI / 4 : performance.now() / 500); c.beginPath();
        if (locked) c.rect(-R * 0.8, -R * 0.8, R * 1.6, R * 1.6); else for (let k = 0; k < 4; k++) { c.moveTo(Math.cos(k * 1.571) * R, Math.sin(k * 1.571) * R); c.arc(0, 0, R, k * 1.571, k * 1.571 + 0.9); }
        this.stroke(locked ? WARN : AMBER, 2.2); c.restore();
        if (locked) this.text('LOCK', p.x, p.y - R - 14 * u, 15, WARN, 'center', HEAD, 700);
      }
    }
    for (const m of view.missiles) if (m.target === j.id) { const p = this.project(m.rpos); if (p.ok) { this.path([[p.x, p.y - 11 * u], [p.x + 11 * u, p.y], [p.x, p.y + 11 * u], [p.x - 11 * u, p.y]], true); this.stroke(WARN, 2); } else this.arrow(p, WARN, m.rpos.distanceTo(j.rpos)); }
  }
  private corners(p: Pt, s: number, col: string, w: number) {
    const c = this.c, k = s * 0.45; c.beginPath();
    for (const [x, y] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) { c.moveTo(p.x + x * s, p.y + y * (s - k)); c.lineTo(p.x + x * s, p.y + y * s); c.lineTo(p.x + x * (s - k), p.y + y * s); }
    this.stroke(col, w);
  }
  /** Points towards something that is off the screen. */
  private arrow(p: Pt, col: string, dist: number) {
    let x = p.x - this.w / 2, y = p.y - this.h / 2;
    if (!p.ok) { x = -x; y = -y; }
    const ang = Math.atan2(y, x), R = Math.min(this.w, this.h) * 0.36, c = this.c, u = this.u;
    c.save(); c.translate(this.w / 2 + Math.cos(ang) * R, this.h / 2 + Math.sin(ang) * R); c.rotate(ang);
    this.path([[14 * u, 0], [-7 * u, -9 * u], [-2 * u, 0], [-7 * u, 9 * u]], true); c.fillStyle = col; c.fill(); this.stroke('rgba(4,14,16,.6)', 0.5); c.restore();
    this.text((dist / 1000).toFixed(1), this.w / 2 + Math.cos(ang) * (R - 25 * u), this.h / 2 + Math.sin(ang) * (R - 25 * u), 11, col, 'center');
  }

  /** Gun cross on the barrel line and a ballistic lead pipper on the target. */
  private aiming(view: WorldView, j: JetState) {
    const c = this.c, u = this.u, t = j.target >= 0 ? view.jets[j.target] : undefined;
    const range = t && t.mode === 'air' ? t.rpos.distanceTo(j.rpos) : 900;
    f.set(0, 0, -1).applyQuaternion(j.rquat);
    const g = this.project(r.copy(j.rpos).addScaledVector(f, clamp(range, 300, 1500)));
    if (g.ok) { c.beginPath(); for (const [x, y] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { c.moveTo(g.x + x * 5 * u, g.y + y * 5 * u); c.lineTo(g.x + x * 14 * u, g.y + y * 14 * u); } this.stroke(INK, 1.8); c.fillStyle = INK; c.fillRect(g.x - 1, g.y - 1, 2, 2); }
    if (this.hitT > 0 || this.killT > 0) { const s = (this.killT > 0 ? 24 : 15) * u; c.beginPath(); for (const [x, y] of [[1, 1], [-1, 1], [1, -1], [-1, -1]]) { c.moveTo(g.x + x * s * 0.5, g.y + y * s * 0.5); c.lineTo(g.x + x * s, g.y + y * s); } this.stroke(this.killT > 0 ? WARN : '#fff', 2.4); }
    if (t && t.mode === 'air' && range < 1500) {
      const tof = solveLead(j.rpos, j.vel, t.rpos, t.vel, GUN.speed, a);
      const p = this.project(a);
      if (p.ok) {
        const good = tof < GUN.life, on = Math.hypot(p.x - g.x, p.y - g.y) < 13 * u, col = !good ? INK : on ? WARN : AMBER, tp = this.project(t.rpos);
        c.globalAlpha = good ? 1 : 0.5;
        if (tp.ok) { c.setLineDash([3 * u, 5 * u]); this.path([[tp.x, tp.y], [p.x, p.y]]); this.stroke(col, 1); c.setLineDash([]); }
        c.beginPath(); c.arc(p.x, p.y, 10 * u, 0, 7); this.stroke(col, on ? 3 : 2); c.fillStyle = col; c.beginPath(); c.arc(p.x, p.y, 2 * u, 0, 7); c.fill(); c.globalAlpha = 1;
      }
    }
  }

  private gauges(j: JetState, own: boolean) {
    const c = this.c, u = this.u, cy = this.h * (this.touch ? 0.4 : 0.5), dx = Math.min(this.w * (this.touch ? 0.2 : 0.27), 350 * u), half = (this.touch ? 60 : 96) * u, L = this.w / 2 - dx, R = this.w / 2 + dx;
    const speed = j.vel.length() * 1.944, alt = Math.max(0, j.rpos.y) * 3.281, slow = j.mode === 'air' && speed < 135;
    const tape = (x: number, val: number, step: number, px: number, side: number, label: string, col: string) => {
      c.save(); c.beginPath(); c.rect(x - 90 * u, cy - half, 180 * u, half * 2); c.clip(); c.globalAlpha = 0.6;
      for (let k = Math.floor((val - half / px) / step) * step; k <= val + half / px; k += step) { if (k < 0) continue; const y = cy - (k - val) * px, big = Math.round(k / step) % 5 === 0; this.path([[x, y], [x + side * (big ? 12 : 6) * u, y]]); this.stroke(INK, 1.1); if (big && Math.abs(y - cy) > 19 * u) this.text(String(k), x + side * 18 * u, y, 11, INK, side > 0 ? 'left' : 'right'); }
      c.restore();
      const bw = 66 * u, bx = side > 0 ? x + 8 * u : x - 8 * u - bw;
      c.fillStyle = 'rgba(4,16,18,.5)'; c.fillRect(bx, cy - 14 * u, bw, 28 * u); c.beginPath(); c.rect(bx, cy - 14 * u, bw, 28 * u); this.stroke(col, 1.5);
      this.text(String(Math.round(val)), side > 0 ? bx + bw - 7 * u : bx + bw - 7 * u, cy + 1, 16, col, 'right', FONT, 700);
      this.text(label, bx + bw / 2, cy - half - 16 * u, 11, INK, 'center');
    };
    tape(L, speed, 10, 1.05 * u, -1, 'KT', slow ? WARN : INK);
    tape(R, alt, 100, 0.105 * u, 1, 'FT', j.mode === 'air' && alt < 500 ? AMBER : INK);
    if (!own) return;
    this.text(`G ${j.g.toFixed(1)}`, L - 8 * u, cy + half + 22 * u, 14, Math.abs(j.g) > 8 ? AMBER : INK, 'right');
    if (this.touch) return; // the slider shows throttle and fuel
    this.text(`AOA ${Math.round((j.alpha * 180) / Math.PI)}`, L - 8 * u, cy + 138 * u, 11, j.alpha > 0.27 ? AMBER : INK, 'right');
    // Throttle, with the afterburner zone above the notch.
    const tx = L - 116 * u, th = 192 * u, ty = cy - 96 * u, notch = th * 0.2;
    c.fillStyle = 'rgba(4,16,18,.42)'; c.fillRect(tx, ty, 9 * u, th);
    const dry = (th - notch) * j.throttle; c.fillStyle = INK; c.fillRect(tx, ty + th - dry, 9 * u, dry);
    if (j.abOn) { c.fillStyle = AMBER; c.fillRect(tx, ty, 9 * u, notch); }
    c.beginPath(); c.rect(tx, ty, 9 * u, th); c.moveTo(tx - 5 * u, ty + notch); c.lineTo(tx + 14 * u, ty + notch); this.stroke(INK, 1.1);
    this.text(j.abOn ? 'BURN' : `${Math.round(j.throttle * 100)}`, tx + 4.5 * u, ty + th + 14 * u, 11, j.abOn ? AMBER : INK, 'center');
    c.fillStyle = 'rgba(4,16,18,.42)'; c.fillRect(tx - 10 * u, ty, 4 * u, th); c.fillStyle = j.fuel < 20 ? WARN : AMBER; c.fillRect(tx - 10 * u, ty + th * (1 - j.fuel / 100), 4 * u, (th * j.fuel) / 100);
  }

  /** Touch layout: ammunition is on the buttons, so only the hull is left to show. */
  private hull(j: JetState) {
    const c = this.c, u = this.u, w = 150 * u, x = this.w / 2 - w / 2, y = this.h - this.safe.b - 16 * u, hp = clamp(j.hp / 100, 0, 1), col = hp < 0.35 ? WARN : hp < 0.65 ? AMBER : INK;
    c.fillStyle = 'rgba(4,16,18,.45)'; c.fillRect(x, y, w, 8 * u); c.fillStyle = col; c.fillRect(x, y, w * hp, 8 * u);
    this.text('HULL', x, y - 11 * u, 11); this.text(`${Math.ceil(j.hp)}`, x + w, y - 11 * u, 11, col, 'right');
  }

  private weapons(j: JetState) {
    const c = this.c, u = this.u, x = this.w - this.safe.r - 26 * u, y = this.h - this.safe.b - 122 * u;
    this.text('GUN', x - 150 * u, y, 12); this.text(String(j.ammo), x, y, 21, j.ammo < 80 ? WARN : INK, 'right', FONT, 700);
    const pips = (label: string, n: number, max: number, yy: number, cd: boolean) => { this.text(label, x - 150 * u, yy, 12); for (let k = 0; k < max; k++) { const w = 7 * u, px = x - (max - k) * 11 * u + 4 * u; c.beginPath(); c.rect(px, yy - 7 * u, w, 14 * u); if (k < n) { c.fillStyle = cd ? AMBER : INK; c.fill(); } this.stroke(INK, 0.9); } };
    pips('MSL', j.missiles, MISSILE.count, y + 28 * u, j.missileCd > 0);
    pips('FLR', j.flares, FLARE.count, y + 52 * u, false);
    const hw = 150 * u, hp = clamp(j.hp / 100, 0, 1);
    c.fillStyle = 'rgba(4,16,18,.45)'; c.fillRect(x - hw, y + 74 * u, hw, 9 * u); c.fillStyle = hp < 0.35 ? WARN : hp < 0.65 ? AMBER : INK; c.fillRect(x - hw, y + 74 * u, hw * hp, 9 * u);
    this.text('HULL', x - hw, y + 95 * u, 11); this.text(`${Math.ceil(j.hp)}`, x, y + 95 * u, 11, INK, 'right');
  }

  private radar(view: WorldView, j: JetState) {
    const c = this.c, u = this.u, R = (this.touch ? 74 : 84) * u, cx = this.safe.l + (this.touch ? 14 : 26) * u + R, cy = this.touch ? this.safe.t + 28 * u + R : this.h - this.safe.b - 26 * u - R, range = 4200;
    f.set(0, 0, -1).applyQuaternion(j.rquat);
    const hd = Math.atan2(f.x, -f.z), cs = Math.cos(hd), sn = Math.sin(hd);
    const at = (x: number, z: number): [number, number, number] => { const dx = x - j.rpos.x, dz = z - j.rpos.z; const px = ((dx * cs + dz * sn) / range) * R, py = ((-dx * sn + dz * cs) / range) * R; return [cx + px, cy + py, Math.hypot(px, py)]; };
    c.save(); c.beginPath(); c.arc(cx, cy, R, 0, 7); c.fillStyle = 'rgba(4,20,22,.5)'; c.fill(); c.clip();
    c.fillStyle = 'rgba(185,255,210,.2)';
    for (const i of ISLANDS) { const [x, y] = at(i.x, i.z); c.beginPath(); c.arc(x, y, Math.max(2, (i.r / range) * R), 0, 7); c.fill(); }
    c.strokeStyle = 'rgba(185,255,210,.25)'; c.lineWidth = 1; c.beginPath(); c.arc(cx, cy, R / 2, 0, 7); c.moveTo(cx, cy); c.lineTo(cx - R * 0.5, cy - R); c.moveTo(cx, cy); c.lineTo(cx + R * 0.5, cy - R); c.stroke();
    c.restore();
    c.beginPath(); c.arc(cx, cy, R, 0, 7); this.stroke(INK, 1.2);
    const edge = (p: [number, number, number]): [number, number, boolean] => (p[2] > R ? [cx + ((p[0] - cx) / p[2]) * R, cy + ((p[1] - cy) / p[2]) * R, true] : [p[0], p[1], false]);
    for (const t of [0, 1] as const) { carrierPos(t, view.match.roundTime, a); const [x, y] = edge(at(a.x, a.z)); c.save(); c.translate(x, y); c.rotate((t ? Math.PI : 0) - hd); c.fillStyle = TEAM[t]; c.fillRect(-2.5 * u, -8 * u, 5 * u, 16 * u); c.restore(); }
    for (const o of view.jets) {
      if (o.mode === 'dead' || o === j) continue;
      const [x, y, off] = edge(at(o.rpos.x, o.rpos.z));
      f.set(0, 0, -1).applyQuaternion(o.rquat);
      c.save(); c.translate(x, y); c.rotate(Math.atan2(f.x, -f.z) - hd); const s = (off ? 3 : 5) * u; this.path([[0, -s * 1.4], [s, s], [0, s * 0.4], [-s, s]], true); c.fillStyle = TEAM[o.team]; c.fill(); c.restore();
      if (o.id === j.target) { c.beginPath(); c.arc(x, y, 9 * u, 0, 7); c.strokeStyle = TEAM[o.team]; c.lineWidth = 1.2; c.stroke(); }
    }
    for (const m of view.missiles) { const p = at(m.rpos.x, m.rpos.z); if (p[2] < R) { c.fillStyle = m.target === j.id ? WARN : '#fff'; c.fillRect(p[0] - 1.5, p[1] - 1.5, 3, 3); } }
    this.path([[cx, cy - 6 * u], [cx + 4.5 * u, cy + 5 * u], [cx - 4.5 * u, cy + 5 * u]], true); c.fillStyle = INK; c.fill();
    const deg = ((Math.round((hd * 180) / Math.PI) % 360) + 360) % 360;
    this.text(String(deg).padStart(3, '0'), cx, cy - R - 12 * u, 13, INK, 'center');
  }

  private score(view: WorldView, info: HudInfo) {
    const c = this.c, u = this.u, m = view.match, cx = this.w / 2, y = this.safe.t + 30 * u;
    const s = Math.floor(m.roundTime), clock = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
    this.text(clock, cx, y, 17, INK, 'center', FONT, 700);
    this.text(`Round ${Math.max(1, m.round)} of ${TOTAL_ROUNDS}`, cx, y + 21 * u, 14, INK, 'center', HEAD, 600);
    for (const t of [0, 1]) {
      const d = t ? 1 : -1;
      this.text(String(m.wins[t]), cx + d * 62 * u, y + 2 * u, 34, TEAM[t], 'center', HEAD, 800);
      view.jets.filter((j) => j.team === t).forEach((j, k) => { const x = cx + d * (96 + k * 19) * u; this.path([[x, y - 11 * u], [x + 7.5 * u, y + 8 * u], [x, y + 4 * u], [x - 7.5 * u, y + 8 * u]], true); if (j.mode === 'dead') { c.globalAlpha = 0.6; this.stroke(TEAM[t], 0.8); c.globalAlpha = 1; } else { c.lineWidth = 2; c.strokeStyle = 'rgba(4,14,16,.5)'; c.stroke(); c.fillStyle = TEAM[t]; c.fill(); } });
    }
    const feedY = this.safe.t + (this.touch ? 56 + 14 * u : 30 * u); // touch: below the row of small buttons
    this.feed.slice(this.touch ? -3 : 0).forEach((x, k) => { c.globalAlpha = clamp(x.t, 0, 1); this.text(x.text, this.w - this.safe.r - (this.touch ? 12 : 24 * u), feedY + k * 21 * u, 16, x.col, 'right', HEAD, 600); });
    c.globalAlpha = 0.7;
    const tx = this.safe.l + (this.touch ? 176 : 24) * u, ty = this.safe.t + 26 * u; // touch: beside the radar
    if (info.online) this.text(`${Math.round(info.ping)} ms`, tx, ty, 11);
    if (info.debug) this.text(info.debug, tx, ty + Math.max(12, 16 * u), 11);
    c.globalAlpha = 1;
  }

  private messages(view: WorldView, me: JetState | undefined, j: JetState, time: number, info: HudInfo) {
    const u = this.u, cx = this.w / 2, m = view.match, blink = Math.sin(time * 14) > -0.2;
    const big = (s: string, y: number, col: string, size = 30) => this.text(s, cx, y, size, col, 'center', HEAD, 700);
    for (const n of this.notes) { this.c.globalAlpha = clamp(n.t * 2, 0, 1); big(n.text, this.h * 0.24, n.col, 34); this.c.globalAlpha = 1; }
    for (const h of this.hurtDirs) { const p = this.project(h.p), x = (p.ok ? 1 : -1) * (p.x - cx), y = (p.ok ? 1 : -1) * (p.y - this.h / 2), g = Math.atan2(y, x), R = 120 * u; this.c.globalAlpha = h.t; this.c.beginPath(); this.c.arc(cx, this.h / 2, R, g - 0.3, g + 0.3); this.stroke(WARN, 5); this.c.globalAlpha = 1; }
    if (!me || m.phase === 'roundEnd' || m.phase === 'matchEnd') return;
    if (me.mode === 'dead') {
      big('Aircraft lost', this.h * 0.7, WARN, 34);
      this.text(j !== me ? `Watching ${j.name}` : 'Your squad fights on', cx, this.h * 0.7 + 30 * u, 14, INK, 'center');
      if (!info.online) this.text(info.fastForward ? 'Skipping ahead' : info.touch ? 'Hold Skip ahead to speed up' : info.pad ? 'Hold A to skip ahead' : 'Hold Enter to skip ahead', cx, this.h * 0.7 + 52 * u, 13, AMBER, 'center');
      return;
    }
    if (me.mode === 'deck') {
      const wait = launchTime(me.slot, m.doctrine[me.team]) - m.roundTime, y = this.h * 0.7;
      const up = info.touch ? 'Slider up' : info.pad ? 'Right stick up' : 'Hold Shift', fire = info.pad ? 'Right trigger' : 'Space';
      if (me.throttle < 0.62) big(`${up}: throttle up`, y, AMBER);
      else if (wait > 0) big(`Hold for launch ${Math.ceil(wait)}`, y, INK);
      else big(info.touch ? 'Tap Launch' : `${fire}: launch`, y, blink ? '#fff' : AMBER);
      const wave = m.doctrine[me.team] === 'staggered' ? (me.slot % 2 ? 'Staggered launch, wave 2' : 'Staggered launch, wave 1') : 'Squad launches together';
      this.text(wait > 0 ? wave : `Deck crew fires for you in ${Math.max(0, Math.ceil(LAUNCH_WINDOW + wait))}`, cx, y + 30 * u, 13, INK, 'center');
      return;
    }
    if (me.mode === 'catapult' || me.airTime < 4) { big('Ease the nose up', this.h * 0.7, me.pos.y < 24 && me.airTime > 0.8 ? WARN : AMBER); this.text(info.touch ? (info.invert ? 'Push the stick up' : 'Pull the stick down') : info.pad ? 'Pull the left stick back' : 'Hold S, the down arrow, or move the mouse up', cx, this.h * 0.7 + 30 * u, 13, INK, 'center'); }
    const y = this.h * 0.33;
    if (me.oob >= 0) big(`Leaving the combat area: turn back ${Math.ceil(me.oob)}`, y, blink ? WARN : AMBER);
    else if (info.pullUp && blink) big('PULL UP', y, WARN, 40);
    else if (me.threat >= 0 && blink) big(`MISSILE ${(me.threat / 1000).toFixed(1)}   ${info.touch ? 'Tap flares' : `${info.pad ? 'B' : 'G'}: flares`}`, y, WARN);
    else if (me.stalled && blink) big('STALL: nose down, add power', y, AMBER);
  }
  static teamColor = (t: number) => TEAM[t];
  static teamName = (t: number) => TEAM_NAMES[t as 0 | 1];
}
