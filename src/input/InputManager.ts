import { clamp } from '../sim/math';
import { emptyInput, type InputFrame } from '../sim/types';

export type Action = 'camera' | 'pause' | 'menuNext' | 'menuPrev' | 'menuOk' | 'menuBack';

const DEAD = 0.12;
/** Radial-free deadzone with an expo curve: gentle in the middle for aiming, full at the edge. */
export function shapeAxis(v: number): number {
  const a = Math.abs(v);
  if (a < DEAD) return 0;
  const n = Math.min(1, (a - DEAD) / (1 - DEAD));
  return Math.sign(v) * (n * 0.35 + n * n * n * 0.65);
}
const approach = (v: number, to: number, step: number) => (v < to ? Math.min(to, v + step) : Math.max(to, v - step));

/** Merges keyboard, mouse and gamepad into the one InputFrame the simulation understands. */
export class InputManager {
  enabled = false;
  invertY = false;
  mouseFlight = true;
  lookBack = false;
  scoreboard = false;
  confirm = false;
  padName = '';
  device: 'keys' | 'pad' = 'keys';
  /** Mouse virtual stick, -1..1, drawn on the HUD. */
  readonly stick = { x: 0, y: 0 };
  onAction: (a: Action) => void = () => {};
  private keys = new Set<string>();
  private mouse = new Set<number>();
  private kp = 0;
  private kr = 0;
  private ky = 0;
  private padPrev: boolean[] = [];

  constructor(private el: HTMLElement) {
    const typing = (e: Event) => e.target instanceof HTMLInputElement && (e.target as HTMLInputElement).type === 'text';
    addEventListener('keydown', (e) => {
      if (typing(e)) return;
      this.device = 'keys';
      if (this.enabled && (e.code === 'Tab' || e.code === 'Space' || e.code.startsWith('Arrow') || e.ctrlKey || e.code === 'KeyF')) e.preventDefault();
      if (e.repeat) return;
      this.keys.add(e.code);
      if (e.code === 'KeyV') this.onAction('camera');
      if (e.code === 'Escape' || e.code === 'KeyP') this.onAction('pause');
    });
    addEventListener('keyup', (e) => this.keys.delete(e.code));
    addEventListener('blur', () => { this.keys.clear(); this.mouse.clear(); });
    el.addEventListener('mousedown', (e) => { if (this.enabled) { this.mouse.add(e.button); this.capture(); e.preventDefault(); } });
    addEventListener('mouseup', (e) => this.mouse.delete(e.button));
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    addEventListener('mousemove', (e) => {
      if (!this.enabled || !this.mouseFlight || document.pointerLockElement !== this.el) return;
      this.stick.x += e.movementX * 0.0042;
      this.stick.y -= e.movementY * 0.0042;
      const l = Math.hypot(this.stick.x, this.stick.y);
      if (l > 1) { this.stick.x /= l; this.stick.y /= l; }
    });
    addEventListener('gamepadconnected', (e) => { this.padName = (e as GamepadEvent).gamepad.id; });
    addEventListener('gamepaddisconnected', () => { this.padName = ''; });
  }

  capture() {
    if (!this.mouseFlight || document.pointerLockElement) return;
    try { (this.el.requestPointerLock() as unknown as Promise<void> | undefined)?.catch?.(() => {}); } catch { /* not allowed in this frame */ }
  }
  release() { if (document.pointerLockElement) document.exitPointerLock(); this.stick.x = this.stick.y = 0; }

  private pad(): Gamepad | null {
    try { for (const p of navigator.getGamepads()) if (p?.connected && p.axes.length >= 2) return p; } catch { /* blocked by policy */ }
    return null;
  }

