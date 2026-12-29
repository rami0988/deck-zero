import type { Server, Socket } from 'socket.io';
import { DT, MAX_TEAM, SNAPSHOT_EVERY } from '../src/sim/constants';
import { packMe, packSnapshot, unpackInput, type ClientToServer, type LobbyPlayer, type LobbyState, type ServerToClient } from '../src/net/protocol';
import type { Difficulty, Doctrine, InputFrame, SimEvent, Team } from '../src/sim/types';
import { World } from '../src/sim/World';

export type IO = Server<ClientToServer, ServerToClient>;
export type Sock = Socket<ClientToServer, ServerToClient>;
interface Pilot extends LobbyPlayer { sock: Sock; queue: InputFrame[]; late: number; debt: number; ack: number; lastSeq: number }

export const cleanName = (n: unknown) => (typeof n === 'string' ? n.replace(/[^\p{L}\p{N} _.-]/gu, '').trim().slice(0, 14) : '') || 'Pilot';

/** One lobby plus the authoritative match it runs. */
export class Room {
  private pilots = new Map<string, Pilot>();
  private world: World | null = null;
  private timer: NodeJS.Timeout | null = null;
  private last = 0;
  private acc = 0;
  private events: SimEvent[] = [];
  private host = '';
  private teamSize = MAX_TEAM;
  private difficulty: Difficulty = 'veteran';

  constructor(readonly code: string) {}
  get empty() { return this.pilots.size === 0; }

  state(): LobbyState {
    return {
      code: this.code, host: this.host, teamSize: this.teamSize, difficulty: this.difficulty, inMatch: !!this.world,
      players: [...this.pilots.values()].map(({ id, name, team, ready, vote }) => ({ id, name, team, ready, vote })),
    };
  }
  private count = (t: Team) => [...this.pilots.values()].filter((p) => p.team === t).length;
  private broadcast() { for (const p of this.pilots.values()) p.sock.emit('lobby', this.state()); }

  add(sock: Sock, name: string): string | null {
    if (this.world) return 'That match is already flying. Try again when it ends.';
    if (this.pilots.size >= this.teamSize * 2) return 'That room is full.';
    const team: Team = this.count(0) <= this.count(1) ? 0 : 1;
    this.pilots.set(sock.id, { id: sock.id, name: cleanName(name), team, ready: false, vote: 'together', sock, queue: [], late: 0, debt: 0, ack: 0, lastSeq: 0 });
    if (!this.host) this.host = sock.id;
    this.broadcast();
    return null;
  }

  remove(id: string) {
    if (!this.pilots.delete(id)) return;
    this.world?.release(id); // a bot takes the stick
    if (this.host === id) this.host = this.pilots.keys().next().value ?? '';
    if (this.empty) this.stop();
    else { this.broadcast(); this.tryStart(); }
  }

  update(id: string, m: unknown) {
    const p = this.pilots.get(id);
    if (!p || !m || typeof m !== 'object') return;
    const u = m as Record<string, unknown>;
    if (u.name !== undefined) p.name = cleanName(u.name);
    if (u.vote === 'together' || u.vote === 'staggered') {
      p.vote = u.vote;
      this.world?.match.phase === 'roundEnd' && this.world.setDoctrine(p.team, this.doctrine(p.team));
    }
    if (!this.world) {
      if ((u.team === 0 || u.team === 1) && u.team !== p.team && this.count(u.team) < this.teamSize) { p.team = u.team; p.ready = false; }
      if (typeof u.ready === 'boolean') p.ready = u.ready;
    }
    this.broadcast();
    this.tryStart();
  }

  rules(id: string, m: { teamSize?: unknown; difficulty?: unknown } | null) {
    if (id !== this.host || this.world || !m) return;
    const n = Number(m.teamSize);
    if (Number.isInteger(n) && n >= 1 && n <= MAX_TEAM && Math.max(this.count(0), this.count(1)) <= n) this.teamSize = n;
    if (m.difficulty === 'rookie' || m.difficulty === 'veteran' || m.difficulty === 'ace') this.difficulty = m.difficulty;
    this.broadcast();
  }

  /** The squad's vote decides. A tie launches everyone together. */
  private doctrine(t: Team): Doctrine {
    const v = [...this.pilots.values()].filter((p) => p.team === t);
    return v.filter((p) => p.vote === 'staggered').length > v.length / 2 ? 'staggered' : 'together';
  }

  private tryStart() {
    const all = [...this.pilots.values()];
    if (this.world || !all.length || !all.every((p) => p.ready)) return;
    const w = new World(
      all.map((p) => ({ controller: p.id, name: p.name, team: p.team })),
      { teamSize: this.teamSize, difficulty: this.difficulty, seed: (Math.random() * 1e9) | 0 },
      [this.doctrine(0), this.doctrine(1)],
    );
    this.world = w;
    const byJet = new Map(all.map((p) => [w.jetOf(p.id), p]));
    w.inputs = (jet) => {
      const p = byJet.get(jet);
      if (!p) return null;
      // Ticks we already flew on the pilot's behalf are paid back, so nobody gains time.
      while (p.debt > 0 && p.queue.length) { p.ack = p.queue.shift()!.seq; p.debt--; }
      if (!p.queue.length) {
        if (++p.late <= 12) return null; // short gap: wait, the frames are on their way
        p.debt = Math.min(p.debt + 1, 120);
        return []; // long gap: fly on with the last command
      }
      p.late = 0;
      // One frame per tick; catch up gently if the queue has built up after a network hiccup.
      const out = p.queue.splice(0, p.queue.length > 6 ? 2 : 1);
      if (out.length) p.ack = out[out.length - 1].seq;
      return out;
    };
    const roster = w.jets.map((j) => ({ id: j.id, team: j.team, slot: j.slot, name: j.name, bot: j.bot }));
    for (const p of all) {
      p.queue = []; p.late = p.debt = p.ack = p.lastSeq = 0;
      p.sock.emit('start', { you: w.jetOf(p.id), roster });
    }
    this.broadcast();
    this.last = performance.now();
    this.acc = 0;
    this.timer = setInterval(() => this.loop(), 1000 / 120);
  }

  input(id: string, frames: unknown) {
    const p = this.pilots.get(id);
    if (!p || !this.world || !Array.isArray(frames)) return;
    for (const raw of frames.slice(0, 8)) {
      const i = unpackInput(raw);
      // Reject replays, and cap the queue so nobody can bank ticks and move faster than time.
      if (i && i.seq > p.lastSeq && p.queue.length < 20) { p.lastSeq = i.seq; p.queue.push(i); }
    }
  }

  private loop() {
    const now = performance.now();
    this.acc += Math.min(0.25, (now - this.last) / 1000);
    this.last = now;
    while (this.acc >= DT && this.world) {
      this.acc -= DT;
      this.world.step();
      this.events.push(...this.world.drainEvents());
      if (this.world.tick % SNAPSHOT_EVERY === 0) this.sendSnapshot(this.world);
      if (this.world.match.phase === 'matchEnd') { this.sendSnapshot(this.world); this.finish(); }
    }
  }

  private sendSnapshot(w: World) {
    const base = packSnapshot(w, w.tick, this.events);
    this.events = [];
    for (const p of this.pilots.values()) {
      const j = w.jets[w.jetOf(p.id)];
      p.sock.emit('snap', { ...base, ack: p.ack, me: j ? packMe(j) : null });
    }
  }

  private finish() {
    this.stop();
    for (const p of this.pilots.values()) p.ready = false;
    this.broadcast();
  }
  private stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.world = null;
    this.events = [];
  }
}
