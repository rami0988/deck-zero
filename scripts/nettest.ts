/**
 * Two real clients fly one online round through artificial latency, then we check that
 * prediction stays glued to the server. Needs the server running (npm run dev or npm start).
 */
import { BotController } from '../src/ai/BotController';
import { MultiplayerManager, type RemoteSession } from '../src/net/MultiplayerManager';
import { makeRng } from '../src/sim/math';

const URL = process.env.URL ?? 'http://localhost:3001';
const LAG = Number(process.env.LAG ?? 60); // one-way milliseconds
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function client(name: string, code: string, create: boolean) {
  const mp = new MultiplayerManager(URL);
  const started = new Promise<RemoteSession>((ok) => { mp.onStart = (s) => ok(s as RemoteSession); });
  await mp.join(name, code, create);
  const send = mp.sendInput.bind(mp);
  mp.sendInput = (f) => { setTimeout(() => send(f), LAG); };
  return { mp, started };
}

const a = await client('Alpha', '', true);
const code = a.mp.lobby!.code;
const b = await client('Bravo', code, false);
a.mp.rules({ teamSize: 2, difficulty: 'ace' });
a.mp.set({ vote: 'staggered' });
await wait(100);
a.mp.set({ ready: true });
b.mp.set({ ready: true });
const sessions = await Promise.all([a.started, b.started]);
for (const s of sessions) {
  const orig = s.sync.receive.bind(s.sync);
  s.sync.receive = (snap, ping) => { setTimeout(() => orig(snap, ping), LAG); };
}
console.log('room', code, 'jets', sessions.map((s) => s.me), 'doctrine votes', a.mp.lobby!.players.map((p) => p.vote));

const errs: number[] = [];
const seen: Record<string, number> = {};
const pilots = sessions.map((s, n) => new BotController(s.me, 'ace', makeRng(n + 5)));
let last = performance.now();
const end = Date.now() + Number(process.env.SECONDS ?? 45) * 1000;
let maxSpeed = 0;
while (Date.now() < end) {
  await wait(8);
  const now = performance.now(), dt = (now - last) / 1000;
  last = now;
  sessions.forEach((s, n) => {
    const me = s.view.jets[s.me];
    for (const e of s.update(dt, () => pilots[n].think(me, s.view, 1 / 60))) if (n === 0) seen[e.t] = (seen[e.t] ?? 0) + 1;
    if (me.mode === 'air') { errs.push(s.sync.correction); maxSpeed = Math.max(maxSpeed, me.vel.length()); }
  });
}
errs.sort((x, y) => x - y);
const at = (p: number) => errs[Math.floor(errs.length * p)]?.toFixed(3);
console.log({ roundTripMs: LAG * 2, samples: errs.length, medianErrorM: at(0.5), p95ErrorM: at(0.95), p99ErrorM: at(0.99), maxSpeed: maxSpeed.toFixed(0) });
console.log('events seen by Alpha', seen, 'round', sessions[0].view.match.round, 'wins', sessions[0].view.match.wins);
console.log('jet states', sessions[0].view.jets.map((j) => `${j.name}:${j.mode}`).join(' '));
process.exit(errs.length > 100 && Number(at(0.5)) < 1 ? 0 : 1);
