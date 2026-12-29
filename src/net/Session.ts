import type { InputFrame, SimEvent, WorldView } from '../sim/types';

/**
 * What the game loop talks to. Solo play (LocalSession) and online play (RemoteSession)
 * look identical from the outside, so rendering, HUD and audio never know which is running.
 */
export interface Session {
  readonly view: WorldView;
  readonly me: number; // your jet id, or -1
  readonly ping: number;
  readonly online: boolean;
  /** Advance by real time. `read` is called once per 60 Hz tick to sample the controls. */
  update(dt: number, read: () => InputFrame): SimEvent[];
  setPaused(p: boolean): void;
  fastForward: boolean;
  dispose(): void;
}