  /** Called once per rendered frame: held states and one-shot buttons. */
  poll() {
    const p = this.pad(), b = (n: number) => !!p?.buttons[n]?.pressed;
    const edge = (n: number) => b(n) && !this.padPrev[n];
    if (p && p.buttons.some((x) => x.pressed)) this.device = 'pad';
    if (p && !this.padName) this.padName = p.id;
    this.scoreboard = this.keys.has('Tab') || b(8);
    this.lookBack = this.keys.has('KeyB') || b(11);
    this.confirm = this.keys.has('Enter') || b(0);
    if (edge(9)) this.onAction('pause');
    if (this.enabled) { if (edge(3)) this.onAction('camera'); }
    else {
      if (edge(12) || edge(14)) this.onAction('menuPrev');
      if (edge(13) || edge(15)) this.onAction('menuNext');
      if (edge(0)) this.onAction('menuOk');
      if (edge(1)) this.onAction('menuBack');
    }
    this.padPrev = p ? p.buttons.map((x) => x.pressed) : [];
  }

  /** Called once per 60 Hz simulation tick. */
  sample(): InputFrame {
    const i = emptyInput(), k = (c: string) => this.keys.has(c), dt = 1 / 60;
    if (!this.enabled) return i;
    const inv = this.invertY ? -1 : 1;
    // Keys ramp up and spring back, so a tap is a nudge and a hold is full deflection.
    const wp = (+(k('KeyS') || k('ArrowDown')) - +(k('KeyW') || k('ArrowUp'))) * inv;
    const wr = +(k('KeyD') || k('ArrowRight')) - +(k('KeyA') || k('ArrowLeft'));
    const wy = +k('KeyE') - +k('KeyQ');
    this.kp = approach(this.kp, wp, dt * (wp ? 4.2 : 8));
    this.kr = approach(this.kr, wr, dt * (wr ? 5 : 9));
    this.ky = approach(this.ky, wy, dt * 5);
    const f = Math.exp(-1.5 * dt);
    this.stick.x *= f; this.stick.y *= f;
    i.pitch = this.kp + (this.mouseFlight ? this.stick.y * 1.25 * inv : 0);
    i.roll = this.kr + (this.mouseFlight ? this.stick.x * 1.25 : 0);
    i.yaw = this.ky;
    i.throttle = +(k('ShiftLeft') || k('ShiftRight')) - +(k('ControlLeft') || k('ControlRight') || k('KeyX'));
    i.ab = k('ShiftLeft') || k('ShiftRight');
    i.guns = k('Space') || this.mouse.has(0);
    i.missile = k('KeyF') || this.mouse.has(2);
    i.flare = k('KeyG') || k('KeyC') || this.mouse.has(1);
    i.target = k('KeyT') || k('KeyR');

    const p = this.pad();
    if (p) {
      const b = (n: number) => p.buttons[n]?.pressed ?? false, v = (n: number) => p.buttons[n]?.value ?? 0;
      const ax = shapeAxis(p.axes[0] ?? 0), ay = shapeAxis(p.axes[1] ?? 0), rx = shapeAxis(p.axes[2] ?? 0), ry = shapeAxis(p.axes[3] ?? 0);
      if (ax || ay || rx || ry) this.device = 'pad';
      i.roll += ax;
      i.pitch += ay * inv; // stick back = nose up
      i.yaw += rx * 0.8 + +b(5) - +b(4);
      i.throttle += -ry + (b(0) ? 1 : 0);
      i.ab ||= b(0);
      i.guns ||= v(7) > 0.25;
      i.missile ||= v(6) > 0.4;
      i.flare ||= b(1);
      i.target ||= b(2);
    }
    i.pitch = clamp(i.pitch, -1, 1); i.roll = clamp(i.roll, -1, 1); i.yaw = clamp(i.yaw, -1, 1); i.throttle = clamp(i.throttle, -1, 1);
    i.launch = i.guns;
    return i;
  }

  rumble(strong: number, weak: number, ms: number) {
    const a = this.device === 'pad' ? this.pad()?.vibrationActuator : null;
    a?.playEffect?.('dual-rumble', { duration: ms, strongMagnitude: clamp(strong, 0, 1), weakMagnitude: clamp(weak, 0, 1) }).catch(() => {});
  }
}
