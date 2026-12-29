/** Plays whole bot-vs-bot matches without graphics, to check rules and balance. */
import { World } from '../src/sim/World';
import type { Difficulty } from '../src/sim/types';

for (const difficulty of ['rookie', 'veteran', 'ace'] as Difficulty[]) {
  const how: Record<string, number> = { guns: 0, missile: 0, crash: 0 };
  const wins = [0, 0, 0], times: number[] = [], reasons: Record<string, number> = {};
  let selfCrash = 0, nan = 0, shots = 0, hits = 0, launchedLow = 0;
  const t0 = performance.now();
  let ticks = 0;
  for (let m = 0; m < 4; m++) {
    const w = new World([], { teamSize: 4, difficulty, seed: 100 + m }, ['together', m % 2 ? 'staggered' : 'together']);
    while (w.match.phase !== 'matchEnd' && ticks < 5e6) {
      w.step();
      ticks++;
      for (const e of w.drainEvents()) {
        if (e.t === 'kill') {
          how[e.how]++;
          if (e.by < 0) { selfCrash++; if (w.jets[e.id].airTime < 8) launchedLow++; }
        }
        if (e.t === 'shot') shots++;
        if (e.t === 'hit' && e.dmg < 10) hits++;
        if (e.t === 'roundEnd') { times.push(w.match.roundTime); reasons[w.match.endReason] = (reasons[w.match.endReason] ?? 0) + 1; }
      }
      if (w.jets.some((j) => !Number.isFinite(j.pos.x + j.quat.x))) nan++;
    }
    wins[w.match.matchWinner === -1 ? 2 : w.match.matchWinner]++;
  }
  times.sort((a, b) => a - b);
  console.log(difficulty, {
    wins, how, selfCrash, launchedLow, nan, reasons,
    gunAccuracy: ((100 * hits) / shots).toFixed(1) + '%',
    roundSeconds: `${times[0].toFixed(0)} / ${times[times.length >> 1].toFixed(0)} / ${times[times.length - 1].toFixed(0)}`,
    msPerTick: ((performance.now() - t0) / ticks).toFixed(3),
  });
}
