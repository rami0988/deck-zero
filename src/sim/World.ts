import { Quaternion, Vector3 } from 'three';
import { BotController } from '../ai/BotController';
import {
  ARENA_RADIUS, CALLSIGNS, DT, FLARE, GUN, LAUNCH_WINDOW, MAX_REWIND_TICKS, MISSILE,
  OUT_OF_BOUNDS_TIME, ROUND_END_TIME, ROUND_TIME_LIMIT, SCORE, TICK_RATE, TOTAL_ROUNDS,
} from './constants';
import { forwardOf, stepJet } from './flightModel';
import { clamp, makeRng } from './math';
import {
  emptyInput, emptyStats,
  type Doctrine, type InputFrame, type JetState, type MatchConfig, type MatchState,
  type MissileState, type PilotSlot, type SimEvent, type Team, type WorldView,
} from './types';
import { carrierHeight, cloudBlocks, lanePose, launchTime, terrainBlocks, terrainHeight } from './worldgen';

interface Bullet { p: Vector3; v: Vector3; owner: number; team: Team; life: number; rewind: number }
interface FlareBody { p: Vector3; v: Vector3; life: number; tested: Set<number> }

const HISTORY = 32;
const f = new Vector3(), d = new Vector3(), a = new Vector3(), b = new Vector3();
const arr = (v: Vector3) => [Math.round(v.x * 100) / 100, Math.round(v.y * 100) / 100, Math.round(v.z * 100) / 100];

export function makeJet(id: number, team: Team, slot: number, name: string, bot: boolean): JetState {
  return {
    id, team, slot, name, bot, mode: 'deck',
    pos: new Vector3(), quat: new Quaternion(), vel: new Vector3(), rate: new Vector3(),
    throttle: 0, abOn: false, fuel: 100, hp: 100, g: 1, alpha: 0, stalled: false, catTime: 0, airTime: 0,
    gunCd: 0, missileCd: 0, flareCd: 0, ammo: GUN.ammo, missiles: MISSILE.count, flares: FLARE.count,
    target: -1, lock: 0, threat: -1, oob: -1, stats: emptyStats(), rpos: new Vector3(), rquat: new Quaternion(),
  };
}

/** Muzzle position and velocity for the next round. Also used by the client to predict its own tracers. */
export function muzzle(j: JetState, rng: () => number, p: Vector3, v: Vector3) {
  p.set(0.9, 0.35, -5.5).applyQuaternion(j.quat).add(j.pos);
  v.set((rng() - 0.5) * 2 * GUN.spread, (rng() - 0.5) * 2 * GUN.spread, -1).normalize()
    .applyQuaternion(j.quat).multiplyScalar(GUN.speed).add(j.vel);
}
export const gunReady = (j: JetState, i: InputFrame) =>
  i.guns && j.mode === 'air' && j.airTime > 1 && j.gunCd <= 0 && j.ammo > 0;

/** The authoritative game. Runs in the browser for solo play and in Node for online play. */
export class World implements WorldView {
  tick = 0;
  jets: JetState[] = [];
  missiles: MissileState[] = [];
  match: MatchState;
  events: SimEvent[] = [];
  /**
   * Input frames a human jet consumes this tick (usually one). `null` means "packet is late,
   * freeze this jet for a tick": it advances only with its pilot's input, so replay stays exact.
   */
  inputs: (jetId: number) => InputFrame[] | null = () => null;

  private bullets: Bullet[] = [];
  private flares: FlareBody[] = [];
  private bots = new Map<number, BotController>();
  private controllers = new Map<string, number>();
  private damageLog: Map<number, { dmg: number; at: number; how: 'guns' | 'missile' }>[] = [];
  private history: Vector3[][] = [];
  private lastInput: InputFrame[] = [];
  private nextMissile = 1;
  private rng: () => number;

