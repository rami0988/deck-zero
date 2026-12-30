import type { LobbyState } from '../net/protocol';
import { CALLSIGNS, STAGGER_DELAY, TEAM_NAMES } from '../sim/constants';
import type { Difficulty, Doctrine, Team } from '../sim/types';
import { DECK_OUTLINE, LANES } from '../sim/worldgen';
import { touchWanted } from './device';
import { choice, el } from './dom';
import { fullscreenButton } from './fullscreen';
import { controlsTable, saveSettings, settingsPanel, type SettingsData } from './Settings';

export interface LobbyActions {
  solo: () => void;
  create: () => Promise<void>;
  join: (code: string) => Promise<void>;
  leave: () => void;
  set: (m: { name?: string; team?: Team; ready?: boolean; vote?: Doctrine }) => void;
  rules: (m: { teamSize?: number; difficulty?: Difficulty }) => void;
  settingsChanged: () => void;
  click: () => void;
}
const NS = 'http://www.w3.org/2000/svg';
const svg = (tag: string, at: Record<string, string | number>, text?: string) => {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(at)) e.setAttribute(k, String(v));
  if (text) e.textContent = text;
  return e;
};

/** Plan view of the flight deck with every pilot on their catapult: who goes, and in which wave. */
function deckPlan(team: Team, names: string[], me: number, d: Doctrine): SVGElement {
  const s = svg('svg', { viewBox: '-176 -58 352 112', class: 'plan', role: 'img', 'aria-label': `Launch plan for Team ${TEAM_NAMES[team]}` });
  // Bow to the right: ship -Z becomes +x on the page, ship +X (starboard) becomes +y.
  s.append(svg('path', { d: 'M' + DECK_OUTLINE.map(([x, z]) => `${-z} ${x}`).join('L') + 'Z', class: 'deck' }));
  s.append(svg('line', { x1: -160, y1: -15, x2: 74, y2: -51, class: 'centre' }), svg('rect', { x: -74, y: 25, width: 52, height: 12, class: 'tower' }));
  LANES.forEach((l, k) => {
    const wave2 = d === 'staggered' && k % 2 === 1, x = -l.z, y = l.x, ang = (-l.yaw * 180) / Math.PI;
    const used = k < names.length;
    const g = svg('g', { transform: `translate(${x} ${y}) rotate(${ang})`, class: `lane t${team}${wave2 ? ' late' : ''}${used ? '' : ' off'}` });
    g.append(svg('line', { x1: 10, y1: 0, x2: l.len - 4, y2: 0, class: 'track' }), svg('path', { d: `M${l.len - 9} -3.5L${l.len - 3} 0L${l.len - 9} 3.5`, class: 'track' }));
    if (used) {
      g.append(svg('path', { d: 'M9 0L2 -1.6L-2.5 -7L-5 -7L-3.6 -1.6L-7 -3.6L-8.6 -3.6L-7.6 0L-8.6 3.6L-7 3.6L-3.6 1.6L-5 7L-2.5 7L2 1.6Z', class: 'jet' }));
      g.append(svg('text', { x: 16, y: -3, class: k === me ? 'you' : '' }, names[k] + (wave2 ? `  +${STAGGER_DELAY} s` : '')));
    }
    s.append(g);
  });
  return s;
}

/** Pre-match tactical board. */
export class Lobby {
  readonly root = el('div', { id: 'lobby' });
  private tab: 'solo' | 'online' | 'controls' | 'settings' = 'solo';
  private state: LobbyState | null = null;
  private myId = '';
  private error = '';
  private busy = false;
  private code = '';
  private copied = false;

  constructor(private s: SettingsData, private act: LobbyActions, private offlineOnly: boolean) {
    this.code = new URLSearchParams(location.search).get('room')?.slice(0, 4).toUpperCase() ?? '';
    if (this.code && !offlineOnly) this.tab = 'online';
    this.draw();
  }
  show(v: boolean) { this.root.hidden = !v; if (v) this.draw(); }
  setOnline(l: LobbyState | null, id: string) { this.state = l; this.myId = id; if (l) this.tab = 'online'; this.draw(); }
  fail(msg: string) { this.error = msg; this.busy = false; this.draw(); }

