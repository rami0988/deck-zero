/** Shared by the browser and the Node server: change a number here and both agree. */
export const TICK_RATE = 60;
export const DT = 1 / TICK_RATE;
export const SNAPSHOT_EVERY = 3; // ticks -> 20 snapshots per second
export const INTERP_DELAY = 0.1; // seconds remote aircraft are shown in the past
export const MAX_REWIND_TICKS = 18; // 300 ms of lag compensation

export const TOTAL_ROUNDS = 5;
export const MAX_TEAM = 4;
export const ROUND_TIME_LIMIT = 300;
export const LAUNCH_COUNTDOWN = 5;
export const STAGGER_DELAY = 7;
export const LAUNCH_WINDOW = 14; // after this the deck crew fires the catapult for you
export const ROUND_END_TIME = 9;

export const ARENA_RADIUS = 8000;
export const OUT_OF_BOUNDS_TIME = 12;
export const CEILING = 5000;

export const DECK_Y = 19;
export const GEAR_H = 2.3;
export const CARRIER_SPEED = 9;

export const THROTTLE_RATE = 0.75; // full travel per second at full input
export const FLIGHT = {
  g: 9.81,
  thrustDry: 23,
  thrustAB: 40,
  dragParasitic: 3.4e-4,
  dragInduced: 0.0105,
  liftSlope: 0.012,
  alphaStall: 0.3,
  alphaMax: 0.36,
  maxG: 10.5,
  sideForce: 0.006,
  pitchRate: 1.25,
  rollRate: 3.3,
  yawRate: 0.42,
  fuelBurn: 9,
  fuelRegen: 3.2,
} as const;

export const GUN = { speed: 950, rate: 18, life: 1.5, damage: 4.8, ammo: 540, hitRadius: 6.5, spread: 0.0022 } as const;
export const MISSILE = {
  count: 6, speed: 540, accel: 260, turn: 1.0, life: 8.5, fuse: 11, damage: 72,
  range: 2600, cone: 0.26, lockTime: 1.25, cooldown: 1.1, arm: 0.35,
} as const;
export const FLARE = { count: 8, life: 3.4, cooldown: 0.45, seduce: 0.55 } as const;

export const SCORE = { kill: 100, assist: 50, survive: 75, damage: 1 } as const;
export const CALLSIGNS = [
  ['Viper', 'Halo', 'Mistral', 'Kestrel'],
  ['Cobra', 'Ember', 'Raptor', 'Jackal'],
] as const;
export const TEAM_NAMES = ['Blue', 'Red'] as const;