  constructor(pilots: PilotSlot[], private config: MatchConfig, doctrine: [Doctrine, Doctrine]) {
    this.rng = makeRng(config.seed);
    let id = 0;
    for (const team of [0, 1] as Team[]) {
      const humans = pilots.filter((p) => p.team === team).slice(0, config.teamSize);
      for (let slot = 0; slot < config.teamSize; slot++, id++) {
        const h = humans[slot];
        const j = makeJet(id, team, slot, h ? h.name : CALLSIGNS[team][slot], !h);
        this.jets.push(j);
        if (h) this.controllers.set(h.controller, id);
        else this.addBot(id);
        this.history.push(Array.from({ length: HISTORY }, () => new Vector3()));
        this.damageLog.push(new Map());
        this.lastInput.push(emptyInput());
      }
    }
    this.match = {
      phase: 'launch', round: 0, wins: [0, 0], phaseTime: 0, roundTime: 0,
      doctrine: [...doctrine], lastWinner: -1, matchWinner: -1, endReason: '',
    };
    this.startRound();
  }

  jetOf = (controller: string) => this.controllers.get(controller) ?? -1;

  /** A pilot left: a bot takes over the same aircraft mid-flight. */
  release(controller: string) {
    const id = this.controllers.get(controller);
    if (id === undefined) return;
    this.controllers.delete(controller);
    const j = this.jets[id];
    j.bot = true;
    j.name = CALLSIGNS[j.team][j.slot];
    this.addBot(id);
  }
  private addBot(id: number) {
    this.bots.set(id, new BotController(id, this.config.difficulty, makeRng(this.config.seed * 31 + id * 977)));
  }

  setDoctrine(team: Team, v: Doctrine) { this.match.doctrine[team] = v; }

  drainEvents(): SimEvent[] {
    const e = this.events;
    this.events = [];
    return e;
  }

  private startRound() {
    const m = this.match;
    m.round++;
    m.phase = 'launch';
    m.phaseTime = m.roundTime = 0;
    this.bullets = [];
    this.missiles = [];
    this.flares = [];
    for (const j of this.jets) {
      const fresh = makeJet(j.id, j.team, j.slot, j.name, j.bot);
      fresh.stats = j.stats;
      fresh.pos = j.pos; fresh.quat = j.quat; fresh.rpos = j.rpos; fresh.rquat = j.rquat;
      Object.assign(j, fresh);
      lanePose(j.team, j.slot, 0, 0, j.pos, j.quat);
      j.rpos.copy(j.pos);
      j.rquat.copy(j.quat);
      this.damageLog[j.id].clear();
      this.bots.get(j.id)?.reset();
      for (const h of this.history[j.id]) h.copy(j.pos);
    }
    this.events.push({ t: 'round', n: m.round });
  }

  step() {
    const m = this.match;
    this.tick++;
    m.phaseTime += DT;
    if (m.phase === 'matchEnd') return;
    if (m.phase === 'roundEnd' && m.phaseTime >= ROUND_END_TIME) {
      if (m.round >= TOTAL_ROUNDS) return this.finishMatch();
      this.startRound();
      return;
    }
    m.roundTime += DT;

    for (const j of this.jets) {
      if (j.mode === 'dead') { this.inputs(j.id); continue; }
      const bot = this.bots.get(j.id);
      const frames = bot ? [bot.think(j, this, DT)] : this.inputs(j.id);
      if (!frames) continue;
      if (!frames.length) frames.push(this.lastInput[j.id]); // long dropout: hold the last command
      for (const i of frames) this.runJet(j, i);
      this.lastInput[j.id] = frames[frames.length - 1];
    }
    this.stepFlares();
    this.stepBullets();
    this.stepMissiles();
    for (const j of this.jets) if (j.mode === 'air') this.checkEnvironment(j);

    const slot = this.tick % HISTORY;
    for (const j of this.jets) this.history[j.id][slot].copy(j.pos);
    this.updateRules();
  }

