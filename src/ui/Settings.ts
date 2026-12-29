import type { QualityName } from '../engine/Quality';
import type { Difficulty, Doctrine, Team } from '../sim/types';
import { choice, el } from './dom';

export interface SettingsData {
  name: string; quality: QualityName; volume: number; invertY: boolean; mouse: boolean; fullscreen: boolean;
  team: Team; difficulty: Difficulty; teamSize: number; doctrine: Doctrine;
}
const KEY = 'deck-zero';
const DEFAULTS: SettingsData = { name: 'Maverick 1', quality: 'balanced', volume: 0.7, invertY: false, mouse: true, fullscreen: true, team: 0, difficulty: 'rookie', teamSize: 4, doctrine: 'together' };

export function loadSettings(): SettingsData {
  try { return { ...DEFAULTS, name: 'Pilot', ...(JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<SettingsData>) }; } catch { return { ...DEFAULTS, name: 'Pilot' }; }
}
export function saveSettings(s: SettingsData) { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* storage blocked */ } }

const KEYS: [string, string, string][] = [
  ['Pitch and roll', 'W S A D, arrows or mouse', 'Left stick'],
  ['Rudder', 'Q E', 'LB RB'],
  ['Throttle', 'Shift up, X or Ctrl down', 'Right stick'],
  ['Afterburner', 'Hold Shift at full throttle', 'Hold A'],
  ['Guns, launch', 'Space or left click', 'RT'],
  ['Missile', 'F or right click', 'LT'],
  ['Flares', 'G or middle click', 'B'],
  ['Next target', 'T', 'X'],
  ['Camera, look back', 'V, hold B', 'Y, hold right stick'],
  ['Scores, pause', 'Hold Tab, Esc', 'View, Menu'],
];
export const controlsTable = () => el('table', { class: 'keys' },
  el('thead', {}, el('tr', {}, el('th', {}, 'Action'), el('th', {}, 'Keyboard and mouse'), el('th', {}, 'Controller'))),
  el('tbody', {}, ...KEYS.map(([a, k, p]) => el('tr', {}, el('td', {}, a), el('td', {}, k), el('td', {}, p)))));

/** Graphics, sound and control options. Used in the lobby and in the pause menu. */
export function settingsPanel(s: SettingsData, changed: () => void): HTMLElement {
  const box = el('div', { class: 'settings' });
  const draw = () => {
    const set = <K extends keyof SettingsData>(k: K) => (v: SettingsData[K]) => { s[k] = v; saveSettings(s); changed(); draw(); };
    const onoff = (label: string, k: 'invertY' | 'mouse' | 'fullscreen') => choice(label, s[k] ? 1 : 0, [[1, 'On'], [0, 'Off']], (v) => set(k)(v === 1));
    const vol = el('input', { type: 'range', id: 'volume', min: 0, max: 1, step: 0.05, 'aria-label': 'Volume', value: String(s.volume), oninput: (e: Event) => { s.volume = Number((e.target as HTMLInputElement).value); saveSettings(s); changed(); } });
    box.replaceChildren(
      choice('Graphics', s.quality, [['ultra', 'Ultra'], ['balanced', 'Balanced'], ['performance', 'Performance']], set('quality')),
      el('div', { class: 'field' }, el('label', { class: 'lab', for: 'volume' }, 'Volume'), vol),
      onoff('Mouse steers', 'mouse'), onoff('Invert pitch', 'invertY'), onoff('Full screen in flight', 'fullscreen'),
    );
  };
  draw();
  return box;
}
