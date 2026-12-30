import { type InputManager, shapeStick, type TouchButton } from '../input/InputManager';
import { FLARE, MISSILE } from '../sim/constants';
import { clamp } from '../sim/math';
import type { JetState } from '../sim/types';
import { buzz } from './device';
import { el } from './dom';

export interface TouchActions { pause: () => void; camera: () => void; lock: (on: boolean) => void }
export interface TouchFrame { visible: boolean; jet: JetState | undefined; canSkip: boolean }

/** The top of the slider is the afterburner zone. Below it, travel maps to 0..100 % dry thrust. */
const BURN = 0.84, DRY = 0.78;
const HOLD_MS = 260;

/**
 * On-screen flight stick, throttle and weapon buttons. Every control follows its own finger, so
 * steering, throttle and firing all work at once. It only reports intent to InputManager.touch.
 */
export class TouchControls {
  readonly root: HTMLElement;
  /** True: the stick appears under the thumb. False: it stays in its corner. */
  floating = true;
  private t: InputManager['touch'];
  private knob = el('i', { class: 'knob' });
  private base = el('div', { class: 'stick' }, this.knob);
  private zone = el('div', { class: 'zone', 'aria-label': 'Flight stick' }, this.base);
  private lever = el('i', { class: 'lever' });
  private slider = el('div', { class: 'throttle', 'aria-label': 'Throttle' }, el('i', { class: 'burn' }), el('i', { class: 'fill' }), el('i', { class: 'fuel' }), this.lever, el('span', {}, ''));
  private guns = this.button('guns', 'GUNS');
  private missile = this.button('missile', 'MISSILE');
  private flare = this.button('flare', 'FLARES');
  private lock = this.button('lock', 'TARGET');
  private skip = this.button('skip', 'SKIP AHEAD');
  private shown = false;
  private ready = false;
  private live = new Set<() => void>();
  private last = new Map<string, string>();

  constructor(private input: InputManager, private act: TouchActions) {
    this.t = input.touch;
    const view = this.button('small', 'VIEW'), scores = this.button('small', 'SCORES'), pause = this.button('small', 'MENU');
    this.root = el('div', { id: 'touch', hidden: true },
      this.zone, this.slider,
      el('div', { class: 'combat' }, this.guns, this.missile, this.flare, this.lock),
      el('div', { class: 'top' }, view, scores, pause), this.skip);

    this.track(this.zone, { down: (e) => this.stickDown(e), move: (e) => this.stickMove(e), up: () => this.stickUp() });
    this.track(this.slider, { down: (e) => this.throttle(e), move: (e) => this.throttle(e) });
    for (const [b, k] of [[this.guns, 'guns'], [this.missile, 'missile'], [this.flare, 'flare']] as [HTMLElement, TouchButton][]) {
      this.track(b, { down: () => { this.t.press(k); buzz(k === 'guns' ? 10 : 18); }, up: () => this.t.lift(k) });
    }
    this.track(this.lock, { down: () => { this.t.padlock = !this.t.padlock; buzz(18); this.act.lock(this.t.padlock); } });
    this.track(this.skip, { down: () => { this.t.skip = true; buzz(10); }, up: () => { this.t.skip = false; } });
    this.track(scores, { down: () => { this.t.scores = true; }, up: () => { this.t.scores = false; } });
    // Tap changes the camera, holding looks behind.
    let timer = 0;
    this.track(view, {
      down: () => { timer = window.setTimeout(() => { timer = 0; this.t.lookBack = true; }, HOLD_MS); },
      up: (cancelled) => { if (timer && !cancelled) this.act.camera(); clearTimeout(timer); timer = 0; this.t.lookBack = false; },
    });
    this.track(pause, { up: (cancelled) => { if (!cancelled) this.act.pause(); } });

    // Stops Safari's magnifier, back-swipe and the fake mouse events that follow a tap.
    this.root.addEventListener('touchstart', (e) => { if (e.cancelable) e.preventDefault(); }, { passive: false });
    this.root.addEventListener('contextmenu', (e) => e.preventDefault());
    addEventListener('blur', () => this.letGo());
    document.addEventListener('visibilitychange', () => { if (document.hidden) this.letGo(); });
  }

  private button(cls: string, text: string) {
    return el('button', { type: 'button', class: `tb ${cls}`, tabindex: -1 }, el('b', {}, text), el('small', {}, ''));
  }

  /** Follows one finger on one control from press to release, wherever it wanders. */
  private track(e: HTMLElement, on: { down?: (ev: PointerEvent) => void; move?: (ev: PointerEvent) => void; up?: (cancelled: boolean) => void }) {
    let id: number | null = null;
    const end = (cancelled: boolean) => { if (id === null) return; id = null; this.live.delete(drop); e.classList.remove('down'); on.up?.(cancelled); };
    const drop = () => end(true);
    e.addEventListener('pointerdown', (ev) => {
      if (id !== null || (ev.pointerType === 'mouse' && ev.button !== 0)) return;
      ev.preventDefault();
      id = ev.pointerId;
      this.live.add(drop);
      try { e.setPointerCapture(ev.pointerId); } catch { /* the finger has already left */ }
      this.input.device = 'touch';
      e.classList.add('down');
      on.down?.(ev);
    });
    e.addEventListener('pointermove', (ev) => { if (ev.pointerId === id) on.move?.(ev); });
    e.addEventListener('pointerup', (ev) => { if (ev.pointerId === id) end(false); });
    for (const n of ['pointercancel', 'lostpointercapture'] as const) e.addEventListener(n, (ev) => { if (ev.pointerId === id) end(true); });
  }

