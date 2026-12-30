import { el } from './dom';

/* Older Safari only has the prefixed names, and Safari on iPhone may have none at all. */
type FsDoc = Document & { webkitFullscreenElement?: Element | null; webkitExitFullscreen?: () => void };
type FsEl = HTMLElement & { webkitRequestFullscreen?: () => void };
type Lockable = { lock?: (o: string) => Promise<void> };
const doc = document as FsDoc, root = document.documentElement as FsEl;

export const canFullscreen = () => !!(root.requestFullscreen || root.webkitRequestFullscreen);
export const isFullscreen = () => !!(document.fullscreenElement || doc.webkitFullscreenElement);
/** Opened from the home screen: there is no browser bar left to hide. */
export const isInstalled = () => matchMedia('(display-mode: standalone), (display-mode: fullscreen)').matches || !!(navigator as { standalone?: boolean }).standalone;
export const canLockLandscape = () => canFullscreen() && typeof (screen.orientation as unknown as Lockable | undefined)?.lock === 'function';

/** Must be called from a tap or key press. Resolves to false when the browser refuses. */
export async function enterFullscreen(landscape = false): Promise<boolean> {
  try {
    if (!isFullscreen()) {
      if (root.requestFullscreen) await root.requestFullscreen({ navigationUI: 'hide' });
      else if (root.webkitRequestFullscreen) root.webkitRequestFullscreen();
      else return false;
    }
  } catch { return false; }
  // Android turns the screen for us. Elsewhere the "rotate" screen asks the player to.
  if (landscape) try { await (screen.orientation as unknown as Lockable).lock?.('landscape'); } catch { /* not supported */ }
  return true;
}
export function exitFullscreen() {
  if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
  else if (doc.webkitFullscreenElement) doc.webkitExitFullscreen?.();
}

const label = () => (isFullscreen() ? 'Exit full screen' : 'Full screen');
for (const e of ['fullscreenchange', 'webkitfullscreenchange']) document.addEventListener(e, () => document.querySelectorAll('.fs button').forEach((b) => { b.textContent = label(); }));

/** Full-screen toggle. Where pages may not go full screen, it explains the home-screen route instead. */
export function fullscreenButton(): HTMLElement | null {
  if (isInstalled() && !isFullscreen()) return null;
  const tip = el('p', { class: 'tip', role: 'status', hidden: true }, 'This browser cannot hide its bars. For full screen, open the Share menu, choose Add to Home Screen, and start the game from there.');
  return el('div', { class: 'fs' }, el('button', {
    type: 'button', onclick: async () => {
      if (isFullscreen()) exitFullscreen();
      else if (!(await enterFullscreen(true))) tip.hidden = !tip.hidden;
    },
  }, label()), tip);
}