  private go(tab: typeof this.tab) { this.act.click(); this.tab = tab; this.error = ''; this.draw(); }
  private save() { saveSettings(this.s); this.draw(); }

  private draw() {
    const focus = document.activeElement?.id;
    const tabs: [typeof this.tab, string][] = [['solo', 'Solo'], ['online', 'Online'], ['controls', 'Controls'], ['settings', 'Settings']];
    const touch = touchWanted(this.s.touch);
    const body = this.tab === 'solo' ? this.solo() : this.tab === 'online' ? this.online() : this.tab === 'controls' ? [controlsTable(touch)] : [settingsPanel(this.s, this.act.settingsChanged)];
    this.root.replaceChildren(el('section', { class: 'board' },
      el('header', {}, el('h1', {}, 'Deck Zero'), el('p', {}, 'Two carriers, five rounds. Last squad flying takes each one.')),
      el('nav', {}, ...tabs.map(([k, t]) => el('button', { type: 'button', 'aria-current': this.tab === k ? 'page' : undefined, onclick: () => this.go(k) }, t))),
      touch && fullscreenButton(),
      el('div', { class: `body tab-${this.tab}` }, ...body)));
    if (focus) document.getElementById(focus)?.focus();
  }

  private nameField(commit: (n: string) => void) {
    const inp = el('input', { type: 'text', id: 'callsign', maxlength: 14, autocomplete: 'off', spellcheck: 'false', value: this.s.name, onchange: () => { this.s.name = inp.value.trim() || 'Pilot'; saveSettings(this.s); commit(this.s.name); } });
    return el('div', { class: 'field' }, el('label', { class: 'lab', for: 'callsign' }, 'Callsign'), inp);
  }
  private teamPick(team: Team, pick: (t: Team) => void) {
    return el('div', { class: 'teams', role: 'group', 'aria-label': 'Team' }, ...([0, 1] as Team[]).map((t) => el('button', { type: 'button', class: `team t${t}`, 'aria-pressed': String(team === t), onclick: () => { this.act.click(); pick(t); } }, `Team ${TEAM_NAMES[t]}`)));
  }
  private skill = (v: Difficulty, pick: (d: Difficulty) => void, dis = false) => choice('AI pilots', v, [['rookie', 'Rookie'], ['veteran', 'Veteran'], ['ace', 'Ace']], pick, dis);
  private size = (v: number, pick: (n: number) => void, dis = false) => choice('Squad size', v, [[1, '1v1'], [2, '2v2'], [3, '3v3'], [4, '4v4']], pick, dis);
  private launch = (v: Doctrine, pick: (d: Doctrine) => void, label = 'Launch') => choice(label, v, [['together', 'All together'], ['staggered', 'Staggered']], (d) => { this.act.click(); pick(d); });

  private solo() {
    const s = this.s, names = [s.name, ...CALLSIGNS[s.team].slice(1, s.teamSize)];
    return [
      this.nameField(() => this.draw()),
      this.teamPick(s.team, (t) => { s.team = t; this.save(); }),
      deckPlan(s.team, names, 0, s.doctrine),
      this.launch(s.doctrine, (d) => { s.doctrine = d; this.save(); }),
      this.size(s.teamSize, (n) => { s.teamSize = n; this.save(); }),
      this.skill(s.difficulty, (d) => { s.difficulty = d; this.save(); }),
      el('button', { type: 'button', class: 'go', id: 'go', onclick: () => this.act.solo() }, 'Launch'),
    ];
  }