  private runJet(j: JetState, i: InputFrame) {
    if (j.mode === 'dead') return;
    const last = this.lastInput[j.id];
    const note = stepJet(j, i, DT, this.match.roundTime, this.match.doctrine[j.team]);
    if (note === 'catapult') this.events.push({ t: 'cat', by: j.id });
    if (j.mode !== 'air') return;
    this.updateSensors(j, i.target && !last.target);

    if (gunReady(j, i)) {
      j.gunCd += 1 / GUN.rate;
      j.ammo--;
      const p = new Vector3(), v = new Vector3();
      muzzle(j, this.rng, p, v);
      const rewind = j.bot ? 0 : clamp(this.tick - i.viewTick, 0, MAX_REWIND_TICKS);
      this.bullets.push({ p, v, owner: j.id, team: j.team, life: GUN.life, rewind });
      this.events.push({ t: 'shot', by: j.id, p: arr(p), v: arr(v) });
    }
    if (i.missile && !last.missile && j.missiles > 0 && j.missileCd <= 0 && j.lock >= 1 && j.target >= 0) {
      j.missiles--;
      j.missileCd = MISSILE.cooldown;
      j.lock = 0.35;
      const p = new Vector3(j.missiles % 2 ? 4.6 : -4.6, -0.9, 0).applyQuaternion(j.quat).add(j.pos);
      this.missiles.push({
        id: this.nextMissile++, owner: j.id, target: j.target, pos: p, rpos: p.clone(),
        vel: j.vel.clone().addScaledVector(forwardOf(j, f), 30), life: MISSILE.life,
      });
      this.events.push({ t: 'missile', by: j.id, at: j.target, p: arr(p) });
    }
    if (i.flare && !last.flare && j.flares > 0 && j.flareCd <= 0) {
      j.flares--;
      j.flareCd = FLARE.cooldown;
      const v = j.vel.clone().multiplyScalar(0.55);
      v.y -= 22;
      this.flares.push({ p: j.pos.clone(), v, life: FLARE.life, tested: new Set() });
      this.events.push({ t: 'flare', by: j.id, p: arr(j.pos), v: arr(v) });
    }
  }

  /** Target selection and infrared lock. */
  private updateSensors(j: JetState, cycle: boolean) {
    forwardOf(j, f);
    const angleTo = (o: JetState) => d.subVectors(o.pos, j.pos).normalize().angleTo(f);
    const foes = this.jets.filter((o) => o.team !== j.team && o.mode !== 'dead' && o.mode !== 'deck');
    if (cycle && foes.length) {
      const sorted = foes.slice().sort((x, y) => angleTo(x) - angleTo(y));
      const at = sorted.findIndex((o) => o.id === j.target);
      j.target = sorted[(at + 1) % sorted.length].id;
      j.lock = 0;
    }
    let t = foes.find((o) => o.id === j.target);
    // Keep a target while it is roughly ahead, otherwise take whatever is nearest the nose.
    if (!t || (angleTo(t) > 1.25 && this.tick % 20 === 0)) {
      let best = Infinity;
      for (const o of foes) {
        const s = angleTo(o) * 2200 + o.pos.distanceTo(j.pos) * 0.5;
        if (s < best) { best = s; t = o; }
      }
      if ((t?.id ?? -1) !== j.target) { j.target = t?.id ?? -1; j.lock = 0; }
    }
    if (!t || t.mode !== 'air' || t.airTime < 2) { j.lock = 0; return; }
    const range = t.pos.distanceTo(j.pos);
    let seen = range < MISSILE.range && angleTo(t) < MISSILE.cone;
    if (seen && (this.tick + j.id) % 6 === 0) seen = !terrainBlocks(j.pos, t.pos) && !cloudBlocks(j.pos, t.pos);
    if (seen) {
      const rear = t.vel.clone().normalize().dot(d.subVectors(t.pos, j.pos).normalize()); // hot exhaust locks faster
      j.lock = Math.min(1, j.lock + (DT / MISSILE.lockTime) * (0.65 + 0.5 * Math.max(0, rear)));
    } else j.lock = Math.max(0, j.lock - DT * (j.lock > 0.99 ? 6 : 2.2));
  }