  private letGo() { for (const f of [...this.live]) f(); this.t.release(); }

  /* ---- Stick ---- */
  private cx = 0;
  private cy = 0;
  private r = 1;
  private stickDown(e: PointerEvent) {
    this.base.style.transform = '';
    const b = this.base.getBoundingClientRect();
    this.r = b.width / 2;
    this.cx = b.left + this.r; this.cy = b.top + this.r;
    if (this.floating) {
      // Keep the whole ring on the screen, even when the thumb lands near an edge.
      const z = this.zone.getBoundingClientRect();
      const x = clamp(e.clientX, z.left + this.r, Math.max(z.left + this.r, z.right - this.r)), y = clamp(e.clientY, z.top + this.r, Math.max(z.top + this.r, z.bottom - this.r));
      this.base.style.transform = `translate(${x - this.cx}px, ${y - this.cy}px)`;
      this.cx = x; this.cy = y;
    }
    this.stickMove(e);
  }
  private stickMove(e: PointerEvent) {
    let x = (e.clientX - this.cx) / this.r, y = (e.clientY - this.cy) / this.r;
    const l = Math.hypot(x, y);
    if (l > 1) { x /= l; y /= l; }
    const s = shapeStick(x, y);
    this.t.x = s.x; this.t.y = s.y;
    this.knob.style.transform = `translate(${x * this.r}px, ${y * this.r}px)`;
  }
  private stickUp() { this.t.x = this.t.y = 0; this.knob.style.transform = this.base.style.transform = ''; }

  /* ---- Throttle ---- */
  private throttle(e: PointerEvent) {
    const b = this.slider.getBoundingClientRect(), v = clamp((b.bottom - e.clientY) / b.height, 0, 1), burn = v >= BURN;
    if (burn !== this.t.burner) buzz(burn ? 25 : 12); // feel the notch
    this.t.burner = burn;
    this.t.throttle = clamp((v - 0.03) / (DRY - 0.03), 0, 1);
  }

  /** Writes to the page only when a value has changed. */
  private set(key: string, value: string, write: (v: string) => void) { if (this.last.get(key) !== value) { this.last.set(key, value); write(value); } }
  private prop(e: HTMLElement, key: string, name: string, v: number) { this.set(key, v.toFixed(2), (s) => e.style.setProperty(name, s)); }
  private label(b: HTMLElement, key: string, big: string, small: string) {
    this.set(key + 'b', big, (s) => { b.firstChild!.textContent = s; });
    this.set(key + 's', small, (s) => { b.lastChild!.textContent = s; });
  }
  private flag(e: HTMLElement, key: string, cls: string, on: boolean) { this.set(key + cls, on ? '1' : '', (s) => e.classList.toggle(cls, !!s)); }

  /** Once per rendered frame. */
  update(f: TouchFrame) {
    if (f.visible !== this.shown) {
      this.shown = f.visible;
      this.root.hidden = !f.visible;
      if (!f.visible) this.letGo();
    }
    const j = f.jet;
    if (!f.visible || !j) return;
    const alive = j.mode !== 'dead', air = j.mode === 'air';
    if (!alive && !this.root.classList.contains('dead')) this.letGo();
    this.flag(this.root, 'root', 'dead', !alive);
    this.set('skip', alive || !f.canSkip ? '1' : '', (s) => { this.skip.hidden = !!s; });
    if (!alive) { this.ready = false; return; }

    // The lever sits where the thumb put it. The fill shows what the engine is really doing.
    const t = this.t, want = t.throttle ?? j.throttle, pos = (t.throttle === null ? j.abOn : t.burner) ? (1 + BURN) / 2 : 0.03 + want * (DRY - 0.03);
    this.prop(this.slider, 'pos', '--pos', pos);
    this.prop(this.slider, 'fill', '--fill', j.abOn ? 1 : j.throttle * DRY);
    this.prop(this.slider, 'fuel', '--fuel', j.fuel / 100);
    this.flag(this.slider, 'thr', 'ab', j.abOn);
    this.flag(this.slider, 'thr', 'dry', j.fuel < 20);
    this.set('thrText', j.abOn ? 'BURN' : `${Math.round(j.throttle * 100)}`, (s) => { this.slider.lastChild!.textContent = s; });

    this.label(this.guns, 'guns', j.mode === 'deck' ? 'LAUNCH' : 'GUNS', air ? String(j.ammo) : '');
    this.flag(this.guns, 'guns', 'empty', air && j.ammo <= 0);

    const locked = air && j.lock >= 1 && j.missiles > 0 && j.missileCd <= 0;
    this.label(this.missile, 'msl', locked ? 'LOCKED' : 'MISSILE', String(j.missiles));
    this.prop(this.missile, 'lock', '--ring', !air || !j.missiles ? 0 : j.missileCd > 0 ? 1 - j.missileCd / MISSILE.cooldown : j.lock);
    this.flag(this.missile, 'msl', 'locked', locked);
    this.flag(this.missile, 'msl', 'empty', !j.missiles);
    if (locked && !this.ready) buzz([20, 40, 20]);
    this.ready = locked;

    this.label(this.flare, 'flr', 'FLARES', String(j.flares));
    this.prop(this.flare, 'cd', '--ring', j.flares && j.flareCd > 0 ? 1 - j.flareCd / FLARE.cooldown : 0);
    this.flag(this.flare, 'flr', 'empty', !j.flares);
    this.flag(this.flare, 'flr', 'warn', j.threat >= 0 && j.flares > 0);

    this.label(this.lock, 'lck', 'TARGET', t.padlock ? 'ON' : 'OFF');
    this.flag(this.lock, 'lck', 'on', t.padlock);
  }
}
