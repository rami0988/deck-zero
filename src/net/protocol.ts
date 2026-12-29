import type { Difficulty, Doctrine, InputFrame, JetMode, JetState, MatchState, SimEvent, Stats, Team, WorldView } from '../sim/types';

export interface LobbyPlayer { id: string; name: string; team: Team; ready: boolean; vote: Doctrine }
export interface LobbyState {
  code: string;
  host: string;
  teamSize: number;
  difficulty: Difficulty;
  players: LobbyPlayer[];
  inMatch: boolean;
}

export interface ClientToServer {
  join: (m: { name: string; code: string; create: boolean }, ack: (r: { ok: boolean; error?: string; lobby?: LobbyState }) => void) => void;
  leave: () => void;
  lobby: (m: Partial<Pick<LobbyPlayer, 'name' | 'team' | 'ready' | 'vote'>>) => void;
  rules: (m: { teamSize?: number; difficulty?: Difficulty }) => void;
  input: (frames: PackedInput[]) => void;
  clock: (sent: number, ack: (sent: number) => void) => void;
}
export interface ServerToClient {
  lobby: (l: LobbyState) => void;
  start: (m: { you: number; roster: { id: number; team: Team; slot: number; name: string; bot: boolean }[] }) => void;
  snap: (s: Snapshot) => void;
}

/* ---- Compact wire formats ---- */
export type PackedInput = [seq: number, viewTick: number, pitch: number, roll: number, yaw: number, throttle: number, buttons: number];
export const packInput = (i: InputFrame): PackedInput => [
  i.seq, i.viewTick, r3(i.pitch), r3(i.roll), r3(i.yaw), r3(i.throttle),
  +i.ab | (+i.guns << 1) | (+i.missile << 2) | (+i.flare << 3) | (+i.launch << 4) | (+i.target << 5),
];
const axis = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(-1, Math.min(1, v)) : 0);
const int = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.floor(v)) : 0);
/** Never trusts the sender: every value is type-checked and clamped. */
export function unpackInput(p: unknown): InputFrame | null {
  if (!Array.isArray(p) || p.length !== 7) return null;
  const b = int(p[6]);
  return {
    seq: int(p[0]), viewTick: int(p[1]), pitch: axis(p[2]), roll: axis(p[3]), yaw: axis(p[4]), throttle: axis(p[5]),
    ab: !!(b & 1), guns: !!(b & 2), missile: !!(b & 4), flare: !!(b & 8), launch: !!(b & 16), target: !!(b & 32),
  };
}
/** The client flies with the rounded values it sends, so prediction matches the server exactly. */
export const quantizeInput = (i: InputFrame): InputFrame => ({ ...i, pitch: r3(i.pitch), roll: r3(i.roll), yaw: r3(i.yaw), throttle: r3(i.throttle) });

const r3 = (v: number) => Math.round(v * 1000) / 1000;
const r2 = (v: number) => Math.round(v * 100) / 100;
const r4 = (v: number) => Math.round(v * 1e4) / 1e4;
const MODES: JetMode[] = ['deck', 'catapult', 'air', 'dead'];

export interface Snapshot {
  tick: number;
  ack: number; // last input of yours the server has applied
  match: MatchState;
  jets: number[][];
  missiles: number[][];
  names: string[];
  stats: Stats[];
  me: number[] | null; // full-precision state of your own jet, for reconciliation
  events: SimEvent[];
}

export function packSnapshot(w: WorldView, tick: number, events: SimEvent[]): Omit<Snapshot, 'ack' | 'me'> {
  return {
    tick,
    match: w.match,
    names: w.jets.map((j) => j.name),
    stats: w.jets.map((j) => j.stats),
    jets: w.jets.map((j) => [
      MODES.indexOf(j.mode), r2(j.pos.x), r2(j.pos.y), r2(j.pos.z), r4(j.quat.x), r4(j.quat.y), r4(j.quat.z), r4(j.quat.w),
      r2(j.vel.x), r2(j.vel.y), r2(j.vel.z), r2(j.throttle), +j.abOn, Math.round(j.hp), r2(j.g), r2(j.airTime), +j.bot,
    ]),
    missiles: w.missiles.map((m) => [m.id, m.owner, m.target, r2(m.pos.x), r2(m.pos.y), r2(m.pos.z), r2(m.vel.x), r2(m.vel.y), r2(m.vel.z)]),
    events,
  };
}
export function applyJet(j: JetState, a: number[]) {
  j.mode = MODES[a[0]];
  j.throttle = a[11]; j.abOn = !!a[12]; j.hp = a[13]; j.g = a[14]; j.airTime = a[15]; j.bot = !!a[16];
}

const ME_FIELDS = ['throttle', 'fuel', 'hp', 'g', 'alpha', 'catTime', 'airTime', 'gunCd', 'missileCd', 'flareCd', 'ammo', 'missiles', 'flares', 'target', 'lock', 'threat', 'oob'] as const;
export const packMe = (j: JetState): number[] => [
  MODES.indexOf(j.mode), ...j.pos.toArray(), ...j.quat.toArray(), ...j.vel.toArray(), ...j.rate.toArray(), +j.abOn, +j.stalled,
  ...ME_FIELDS.map((k) => j[k]),
];
export function applyMe(j: JetState, a: number[]) {
  j.mode = MODES[a[0]];
  j.pos.fromArray(a, 1); j.quat.fromArray(a, 4); j.vel.fromArray(a, 8); j.rate.fromArray(a, 11);
  j.abOn = !!a[14]; j.stalled = !!a[15];
  ME_FIELDS.forEach((k, n) => { j[k] = a[16 + n]; });
}
