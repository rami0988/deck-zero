import { io, type Socket } from 'socket.io-client';
import { DT } from '../sim/constants';
import type { InputFrame, SimEvent } from '../sim/types';
import { packInput, quantizeInput, type ClientToServer, type LobbyPlayer, type LobbyState, type PackedInput, type ServerToClient } from './protocol';
import type { Session } from './Session';
import { StateSync } from './StateSync';

type Sock = Socket<ServerToClient, ClientToServer>;

/** Connection, room membership and hand-off into a RemoteSession when the match starts. */
export class MultiplayerManager {
  lobby: LobbyState | null = null;
  onLobby: (l: LobbyState) => void = () => {};
  onStart: (s: Session) => void = () => {};
  onLost: (reason: string) => void = () => {};
  ping = 0;
  private socket: Sock | null = null;
  private session: RemoteSession | null = null;
  private pingTimer = 0;

  constructor(private url?: string) {}
  get id() { return this.socket?.id ?? ''; }

  async join(name: string, code: string, create: boolean): Promise<void> {
    this.leave();
    const s: Sock = this.url ? io(this.url, { transports: ['websocket'] }) : io({ transports: ['websocket'] });
    this.socket = s;
    await new Promise<void>((ok, fail) => {
      const timer = setTimeout(() => fail(new Error(this.url ? 'The game server did not answer. It may be waking up: try again in a minute.' : 'No game server answered. Start it with "npm run dev".')), this.url ? 70000 : 5000);
      s.once('connect', () => { clearTimeout(timer); ok(); });
    }).catch((e) => { this.leave(); throw e; });
    const r = await new Promise<{ ok: boolean; error?: string; lobby?: LobbyState }>((ok) => s.emit('join', { name, code, create }, ok));
    if (!r.ok) { this.leave(); throw new Error(r.error ?? 'Could not join that room.'); }
    this.lobby = r.lobby!;
    s.on('lobby', (l) => { this.lobby = l; this.onLobby(l); });
    s.on('start', (m) => {
      this.session = new RemoteSession(this, new StateSync(m.roster, m.you));
      this.onStart(this.session);
    });
    s.on('snap', (snap) => this.session?.sync.receive(snap, this.ping));
    s.on('disconnect', () => { if (this.socket === s) { this.leave(); this.onLost('The connection to the server dropped.'); } });
    this.pingTimer = window_setInterval(() => {
      const t = performance.now();
      s.emit('clock', t, () => { this.ping = this.ping ? this.ping * 0.7 + (performance.now() - t) * 0.3 : performance.now() - t; });
    }, 1000);
    this.onLobby(this.lobby);
  }

  set(m: Partial<Pick<LobbyPlayer, 'name' | 'team' | 'ready' | 'vote'>>) { this.socket?.emit('lobby', m); }
  rules(m: Parameters<ClientToServer['rules']>[0]) { this.socket?.emit('rules', m); }
  sendInput(f: PackedInput[]) { this.socket?.emit('input', f); }

  leave() {
    clearInterval(this.pingTimer);
    const s = this.socket;
    this.socket = null;
    this.session = null;
    this.lobby = null;
    s?.removeAllListeners();
    s?.disconnect();
  }
}
const window_setInterval = (f: () => void, ms: number) => setInterval(f, ms) as unknown as number;

/** Online play: predicts locally, sends input at 30 packets/s, mirrors the server's world. */
export class RemoteSession implements Session {
  readonly online = true;
  readonly me: number;
  readonly view: StateSync;
  fastForward = false;
  private acc = 0;
  private seq = 0;
  private outbox: PackedInput[] = [];

  constructor(private mp: MultiplayerManager, readonly sync: StateSync) {
    this.view = sync;
    this.me = sync.me;
  }
  get ping() { return this.mp.ping; }
  setPaused() {} // an online match never pauses

  update(dt: number, read: () => InputFrame): SimEvent[] {
    this.acc += Math.min(dt, 0.25);
    while (this.acc >= DT) {
      this.acc -= DT;
      const f = quantizeInput(read());
      f.seq = ++this.seq;
      f.viewTick = this.sync.viewTick;
      this.sync.predict(f);
      this.outbox.push(packInput(f));
      if (this.outbox.length >= 2) { this.mp.sendInput(this.outbox); this.outbox = []; }
    }
    return this.sync.sample(dt, this.acc / DT);
  }
  dispose() { this.mp.leave(); }
}
