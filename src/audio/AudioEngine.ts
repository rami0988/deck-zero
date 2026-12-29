import type { Vector3 } from 'three';
import { clamp } from '../sim/math';

interface Loop { gain: GainNode; set: (v: number, freq?: number) => void }

/** Every sound is synthesised with the Web Audio API. There are no audio files. */
export class AudioEngine {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private noise!: AudioBuffer;
  private brown!: AudioBuffer;
  private engine: { rumble: Loop; roar: Loop; whine: OscillatorNode; whine2: OscillatorNode; whineG: GainNode; ab: Loop } | null = null;
  private wind!: Loop;
  private buffet!: Loop;
  private flyby!: Loop;
  private flyPan!: StereoPannerNode;
  private tone!: { o: OscillatorNode; g: GainNode };
  private warn!: { o: OscillatorNode; g: GainNode };
  private vol = 0.7;
  private lastGun = 0;

  /** Browsers only allow sound after a click or key press, so this is called from one. */
  unlock() {
    if (this.ctx) { void this.ctx.resume(); return; }
    const c = (this.ctx = new AudioContext());
    const comp = c.createDynamicsCompressor();
    comp.threshold.value = -16; comp.ratio.value = 5;
    this.master = c.createGain(); this.master.gain.value = this.vol;
    this.master.connect(comp).connect(c.destination);
    const make = (f: (d: Float32Array) => void) => { const b = c.createBuffer(1, c.sampleRate * 3, c.sampleRate); f(b.getChannelData(0)); return b; };
    this.noise = make((d) => { for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1; });
    this.brown = make((d) => { let l = 0; for (let i = 0; i < d.length; i++) { l = (l + 0.02 * (Math.random() * 2 - 1)) / 1.02; d[i] = l * 3.4; } });

    const loop = (buf: AudioBuffer, type: BiquadFilterType, f: number, q: number, out: AudioNode = this.master): Loop => {
      const s = c.createBufferSource(), fl = c.createBiquadFilter(), g = c.createGain();
      s.buffer = buf; s.loop = true; fl.type = type; fl.frequency.value = f; fl.Q.value = q; g.gain.value = 0;
      s.connect(fl).connect(g).connect(out); s.start();
      return { gain: g, set: (v, fr) => { g.gain.setTargetAtTime(v, c.currentTime, 0.06); if (fr) fl.frequency.setTargetAtTime(fr, c.currentTime, 0.08); } };
    };
    const osc = (type: OscillatorType, f: number, g: GainNode) => { const o = c.createOscillator(); o.type = type; o.frequency.value = f; o.connect(g); o.start(); return o; };
    const gain = (v: number, out: AudioNode = this.master) => { const g = c.createGain(); g.gain.value = v; g.connect(out); return g; };
    const whineG = gain(0);
    this.engine = {
      rumble: loop(this.brown, 'lowpass', 120, 0.8), roar: loop(this.noise, 'bandpass', 420, 0.6), ab: loop(this.brown, 'lowpass', 700, 1.2),
      whine: osc('sawtooth', 300, whineG), whine2: osc('triangle', 906, whineG), whineG,
    };
    this.wind = loop(this.noise, 'highpass', 1800, 0.4);
    this.buffet = loop(this.brown, 'bandpass', 55, 2);
    this.flyPan = c.createStereoPanner(); this.flyPan.connect(this.master);
    this.flyby = loop(this.noise, 'bandpass', 500, 0.8, this.flyPan);
    const tg = gain(0); this.tone = { g: tg, o: osc('square', 700, tg) };
    const wg = gain(0); this.warn = { g: wg, o: osc('sawtooth', 900, wg) };
  }

  setVolume(v: number) { this.vol = v; if (this.ctx) this.master.gain.setTargetAtTime(v, this.ctx.currentTime, 0.05); }
  suspend(p: boolean) { if (this.ctx) void (p ? this.ctx.suspend() : this.ctx.resume()); }

  /** Continuous sounds, refreshed every frame from the flight state. */
  flight(s: { on: boolean; throttle: number; ab: boolean; speed: number; g: number; stalled: boolean; lock: number; threat: number; time: number; pullUp: boolean }) {
    const c = this.ctx, e = this.engine;
    if (!c || !e) return;
    const t = c.currentTime, on = s.on ? 1 : 0, th = s.throttle, sp = clamp(s.speed / 340, 0, 1);
    e.rumble.set(on * (0.24 + th * 0.4), 70 + th * 130);
    e.roar.set(on * (0.018 + th * 0.06), 260 + th * 760 + sp * 260);
    e.ab.set(on * (s.ab ? 0.62 : 0), 620 + Math.sin(s.time * 30) * 60);
    e.whineG.gain.setTargetAtTime(on * (0.005 + th * 0.007), t, 0.1);
    e.whine.frequency.setTargetAtTime(210 + th * 480, t, 0.2);
    e.whine2.frequency.setTargetAtTime(640 + th * 1500, t, 0.2);
    this.wind.set(on * (sp * sp * 0.075 + clamp((Math.abs(s.g) - 3) / 7, 0, 1) * 0.06), 1100 + sp * 1900);
    this.buffet.set(on * (s.stalled ? 1.1 : clamp((Math.abs(s.g) - 5) / 6, 0, 1) * 0.5));

    // Seeker: a growl while acquiring, a steady high tone when locked.
    const locked = s.lock >= 1;
    this.tone.o.frequency.setTargetAtTime(locked ? 1180 : 430 + s.lock * 260, t, 0.01);
    const pulse = locked ? 1 : Math.sin(s.time * (18 + s.lock * 30)) > 0 ? 1 : 0;
    this.tone.g.gain.setTargetAtTime(on * (s.lock > 0.05 ? (locked ? 0.028 : 0.018) * pulse : 0), t, 0.008);
    // Missile approach beats faster as it closes; ground and stall warnings share the horn.
    let wv = 0, wf = 900;
    if (s.threat >= 0) { wv = Math.sin(s.time * (14 + clamp(1 - s.threat / 1500, 0, 1) * 34)) > 0 ? 0.045 : 0; wf = 1560; }
    else if (s.pullUp) { wv = Math.sin(s.time * 13) > 0 ? 0.05 : 0; wf = 620; }
    else if (s.stalled) { wv = Math.sin(s.time * 26) > 0 ? 0.03 : 0; wf = 380; }
    this.warn.o.frequency.setTargetAtTime(wf, t, 0.005);
    this.warn.g.gain.setTargetAtTime(on * wv, t, 0.006);
  }