  private stepBullets() {
    for (const s of this.bullets) {
      a.copy(s.p);
      s.v.y -= 9.81 * DT;
      s.p.addScaledVector(s.v, DT);
      s.life -= DT;
      for (const j of this.jets) {
        if (j.team === s.team || j.mode !== 'air') continue;
        // Lag compensation: test against where the target was on the shooter's screen.
        const at = s.rewind ? this.history[j.id][(this.tick - s.rewind + HISTORY * 4) % HISTORY] : j.pos;
        d.subVectors(s.p, a);
        const t = clamp(b.subVectors(at, a).dot(d) / d.lengthSq(), 0, 1);
        if (b.copy(a).addScaledVector(d, t).distanceToSquared(at) < GUN.hitRadius ** 2) {
          s.life = 0;
          this.events.push({ t: 'hit', id: j.id, by: s.owner, p: arr(b), dmg: GUN.damage });
          this.damage(j, s.owner, GUN.damage, 'guns');
          break;
        }
      }
      if (s.life > 0 && s.p.y < 0) {
        s.life = 0;
        if (this.rng() < 0.35) this.events.push({ t: 'boom', kind: 'splash', p: arr(s.p), v: [0, 0, 0] });
      } else if (s.life > 0 && s.p.y < 560 && terrainHeight(s.p.x, s.p.z) > s.p.y) s.life = 0;
    }
    this.bullets = this.bullets.filter((s) => s.life > 0);
  }

  private stepFlares() {
    for (const s of this.flares) {
      s.life -= DT;
      s.v.multiplyScalar(1 - 1.1 * DT);
      s.v.y -= 9.81 * DT;
      s.p.addScaledVector(s.v, DT);
    }
    this.flares = this.flares.filter((s) => s.life > 0);
  }

  private stepMissiles() {
    for (const j of this.jets) j.threat = -1;
    for (const m of this.missiles) {
      m.life -= DT;
      const age = MISSILE.life - m.life;
      const t = m.target >= 0 ? this.jets[m.target] : undefined;
      let speed = m.vel.length();
      const dir = f.copy(m.vel).divideScalar(speed || 1).clone();
      if (t && t.mode === 'air' && age > MISSILE.arm) {
        const range = t.pos.distanceTo(m.pos);
        t.threat = t.threat < 0 ? range : Math.min(t.threat, range);
        // Aim ahead of the target, corrected for closing time.
        const tt = Math.min(2.5, range / speed);
        d.copy(t.pos).addScaledVector(t.vel, tt).sub(m.pos).normalize();
        const off = d.angleTo(dir);
        if (off > 1.0) m.target = -1; // target left the seeker's field of view
        else if (off > 1e-4) dir.lerp(d, Math.min(1, (MISSILE.turn * DT) / off)).normalize();
        for (const s of this.flares) {
          if (s.tested.has(m.id) || s.p.distanceTo(m.pos) > 900) continue;
          s.tested.add(m.id);
          if (d.subVectors(s.p, m.pos).normalize().angleTo(dir) < 0.6 && this.rng() < FLARE.seduce) { m.target = -1; break; }
        }
        if (range < MISSILE.fuse) {
          m.life = -1;
          this.events.push({ t: 'hit', id: t.id, by: m.owner, p: arr(m.pos), dmg: MISSILE.damage });
          this.damage(t, m.owner, MISSILE.damage * (0.85 + 0.35 * this.rng()), 'missile');
        }
      }
      speed = Math.min(MISSILE.speed, speed + MISSILE.accel * DT);
      m.vel.copy(dir).multiplyScalar(speed);
      m.pos.addScaledVector(m.vel, DT);
      if (m.life > 0 && (m.pos.y < 0 || terrainHeight(m.pos.x, m.pos.z) > m.pos.y)) m.life = -1;
      if (m.life <= 0) this.events.push({ t: 'boom', kind: m.pos.y < 2 ? 'splash' : 'missile', p: arr(m.pos), v: [0, 0, 0] });
    }
    this.missiles = this.missiles.filter((m) => m.life > 0);
  }

  private damage(j: JetState, by: number, amount: number, how: 'guns' | 'missile') {
    if (j.mode === 'dead' || this.match.phase === 'roundEnd') return;
    const real = Math.min(amount, j.hp);
    j.hp -= amount;
    const s = this.jets[by].stats;
    s.damage += real;
    s.score += real * SCORE.damage;
    const log = this.damageLog[j.id];
    log.set(by, { dmg: (log.get(by)?.dmg ?? 0) + real, at: this.tick, how });
    if (j.hp <= 0) this.kill(j, by, how);
  }

