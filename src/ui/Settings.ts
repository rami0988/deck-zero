import type { QualityName } from '../engine/Quality';
import type { Difficulty, Doctrine, Team } from '../sim/types';
import { isTouchDevice, mobilePreset, touchWanted, type TouchPref } from './device';
import { choice, el } from './dom';

export interface SettingsData {
  name: string; quality: QualityName; volume: number; invertY: boolean; mouse: boolean; fullscreen: boolean;
  touch: TouchPref; stick: 'floating' | 'fixed'; haptics: boolean; showFps: boolean;
  team: Team; difficulty: Difficulty; teamSize: number; doctrine: Doctrine;
}
const KEY = 'deck-zero';
const defaults = (): SettingsData => ({ name: 'Maverick 1', quality: isTouchDevice() ? mobilePreset() : 'balanced', volume: 0.7, invertY: false, mouse: true, fullscreen: true, touch: 'auto', stick: 'floating', haptics: true, showFps: false, team: 0, difficulty: 'rookie', teamSize: 4, doctrine: 'together' });

export function loadSettings(): SettingsData {
  const base = { ...defaults(), name: 'Pilot' };
  try {
    const s = { ...base, ...(JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<SettingsData>) };
    if (!['ultra', 'balanced', 'low'].includes(s.quality)) s.quality = 'low'; // saved when Low was called "performance"
    return s;
  } catch { return base; }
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
const TOUCH: [string, string][] = [
  ['Pitch and roll', 'Left thumb, anywhere in the lower left. Pull down to climb'],
  ['Throttle', 'Slider at the left edge'],
  ['Afterburner', 'Slider in the yellow zone at the top'],
  ['Guns, launch', 'Hold Guns'],
  ['Missile', 'Tap when the button turns red'],
  ['Flares', 'Tap when it flashes'],
  ['Target', 'Picks the nearest enemy ahead. The camera and nose lean towards it'],
  ['Camera, look back', 'Tap View, hold View'],
];
export const controlsTable = (touch = false) => touch ? el('table', { class: 'keys' },
  el('thead', {}, el('tr', {}, el('th', {}, 'Action'), el('th', {}, 'Touch'))),
  el('tbody', {}, ...TOUCH.map(([a, t]) => el('tr', {}, el('td', {}, a), el('td', {}, t))))) : el('table', { class: 'keys' },
  el('thead', {}, el('tr', {}, el('th', {}, 'Action'), el('th', {}, 'Keyboard and mouse'), el('th', {}, 'Controller'))),
  el('tbody', {}, ...KEYS.map(([a, k, p]) => el('tr', {}, el('td', {}, a), el('td', {}, k), el('td', {}, p)))));

/** Graphics, sound and control options. Used in the lobby and in the pause menu. */
export function settingsPanel(s: SettingsData, changed: () => void): HTMLElement {
  const box = el('div', { class: 'settings' });
  const draw = () => {
    const set = <K extends keyof SettingsData>(k: K) => (v: SettingsData[K]) => { s[k] = v; saveSettings(s); changed(); draw(); };
    const onoff = (label: string, k: 'invertY' | 'mouse' | 'fullscreen' | 'haptics' | 'showFps') => choice(label, s[k] ? 1 : 0, [[1, 'On'], [0, 'Off']], (v) => set(k)(v === 1));
    const touch = touchWanted(s.touch);
    const vol = el('input', { type: 'range', id: 'volume', min: 0, max: 1, step: 0.05, 'aria-label': 'Volume', value: String(s.volume), oninput: (e: Event) => { s.volume = Number((e.target as HTMLInputElement).value); saveSettings(s); changed(); } });
    const rows: (Node | false)[] = [
      choice('Graphics', s.quality, [['ultra', 'Ultra'], ['balanced', 'Balanced'], ['low', 'Low']], set('quality')),
      el('div', { class: 'field' }, el('label', { class: 'lab', for: 'volume' }, 'Volume'), vol),
      choice('Touch controls', s.touch, [['auto', 'Auto'], ['on', 'On'], ['off', 'Off']], set('touch')),
      touch && choice('Touch stick', s.stick, [['floating', 'Floating'], ['fixed', 'Fixed']], set('stick')),
      touch && 'vibrate' in navigator && onoff('Vibration', 'haptics'),
      !touch && onoff('Mouse steers', 'mouse'), onoff('Invert pitch', 'invertY'), onoff('Full screen in flight', 'fullscreen'), onoff('FPS counter', 'showFps'),
    ];
    box.replaceChildren(...rows.filter((r) => r !== false));
  };
  draw();
  return box;
}