  /** Nearest other aircraft, with stereo position and Doppler shift. */
  pass(dist: number, pan: number, closing: number) {
    if (!this.ctx) return;
    this.flyPan.pan.setTargetAtTime(clamp(pan, -1, 1), this.ctx.currentTime, 0.04);
    this.flyby.set(clamp(1 - dist / 480, 0, 1) ** 2 * 0.75, 460 * clamp(340 / Math.max(120, 340 - closing * 0.55), 0.5, 2.2));
  }

  private burst(buf: AudioBuffer, type: BiquadFilterType, f0: number, f1: number, dur: number, vol: number, delay = 0, q = 0.7) {
    const c = this.ctx;
    if (!c || vol < 0.003) return;
    const s = c.createBufferSource(), f = c.createBiquadFilter(), g = c.createGain(), t = c.currentTime + delay;
    s.buffer = buf; f.type = type; f.Q.value = q;
    f.frequency.setValueAtTime(f0, t); f.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(vol, t + 0.006); g.gain.exponentialRampToValueAtTime(0.0008, t + dur);
    s.connect(f).connect(g).connect(this.master);
    s.start(t, Math.random() * 2, dur + 0.05);
  }
  private blip(f: number, dur: number, vol: number, delay = 0, type: OscillatorType = 'square') {
    const c = this.ctx; if (!c) return;
    const o = c.createOscillator(), g = c.createGain(), t = c.currentTime + delay;
    o.type = type; o.frequency.value = f; g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.0005, t + dur);
    o.connect(g).connect(this.master); o.start(t); o.stop(t + dur);
  }
  private static far = (cam: Vector3, p: Vector3, range: number) => { const d = cam.distanceTo(p); return { v: clamp(1 - d / range, 0, 1) ** 2, t: Math.min(1.2, d / 1400) }; };

  gun(own: boolean, cam: Vector3, p: Vector3) {
    const now = performance.now();
    if (!own && now - this.lastGun < 45) return;
    this.lastGun = now;
    const v = own ? 0.34 : AudioEngine.far(cam, p, 900).v * 0.24;
    this.burst(this.noise, 'lowpass', 2600, 240, 0.085, v);
    this.burst(this.brown, 'lowpass', 300, 60, 0.1, v * 1.7);
  }
  explosion(cam: Vector3, p: Vector3, big: boolean) {
    const { v, t } = AudioEngine.far(cam, p, big ? 3800 : 1800);
    this.burst(this.brown, 'lowpass', 900, 38, big ? 2.8 : 1.3, v * (big ? 2.4 : 1.3), t);
    this.burst(this.noise, 'lowpass', 3800, 140, big ? 1.1 : 0.5, v * 0.6, t);
  }
  splash(cam: Vector3, p: Vector3) { const { v, t } = AudioEngine.far(cam, p, 1600); this.burst(this.noise, 'bandpass', 1600, 320, 1.6, v * 0.55, t); }
  missile(own: boolean, cam: Vector3, p: Vector3) { const v = own ? 0.75 : AudioEngine.far(cam, p, 1500).v * 0.6; this.burst(this.noise, 'bandpass', 700, 2600, 1.4, v, 0, 0.9); this.burst(this.brown, 'lowpass', 500, 90, 0.9, v); }
  flare() { for (let i = 0; i < 2; i++) this.burst(this.noise, 'bandpass', 900, 2800, 0.34, 0.3, i * 0.07); }
  catapult() { this.burst(this.noise, 'bandpass', 320, 3400, 2.5, 0.5); this.burst(this.brown, 'lowpass', 160, 420, 2.5, 1.5); this.burst(this.brown, 'lowpass', 400, 40, 0.5, 2.2, 2.5); }
  hitMark() { this.blip(1900, 0.045, 0.05); }
  hurt() { this.burst(this.brown, 'lowpass', 1400, 130, 0.22, 1.2); this.blip(170, 0.12, 0.09, 0, 'sawtooth'); }
  kill() { this.blip(880, 0.1, 0.07); this.blip(1320, 0.2, 0.07, 0.09); }
  beep(high = false) { this.blip(high ? 1240 : 740, high ? 0.42 : 0.12, 0.09, 0, 'triangle'); }
  click() { this.blip(520, 0.03, 0.05, 0, 'triangle'); }
}
