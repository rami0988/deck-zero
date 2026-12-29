import { ROUND_END_TIME, TEAM_NAMES, TOTAL_ROUNDS } from '../sim/constants';
import type { Doctrine, JetState, MatchState, Team, WorldView } from '../sim/types';
import { choice, el } from './dom';

export interface BoardActions { again: () => void; lobby: () => void; vote: (d: Doctrine) => void; myVote: () => Doctrine; online: () => boolean }
type Kind = 'none' | 'live' | 'round' | 'match';

const best = (jets: JetState[], t: Team) => jets.filter((j) => j.team === t).sort((a, b) => b.stats.score - a.stats.score || b.stats.kills - a.stats.kills)[0];

/** Hold-to-view scores, the between-rounds board, and the final result with each team's MVP. */
export class Scoreboard {
  readonly root = el('div', { id: 'scores', hidden: true });
  private kind: Kind = 'none';
  private stamp = '';
  constructor(private act: BoardActions) {}

  update(view: WorldView, me: number, held: boolean) {
    const m = view.match, kind: Kind = m.phase === 'matchEnd' ? 'match' : m.phase === 'roundEnd' && m.phaseTime > 2.2 ? 'round' : held ? 'live' : 'none';
    const left = Math.max(0, Math.ceil(ROUND_END_TIME - m.phaseTime));
    const stamp = kind === 'none' ? '' : [kind, m.round, m.wins, kind === 'round' ? left : 0, this.act.myVote(), ...view.jets.map((j) => Math.round(j.stats.score) + j.mode + j.name)].join();
    if (kind === this.kind && stamp === this.stamp) return;
    this.kind = kind; this.stamp = stamp;
    this.root.hidden = kind === 'none';
    if (kind !== 'none') this.root.replaceChildren(this.board(view, m, me, kind, left));
  }
  hide() { this.root.hidden = true; this.kind = 'none'; this.stamp = ''; }

  private board(view: WorldView, m: MatchState, me: number, kind: Kind, left: number) {
    const mine = view.jets[me]?.team;
    const why = m.endReason === 'time limit' ? ' on time' : '';
    const title = kind === 'match' ? (m.matchWinner === -1 ? 'The match is a draw' : `Team ${TEAM_NAMES[m.matchWinner]} wins the match`)
      : kind === 'round' ? (m.lastWinner === -1 ? `Round ${m.round} is a draw` : `Team ${TEAM_NAMES[m.lastWinner]} takes round ${m.round}${why}`) : `Round ${m.round} of ${TOTAL_ROUNDS}`;
    const win = kind === 'match' ? m.matchWinner : kind === 'round' ? m.lastWinner : -1;
    return el('section', { class: `board wide ${win === -1 ? '' : 'w' + win}` },
      el('header', {}, el('h1', {}, title), el('p', { class: 'tally' }, el('b', { class: 't0' }, String(m.wins[0])), ' Blue', el('span', {}, 'to'), el('b', { class: 't1' }, String(m.wins[1])), ' Red')),
      kind === 'match' && el('div', { class: 'two mvps' }, ...([0, 1] as Team[]).map((t) => {
        const j = best(view.jets, t);
        return el('div', { class: `mvp t${t}` }, el('span', { class: 'lab' }, `Team ${TEAM_NAMES[t]} MVP`), el('strong', {}, j.name + (j.id === me ? ' (you)' : '')), el('p', {}, `${Math.round(j.stats.score)} points, ${j.stats.kills} ${j.stats.kills === 1 ? 'kill' : 'kills'}, ${j.stats.assists} ${j.stats.assists === 1 ? 'assist' : 'assists'}`));
      })),
      el('div', { class: 'two' }, ...([0, 1] as Team[]).map((t) => this.table(view.jets, t, me))),
      kind === 'round' && m.round < TOTAL_ROUNDS && mine !== undefined && el('div', { class: 'next' }, choice('Next launch', this.act.myVote(), [['together', 'All together'], ['staggered', 'Staggered']], (d) => this.act.vote(d)), el('p', { class: 'note' }, `Round ${m.round + 1} in ${left}`)),
      kind === 'round' && m.round >= TOTAL_ROUNDS && el('p', { class: 'note' }, `Final result in ${left}`),
      kind === 'match' && el('div', { class: 'two' }, el('button', { type: 'button', class: 'go', onclick: this.act.again }, this.act.online() ? 'Back to room' : 'Fly again'), el('button', { type: 'button', class: 'go plain', onclick: this.act.lobby }, 'Main menu')));
  }
  private table(jets: JetState[], t: Team, me: number) {
    const top = best(jets, t);
    return el('table', { class: `score t${t}` },
      el('thead', {}, el('tr', {}, ...[`Team ${TEAM_NAMES[t]}`, 'K', 'A', 'D', 'Dmg', 'Surv', 'Score'].map((h) => el('th', {}, h)))),
      el('tbody', {}, ...jets.filter((j) => j.team === t).sort((a, b) => b.stats.score - a.stats.score).map((j) => el('tr', { class: `${j.id === me ? 'me' : ''} ${j.mode === 'dead' ? 'down' : ''}` },
        ...[j.name + (j === top && j.stats.score > 0 ? ' ★' : ''), j.stats.kills, j.stats.assists, j.stats.deaths, Math.round(j.stats.damage), j.stats.survived, Math.round(j.stats.score)].map((v) => el('td', {}, String(v)))))));
  }
}
