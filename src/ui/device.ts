/** What kind of device this is, and the browser features that differ between phones and desktops. */
export type TouchPref = 'auto' | 'on' | 'off';

const mq = (q: string) => typeof matchMedia === 'function' && matchMedia(q).matches;

/**
 * True for phones and tablets. A laptop with a touch screen also reports touch events, so touch
 * alone is not enough: the main pointer must be a finger, or there must be no mouse, or the
 * screen must be phone-sized.
 */
export function isTouchDevice(): boolean {
  if (mq('(pointer: coarse)')) return true;
  if (!('ontouchstart' in window) && !(navigator.maxTouchPoints > 0)) return false;
  return !mq('(any-pointer: fine)') || Math.min(screen.width, screen.height) <= 500;
}
export const touchWanted = (pref: TouchPref) => pref === 'on' || (pref === 'auto' && isTouchDevice());

/** Calls back when the answer to isTouchDevice() may have changed, e.g. a mouse was plugged in. */
export function onDeviceChange(f: () => void) {
  for (const q of ['(pointer: coarse)', '(any-pointer: fine)']) matchMedia(q).addEventListener?.('change', f);
}

/** First-run graphics preset for a phone: only clearly strong hardware starts above Low. */
export function mobilePreset(): 'balanced' | 'low' {
  const cores = navigator.hardwareConcurrency || 2, mem = (navigator as { deviceMemory?: number }).deviceMemory;
  // Safari reports no memory size; six cores there means a recent iPhone or iPad.
  return (mem === undefined ? cores >= 6 : mem >= 8 && cores >= 8) ? 'balanced' : 'low';
}

let haptics = true;
export function setHaptics(on: boolean) { haptics = on; if (!on) buzzStop(); }
/** Vibrates where the browser can (Android). Safari has no vibration, so this does nothing there. */
export function buzz(pattern: number | number[]) {
  if (!haptics) return;
  try { navigator.vibrate?.(pattern); } catch { /* not allowed in this frame */ }
}
function buzzStop() { try { navigator.vibrate?.(0); } catch { /* same */ } }

/** Notch and home-bar insets in CSS pixels, for things drawn on a canvas. */
let probe: HTMLElement | null = null;
export function safeInsets(): { t: number; r: number; b: number; l: number } {
  if (!probe) { probe = document.createElement('div'); probe.className = 'safe-probe'; document.body.append(probe); }
  const s = getComputedStyle(probe), n = (v: string) => parseFloat(v) || 0;
  return { t: n(s.paddingTop), r: n(s.paddingRight), b: n(s.paddingBottom), l: n(s.paddingLeft) };
}

const VIEWPORT = 'width=device-width, initial-scale=1, viewport-fit=cover';
/**
 * Turns browser gestures off for the length of a match: scrolling, pull-to-refresh, pinch and
 * double-tap zoom. Menus keep them, so the page can still be zoomed for reading.
 */
export function lockGestures(on: boolean) {
  document.body.classList.toggle('playing', on);
  // Limiting the scale also undoes a zoom that was left over from the menu.
  document.querySelector('meta[name=viewport]')?.setAttribute('content', on ? `${VIEWPORT}, maximum-scale=1, user-scalable=no` : VIEWPORT);
}
const playing = () => document.body.classList.contains('playing');
// Safari ignores parts of touch-action, so the same gestures are also cancelled here.
document.addEventListener('touchmove', (e) => {
  if (playing() && e.cancelable && !(e.touches.length === 1 && (e.target as Element).closest?.('#pause, #scores'))) e.preventDefault();
}, { passive: false });
for (const g of ['gesturestart', 'gesturechange', 'dblclick']) document.addEventListener(g, (e) => { if (playing()) e.preventDefault(); }, { passive: false });