  private online() {
    const err = this.error && el('p', { class: 'err', role: 'alert' }, this.error);
    if (this.offlineOnly) return [el('p', { class: 'note' }, 'This page is the solo version. To fly with friends, run the project with "npm run dev" and share the room code.')];
    const l = this.state;
    if (!l) {
      const run = (f: () => Promise<void>) => async () => { if (this.busy) return; this.act.click(); this.busy = true; this.error = ''; this.draw(); try { await f(); this.busy = false; } catch (e) { this.fail((e as Error).message); } };
      const code = el('input', { type: 'text', id: 'code', maxlength: 4, placeholder: 'ABCD', autocomplete: 'off', class: 'code', value: this.code, oninput: () => { this.code = code.value.toUpperCase(); } });
      return [this.nameField(() => {}), el('div', { class: 'two' },
        el('div', {}, el('h2', {}, 'Host'), el('p', { class: 'note' }, 'Open a room and share its code. Empty seats fly with AI.'), el('button', { type: 'button', class: 'go', disabled: this.busy, onclick: run(this.act.create) }, 'Create room')),
        el('div', {}, el('h2', {}, 'Join'), el('label', { class: 'lab', for: 'code' }, 'Room code'), code, el('button', { type: 'button', class: 'go', disabled: this.busy, onclick: run(() => this.act.join(this.code)) }, 'Join room'))), err];
    }
    const me = l.players.find((p) => p.id === this.myId);
    if (!me) return [err];
    const host = l.host === this.myId, squad = l.players.filter((p) => p.team === me.team), waiting = l.players.filter((p) => !p.ready).length;
    const votes = squad.filter((p) => p.vote === 'staggered').length, agreed: Doctrine = votes > squad.length / 2 ? 'staggered' : 'together';
    const names = Array.from({ length: l.teamSize }, (_, k) => squad[k]?.name ?? CALLSIGNS[me.team][k]);
    const link = () => { const u = new URL(location.href); u.searchParams.set('room', l.code); return u.href; };
    return [
      el('div', { class: 'room' }, el('span', { class: 'lab' }, 'Room'), el('strong', {}, l.code), el('button', { type: 'button', onclick: () => { navigator.clipboard?.writeText(link()).then(() => { this.copied = true; this.draw(); setTimeout(() => { this.copied = false; this.draw(); }, 1500); }, () => {}); } }, this.copied ? 'Copied' : 'Copy link'), el('button', { type: 'button', onclick: this.act.leave }, 'Leave')),
      this.teamPick(me.team, (t) => this.act.set({ team: t })),
      el('div', { class: 'two rosters' }, ...([0, 1] as Team[]).map((t) => el('ul', { class: `roster t${t}` }, ...Array.from({ length: l.teamSize }, (_, k) => l.players.filter((p) => p.team === t)[k]).map((p, k) =>
        p ? el('li', {}, el('span', {}, p.name + (p.id === l.host ? ' (host)' : '')), el('span', { class: p.ready ? 'ok' : 'wait' }, p.ready ? 'Ready' : 'Not ready')) : el('li', { class: 'ai' }, el('span', {}, CALLSIGNS[t][k]), el('span', {}, 'AI')))))),
      deckPlan(me.team, names, squad.indexOf(me), agreed),
      this.launch(me.vote, (d) => this.act.set({ vote: d }), 'Your vote'),
      el('p', { class: 'note' }, squad.length < 2 ? 'Your vote sets the launch plan.' : squad.every((p) => p.vote === me.vote) ? 'The squad agrees on the launch plan.' : `Split vote. As it stands: ${agreed === 'together' ? 'all together' : 'staggered'}.`),
      this.size(l.teamSize, (n) => this.act.rules({ teamSize: n }), !host), this.skill(l.difficulty, (d) => this.act.rules({ difficulty: d }), !host),
      l.inMatch ? el('p', { class: 'note' }, 'Match in progress.') : el('button', { type: 'button', class: `go${me.ready ? ' held' : ''}`, onclick: () => { this.act.click(); this.act.set({ ready: !me.ready }); } }, me.ready ? (waiting ? `Waiting for ${waiting}. Not ready?` : 'Launching') : 'Ready'),
      err,
    ];
  }
}
