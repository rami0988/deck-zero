import type { Quaternion, Vector3 } from 'three';

export type Team = 0 | 1;
export type Doctrine = 'together' | 'staggered';
export type Difficulty = 'rookie' | 'veteran' | 'ace';
export type JetMode = 'deck' | 'catapult' | 'air' | 'dead';
export type Phase = 'launch' | 'combat' | 'roundEnd' | 'matchEnd';

/** One tick of pilot intent. This is the only thing a client ever sends about its jet. */
export interface InputFrame {
  seq: number;
  viewTick: number; // server tick the client was looking at (used for lag compensation)
  pitch: number; // +1 = nose up
  roll: number; // +1 = roll right
  yaw: number; // +1 = nose right
  throttle: number; // rate, -1..1
  ab: boolean;
  guns: boolean;
  missile: boolean;
  flare: boolean;
  launch: boolean;
  target: boolean;
}

export const emptyInput = (): InputFrame => ({
  seq: 0, viewTick: 0, pitch: 0, roll: 0, yaw: 0, throttle: 0, ab: false,
  guns: false, missile: false, flare: false, launch: false, target: false,
});

export interface Stats { kills: number; deaths: number; assists: number; damage: number; survived: number; score: number }
export const emptyStats = (): Stats => ({ kills: 0, deaths: 0, assists: 0, damage: 0, survived: 0, score: 0 });

export interface JetState {
  id: number;
  team: Team;
  slot: number;
  name: string;
  bot: boolean;
  mode: JetMode;
  pos: Vector3;
  quat: Quaternion;
  vel: Vector3;
  /** Body angular rates: x = pitch up, y = yaw right, z = roll right. */
  rate: Vector3;
  throttle: number;
  abOn: boolean;
  fuel: number;
  hp: number;
  g: number;
  alpha: number;
  stalled: boolean;
  catTime: number;
  airTime: number;
  gunCd: number;
  missileCd: number;
  flareCd: number;
  ammo: number;
  missiles: number;
  flares: number;
  target: number; // jet id or -1
  lock: number; // 0..1
  threat: number; // metres to the nearest missile homing on this jet, or -1
  oob: number; // seconds left to return to the arena, or -1
  stats: Stats;
  /** Smoothed pose used only for drawing. */
  rpos: Vector3;
  rquat: Quaternion;
}

export interface MissileState {
  id: number;
  owner: number;
  target: number;
  pos: Vector3;
  vel: Vector3;
  life: number;
  rpos: Vector3;
}

export interface MatchState {
  phase: Phase;
  round: number; // 1-based
  wins: [number, number];
  phaseTime: number; // seconds since the phase began
  roundTime: number;
  doctrine: [Doctrine, Doctrine];
  lastWinner: -1 | Team;
  matchWinner: -1 | Team;
  endReason: string;
}

export type SimEvent =
  | { t: 'shot'; by: number; p: number[]; v: number[] }
  | { t: 'hit'; id: number; by: number; p: number[]; dmg: number }
  | { t: 'missile'; by: number; at: number; p: number[] }
  | { t: 'flare'; by: number; p: number[]; v: number[] }
  | { t: 'boom'; kind: 'jet' | 'missile' | 'splash' | 'ground'; p: number[]; v: number[] }
  | { t: 'kill'; id: number; by: number; how: 'guns' | 'missile' | 'crash'; assists: number[] }
  | { t: 'cat'; by: number }
  | { t: 'round'; n: number }
  | { t: 'roundEnd'; winner: -1 | Team };

export interface MatchConfig { teamSize: number; difficulty: Difficulty; seed: number }
export interface PilotSlot { controller: string; name: string; team: Team }

/** What rendering, HUD and audio read. Filled by the local world or by the network mirror. */
export interface WorldView {
  jets: JetState[];
  missiles: MissileState[];
  match: MatchState;
}