  private kill(j: JetState, by: number, how: 'guns' | 'missile' | 'crash') {
    if (j.mode === 'dead') return;
    // Flying into the sea while being shot at still credits the attacker.
    const log = this.damageLog[j.id];
    if (by < 0) {
      let latest = -Infinity;
      for (const [id, r] of log) if (r.at > latest && this.tick - r.at < 12 * TICK_RATE) { latest = r.at; by = id; }
    }
    const assists = [...log].filter(([id, r]) => id !== by && r.dmg >= 12).map(([id]) => id);
    j.mode = 'dead';
    j.hp = 0;
    j.abOn = false;
    j.threat = -1;
    j.stats.deaths++;
    if (by >= 0) { this.jets[by].stats.kills++; this.jets[by].stats.score += SCORE.kill; }
    for (const id of assists) { this.jets[id].stats.assists++; this.jets[id].stats.score += SCORE.assist; }
    this.events.push({ t: 'boom', kind: 'jet', p: arr(j.pos), v: arr(j.vel) });
    this.events.push({ t: 'kill', id: j.id, by, how, assists });
  }

  private checkEnvironment(j: JetState) {
    const over = this.match.phase === 'roundEnd';
    const h = Math.max(1.2, terrainHeight(j.pos.x, j.pos.z) + 2);
    const ship = j.airTime > 1.5 ? carrierHeight(j.pos.x, j.pos.z, this.match.roundTime) : -1;
    if (j.pos.y < h || j.pos.y < ship + 1) {
      if (over) { j.vel.y = Math.abs(j.vel.y) + 20; j.pos.y = Math.max(h, ship + 1) + 1; return; }
      this.events.push({ t: 'boom', kind: j.pos.y < 3 ? 'splash' : 'ground', p: arr(j.pos), v: [0, 0, 0] });
      this.kill(j, -1, 'crash');
      return;
    }
    if (Math.hypot(j.pos.x, j.pos.z) > ARENA_RADIUS) {
      j.oob = (j.oob < 0 ? OUT_OF_BOUNDS_TIME : j.oob) - DT;
      if (j.oob <= 0 && !over) this.kill(j, -1, 'crash');
    } else j.oob = -1;
  }

  private updateRules() {
    const m = this.match;
    if (m.phase === 'launch') {
      const allUp = this.jets.every((j) => j.mode !== 'deck' && j.mode !== 'catapult');
      if (allUp || m.roundTime > launchTime(1, 'staggered') + LAUNCH_WINDOW + 5) { m.phase = 'combat'; m.phaseTime = 0; }
    }
    if (m.phase === 'roundEnd') return;
    const alive = [0, 1].map((t) => this.jets.filter((j) => j.team === t && j.mode !== 'dead').length);
    if (alive[0] && alive[1] && m.roundTime < ROUND_TIME_LIMIT) return;

    let winner: -1 | Team = -1;
    let why = 'elimination';
    if (alive[0] !== alive[1]) winner = alive[0] > alive[1] ? 0 : 1;
    if (alive[0] && alive[1]) {
      why = 'time limit';
      if (winner < 0) {
        const hull = [0, 1].map((t) => this.jets.reduce((s, j) => s + (j.team === t ? j.hp : 0), 0));
        if (Math.abs(hull[0] - hull[1]) > 0.5) winner = hull[0] > hull[1] ? 0 : 1;
      }
    }
    m.phase = 'roundEnd';
    m.phaseTime = 0;
    m.lastWinner = winner;
    m.endReason = winner < 0 ? 'draw' : why;
    if (winner !== -1) m.wins[winner]++;
    for (const j of this.jets) if (j.mode !== 'dead') { j.stats.survived++; j.stats.score += SCORE.survive; }
    this.missiles.length = 0;
    this.events.push({ t: 'roundEnd', winner });
  }

  private finishMatch() {
    const m = this.match;
    m.phase = 'matchEnd';
    m.phaseTime = 0;
    const pts = [0, 1].map((t) => this.jets.reduce((s, j) => s + (j.team === t ? j.stats.score : 0), 0));
    const [x, y] = m.wins[0] !== m.wins[1] ? m.wins : pts;
    m.matchWinner = x === y ? -1 : x > y ? 0 : 1;
  }
}
