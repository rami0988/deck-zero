import { Quaternion, Vector3 } from 'three';
import { AudioEngine } from './audio/AudioEngine';
import { qualityFor } from './engine/Quality';
import { GameScene } from './engine/Scene';
import { Jet } from './entities/Jet';
import { Missiles } from './entities/Missile';
import { ParticleSystem } from './entities/ParticleSystem';
import { Projectiles } from './entities/Projectile';
import { WingtipTrails } from './entities/Trails';
import { InputManager } from './input/InputManager';
import { LocalSession } from './net/LocalSession';
import { MultiplayerManager } from './net/MultiplayerManager';
import type { Session } from './net/Session';
import { GUN, MAX_TEAM, MISSILE, TEAM_NAMES } from './sim/constants';
import { clamp, damp, smoothstep, solveLead } from './sim/math';
import type { Doctrine, JetState, SimEvent, Team, WorldView } from './sim/types';
import { World } from './sim/World';
import { carrierHeight, lanePose, terrainHeight } from './sim/worldgen';
import { isTouchDevice, lockGestures, onDeviceChange, setHaptics, touchWanted } from './ui/device';
import { el } from './ui/dom';
import { canLockLandscape, enterFullscreen, fullscreenButton } from './ui/fullscreen';
import { HUD } from './ui/HUD';
import { Lobby } from './ui/Lobby';
import { Scoreboard } from './ui/Scoreboard';
import { controlsTable, loadSettings, saveSettings, settingsPanel } from './ui/Settings';
import { TouchControls } from './ui/TouchControls';

const v = new Vector3(), f = new Vector3(), up = new Vector3(), q = new Quaternion();

/** Connects a Session to rendering, sound, controls and UI. Holds no game rules of its own. */
export class Game {
  readonly stage: GameScene;
  readonly input: InputManager;
  readonly hud = new HUD();
  session: Session | null = null;
  private settings = loadSettings();
  private audio = new AudioEngine();
  private mp = new MultiplayerManager(import.meta.env.VITE_SERVER_URL || undefined); // empty = same address as the page
  private lobby: Lobby;
  private scores: Scoreboard;
  private touch: TouchControls;
  /** Covers the game while a phone is held upright. */
  private rotate = el('div', { id: 'rotate', hidden: true, role: 'alertdialog', 'aria-label': 'Rotate device to landscape' });
  private portraitOk = false;
  private pauseUi = el('div', { id: 'pause', hidden: true });
  private fx = new ParticleSystem();
  private tracers = new Projectiles();
  private missiles = new Missiles(this.fx);
  private trails = new WingtipTrails(MAX_TEAM * 2);
  private jets: Jet[] = [];
  private idle: WorldView = new World([], { teamSize: MAX_TEAM, difficulty: 'rookie', seed: 1 }, ['together', 'together']);
  private time = 0;
  private last = 0;
  private camMode: 0 | 1 = 0;
  private camQ = new Quaternion();
  private camP = new Vector3();
  private shake = 0;
  private follow = -1;
  private deadFor = 0;
  private wreck = new Vector3();
  private beepAt = -1;
  private lean = 0;
  private frozen = false;
  private smokeT = 0;
  private fps = 60;
  private vote: Doctrine = 'together';
  showStats = new URLSearchParams(location.search).has('stats');

  constructor(canvas: HTMLCanvasElement, ui: HTMLElement) {
    this.stage = new GameScene(canvas);
    this.input = new InputManager(canvas);
    for (const t of [0, 1] as Team[]) for (let k = 0; k < MAX_TEAM; k++) { const j = new Jet(t); this.jets.push(j); this.stage.scene.add(j.root); }
    this.stage.scene.add(this.fx.root, this.tracers.mesh, this.missiles.root, this.trails.mesh);

    this.lobby = new Lobby(this.settings, {
      solo: () => this.startSolo(),
      create: () => this.mp.join(this.settings.name, '', true),
      join: (code) => this.mp.join(this.settings.name, code, false),
      leave: () => { this.mp.leave(); this.lobby.setOnline(null, ''); },
      set: (m) => { if (m.ready && this.input.touch.ui && this.settings.fullscreen) void enterFullscreen(true); /* the match starts later, without a tap to allow it */ if (m.vote) this.vote = m.vote; this.mp.set(m); },
      rules: (m) => this.mp.rules(m),
      settingsChanged: () => this.applySettings(),
      click: () => { this.audio.unlock(); this.audio.click(); },
    }, __OFFLINE_ONLY__);
    this.scores = new Scoreboard({
      again: () => { if (this.session?.online) this.toLobby(false); else this.startSolo(); },
      lobby: () => this.toLobby(true),
      vote: (d) => { this.vote = d; this.audio.click(); if (this.session?.online) this.mp.set({ vote: d }); else { const s = this.session!; (s.view as World).setDoctrine(s.view.jets[s.me].team, d); } },
      myVote: () => this.vote,
      online: () => !!this.session?.online,
    });
    this.input.throttleNow = () => this.session?.view.jets[this.session.me].throttle ?? 0;
    this.touch = new TouchControls(this.input, { pause: () => this.input.onAction('pause'), camera: () => this.input.onAction('camera'), lock: (on) => { if (on) this.snapTarget(); } });
    this.rotate.append(el('i', { class: 'phone' }), el('h1', {}, 'Rotate device to landscape'),
      el('p', {}, 'Deck Zero is flown with the screen on its side.'),
      ...(canLockLandscape() ? [el('button', { type: 'button', class: 'go', onclick: () => void enterFullscreen(true) }, 'Rotate for me')] : []),
      el('button', { type: 'button', class: 'plainlink', onclick: () => { this.portraitOk = true; this.layout(); } }, 'Continue upright'));
    ui.append(this.hud.canvas, this.touch.root, this.lobby.root, this.scores.root, this.pauseUi, this.rotate);

    this.mp.onLobby = (l) => this.lobby.setOnline(l, this.mp.id);
    this.mp.onStart = (s) => this.begin(s);
    this.mp.onLost = (why) => { this.toLobby(true); this.lobby.fail(why); };
    this.input.onAction = (a) => {
      if (a === 'camera') this.camMode = this.camMode ? 0 : 1;
      if (a === 'pause' && this.session && this.session.view.match.phase !== 'matchEnd') this.setPaused(!!this.pauseUi.hidden);
      if (a === 'menuNext' || a === 'menuPrev') this.moveFocus(a === 'menuNext' ? 1 : -1);
      if (a === 'menuOk') { this.audio.unlock(); const b = document.activeElement; if (b instanceof HTMLButtonElement) b.click(); else this.moveFocus(1); }
    };
    document.addEventListener('pointerlockchange', () => {
      // Esc releases the mouse before the page sees a key, so treat losing it as "pause".
      if (!document.pointerLockElement && this.input.enabled && this.session && !this.session.online && this.session.view.match.phase !== 'matchEnd') this.setPaused(true);
    });
    addEventListener('beforeunload', (e) => { if (this.session) e.preventDefault(); }); // Ctrl+W must not kill a match
    document.addEventListener('visibilitychange', () => { if (document.hidden && this.session && !this.session.online) this.setPaused(true); });
    const resized = () => { this.stage.resize(); this.layout(); };
    addEventListener('resize', resized);
    addEventListener('orientationchange', () => setTimeout(resized, 350)); // Safari reports the new size late
    onDeviceChange(() => { this.applySettings(); if (!this.lobby.root.hidden) this.lobby.show(true); });
    this.applySettings();
  }

  /** Lets a controller drive the menus. */
  private moveFocus(d: number) {
    const all = [...document.querySelectorAll<HTMLElement>('#ui button:not(:disabled), #ui input')].filter((e) => e.offsetParent);
    if (!all.length) return;
    const at = all.indexOf(document.activeElement as HTMLElement);
    all[at < 0 ? all.length - 1 : (at + d + all.length) % all.length].focus();
  }

  private quality = '';
  private applySettings() {
    const s = this.settings, mobile = isTouchDevice(), key = `${s.quality} ${mobile}`;
    if (this.quality !== key) { const q = qualityFor(s.quality, mobile); this.quality = key; this.stage.setQuality(q); this.fx.setDensity(q.particles); }
    this.input.setTouchUi(touchWanted(s.touch));
    this.touch.floating = s.stick === 'floating';
    setHaptics(s.haptics);
    this.layout();
    this.input.invertY = s.invertY;
    this.input.mouseFlight = s.mouse;
    this.audio.setVolume(s.volume);
  }

  /** Everything that depends on the shape of the screen or on whether touch controls are in use. */
  private layout() {
    const touch = this.input.touch.ui, upright = innerHeight > innerWidth;
    document.body.classList.toggle('touch', touch);
    this.hud.touch = touch;
    this.hud.resize();
    if (!upright) this.portraitOk = false;
    this.rotate.hidden = !(touch && isTouchDevice() && upright && !this.portraitOk);
    this.syncFreeze();
  }

  /** A solo match stands still behind the pause menu and behind the "rotate" screen. */
  private syncFreeze() {
    const s = this.session, frozen = !!s && !s.online && (!this.pauseUi.hidden || !this.rotate.hidden);
    if (frozen === this.frozen) return;
    this.frozen = frozen;
    s?.setPaused(frozen);
    this.audio.suspend(frozen);
  }

  /**
   * Moves the lock to the nearest enemy roughly ahead. The simulation only knows "next target", in
   * order of angle from the nose, so this works out how many presses that takes.
   */
  private snapTarget() {
    const s = this.session, me = s?.view.jets[s.me];
    if (!s || !me || me.mode !== 'air') return;
    f.set(0, 0, -1).applyQuaternion(me.quat);
    const foes = s.view.jets.filter((o) => o.team !== me.team && o.mode !== 'dead' && o.mode !== 'deck')
      .map((o) => { v.subVectors(o.pos, me.pos); const d = v.length(); return { id: o.id, d, a: v.divideScalar(d || 1).angleTo(f) }; }).sort((a, b) => a.a - b.a);
    const best = foes.filter((o) => o.a < 1.2).sort((a, b) => a.d - b.d)[0]; // the simulation drops targets further round than this
    if (!best) return;
    const to = foes.indexOf(best), at = foes.findIndex((o) => o.id === me.target);
    this.input.touch.cycle(at < 0 ? to + 1 : (to - at + foes.length) % foes.length);
  }

  /** With the target button on, eases the nose onto the lead point. Moving the stick overrides it. */
  private aimAssist(view: WorldView, me: JetState) {
    const t = this.input.touch, o = view.jets[me.target];
    t.assist.pitch = t.assist.yaw = 0;
    if (!t.ui || !t.padlock || !o || o.mode !== 'air' || me.mode !== 'air' || me.airTime < 4) return;
    const d = o.rpos.distanceTo(me.rpos);
    if (d > MISSILE.range || this.pullUp(me, view.match.roundTime)) return;
    if (d < GUN.speed * GUN.life) solveLead(me.rpos, me.vel, o.rpos, o.vel, GUN.speed, v); else v.copy(o.rpos);
    v.sub(me.rpos).applyQuaternion(q.copy(me.rquat).invert());
    const x = Math.atan2(v.x, -v.z), y = Math.atan2(v.y, -v.z), off = Math.hypot(x, y);
    if (off > 0.3) return;
    const k = (1 - Math.min(1, Math.hypot(t.x, t.y) * 1.5)) * (1 - smoothstep(0.2, 0.3, off));
    t.assist.pitch = clamp(y * 4, -0.35, 0.35) * k;
    t.assist.yaw = clamp(x * 6, -0.8, 0.8) * k;
  }

  private startSolo() {
    const s = this.settings;
    saveSettings(s);
    this.vote = s.doctrine;
    this.begin(new LocalSession(s.name, s.team, { teamSize: s.teamSize, difficulty: s.difficulty, seed: (Math.random() * 1e9) | 0 }, s.doctrine));
  }

  private begin(s: Session) {
    this.audio.unlock();
    this.audio.suspend(false);
    this.session = s;
    this.follow = s.me;
    this.deadFor = 0;
    this.input.enabled = true;
    this.input.touch.reset();
    this.frozen = false;
    lockGestures(this.input.touch.ui);
    this.lobby.show(false);
    this.scores.hide();
    this.pauseUi.hidden = true;
    this.hud.reset();
    this.hud.visible = true;
    this.tracers.clear();
    (document.activeElement as HTMLElement | null)?.blur();
    this.input.capture();
    if (this.settings.fullscreen) {
      // In full screen Chrome lets us keep Ctrl+W, so Ctrl can safely be the throttle.
      enterFullscreen(this.input.touch.ui)
        .then((ok) => (ok ? (navigator as unknown as { keyboard?: { lock(k: string[]): Promise<void> } }).keyboard?.lock(['ControlLeft', 'KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE', 'KeyT', 'Tab']) : undefined))
        .catch(() => {});
    }
    const j = s.view.jets[s.me];
    this.camQ.copy(j.rquat);
    this.lean = 0;
    this.syncFreeze();
  }

  toLobby(leaveRoom: boolean) {
    if (leaveRoom) { this.session?.dispose(); this.mp.leave(); this.lobby.setOnline(null, ''); }
    this.session = null;
    this.frozen = false;
    lockGestures(false);
    this.input.enabled = false;
    this.input.release();
    this.hud.visible = false;
    this.scores.hide();
    this.pauseUi.hidden = true;
    this.tracers.clear();
    this.audio.suspend(false);
    this.lobby.show(true);
  }

  private setPaused(p: boolean) {
    const s = this.session;
    if (!s || p === !this.pauseUi.hidden) return;
    this.input.enabled = !p;
    if (p) {
      this.input.release();
      this.pauseUi.replaceChildren(el('section', { class: 'board' }, el('header', {}, el('h1', {}, s.online ? 'Menu' : 'Paused'), s.online && el('p', {}, 'The match keeps running.')),
        el('div', { class: 'body' }, el('button', { type: 'button', class: 'go', onclick: () => this.setPaused(false) }, 'Resume'), this.input.touch.ui && fullscreenButton(),
          settingsPanel(this.settings, () => { this.applySettings(); lockGestures(this.input.touch.ui); }), controlsTable(this.input.touch.ui),
          el('button', { type: 'button', class: 'go plain', onclick: () => this.toLobby(true) }, 'Leave match'))));
    } else this.input.capture();
    this.pauseUi.hidden = !p;
    this.syncFreeze();
  }

  frame = (now: number) => {
    const raw = Math.min(0.25, (now - this.last) / 1000 || 0.016);
    this.last = now;
    this.step(raw);
  };

  /** One rendered frame. Separate from the animation loop so tests can drive it. */
  step(raw: number) {
    const dt = Math.min(raw, 0.1), paused = this.frozen;
    this.fps = damp(this.fps, 1 / Math.max(0.001, raw), 2, raw);
    if (!paused) this.time += dt;
    this.input.poll();

    const s = this.session, view = s?.view ?? this.idle;
    if (s) {
      this.aimAssist(view, view.jets[s.me]);
      s.fastForward = this.input.confirm;
      const events = s.update(raw, () => this.input.sample());
      for (const e of events) this.onEvent(e, s);
    }
    const fxDt = paused ? 0 : dt;
    view.jets.forEach((j) => this.vis(j).update(j, fxDt, this.time, !!s && this.camMode === 1 && j.id === this.follow && !this.input.lookBack));
    if (view.jets.length < this.jets.length) this.jets.forEach((x) => { if (!view.jets.some((j) => this.vis(j) === x)) x.root.visible = false; });
    for (const t of [0, 1] as Team[]) this.stage.carriers[t].update(this.time, view.match.roundTime, view.match.doctrine[t], Array.from({ length: 4 }, (_, k) => view.jets.some((j) => j.team === t && j.slot === k && (j.mode === 'deck' || j.mode === 'catapult'))));
    if (fxDt) { this.ambientFx(view, fxDt); this.missiles.update(view.missiles); this.tracers.update(fxDt, this.stage.camera.position); this.fx.update(fxDt); }

    const me = s ? view.jets[s.me] : undefined;
    if (s && me) { this.chase(view, me, fxDt); this.sound(view, me); this.launchBeeps(view, me); } else this.lobbyCam();
    this.stage.camera.updateMatrixWorld();
    this.trails.update(view.jets, fxDt, this.stage.camera.position);

    const eye = s ? view.jets[this.follow] : undefined;
    this.stage.render(dt, this.time, view.match.roundTime, eye && eye.mode !== 'dead' ? eye.rpos : this.stage.camera.position, eye?.mode === 'air' ? eye.g : 1);
    this.hud.draw(view, this.stage.camera, dt, this.time, {
      me: s?.me ?? -1, follow: this.follow, ping: s?.ping ?? 0, online: !!s?.online, stick: this.settings.mouse && this.input.device === 'keys' ? this.input.stick : null,
      pad: this.input.device === 'pad', pullUp: !!me && this.pullUp(me, view.match.roundTime), fastForward: !!s?.fastForward,
      touch: this.input.device === 'touch', invert: this.settings.invertY,
      debug: this.showStats ? `${this.fps.toFixed(0)} fps  ${this.stage.renderer.info.render.calls} calls  ${(this.stage.renderer.info.render.triangles / 1e6).toFixed(2)}M tris` : this.settings.showFps ? `${this.fps.toFixed(0)} fps` : '',
    });
    const phase = view.match.phase;
    this.touch.update({ visible: this.input.touch.ui && !!s && this.input.enabled && this.rotate.hidden && phase !== 'roundEnd' && phase !== 'matchEnd', jet: me, canSkip: !!s && !s.online });
    if (s) {
      this.scores.update(view, s.me, this.input.scoreboard);
      if (view.match.phase === 'matchEnd' && this.input.enabled) { this.input.enabled = false; this.input.release(); }
      else if (view.match.phase === 'roundEnd' && view.match.phaseTime > 2.2 && document.pointerLockElement && this.input.enabled) { this.input.enabled = false; this.input.release(); }
      else if (view.match.phase === 'launch' && !this.input.enabled && this.pauseUi.hidden) this.input.enabled = true;
    }
  }

  private vis = (j: JetState) => this.jets[j.team * MAX_TEAM + j.slot];

  private pullUp(j: JetState, t: number): boolean {
    if (j.mode !== 'air' || j.airTime < 5) return false;
    for (let s = 0.5; s <= 2.6; s += 0.7) {
      const x = j.pos.x + j.vel.x * s, y = j.pos.y + j.vel.y * s, z = j.pos.z + j.vel.z * s;
      if (y < 4 || terrainHeight(x, z) > y || (y < 50 && carrierHeight(x, z, t) > y)) return true;
    }
    return false;
  }

  private onEvent(e: SimEvent, s: Session) {
    const jets = s.view.jets, cam = this.stage.camera.position, me = jets[s.me];
    const own = 'by' in e && e.by === s.me;
    switch (e.t) {
      case 'shot': {
        const p = new Vector3().fromArray(e.p), vel = new Vector3().fromArray(e.v);
        this.tracers.fire(p, vel, jets[e.by].team);
        this.fx.muzzle(p, jets[e.by].vel);
        this.audio.gun(own, cam, p);
        if (own) { this.input.rumble(0.12, 0.5, 60); this.shake = Math.max(this.shake, 0.13); }
        break;
      }
      case 'hit': {
        const p = new Vector3().fromArray(e.p);
        this.tracers.consume(p);
        this.fx.sparks(p);
        if (own) { this.hud.hit(); this.audio.hitMark(); }
        if (e.id === s.me) { this.audio.hurt(); this.hud.hurt(jets[e.by].rpos); this.stage.post.hurt = Math.min(1, this.stage.post.hurt + (e.dmg > 20 ? 1 : 0.35)); this.shake = Math.max(this.shake, e.dmg > 20 ? 1.4 : 0.4); this.input.rumble(e.dmg > 20 ? 1 : 0.5, 0.6, e.dmg > 20 ? 500 : 110); }
        break;
      }
      case 'missile':
        this.audio.missile(own, cam, v.fromArray(e.p));
        if (own) this.input.rumble(0.5, 0.3, 220);
        break;
      case 'flare': this.fx.flare(new Vector3().fromArray(e.p), new Vector3().fromArray(e.v)); if (own) this.audio.flare(); break;
      case 'boom': {
        const p = new Vector3().fromArray(e.p), vel = new Vector3().fromArray(e.v);
        if (e.kind === 'splash') { const big = jets.some((j) => j.mode === 'dead' && j.pos.distanceTo(p) < 30); this.fx.splash(p, big); if (big) this.audio.splash(cam, p); } else { this.fx.explosion(p, vel, e.kind !== 'missile'); this.audio.explosion(cam, p, e.kind !== 'missile'); }
        this.shake = Math.max(this.shake, clamp(1 - p.distanceTo(cam) / 260, 0, 1) * 1.6);
        break;
      }
      case 'kill': {
        const x = jets[e.id], k = e.by >= 0 ? jets[e.by] : undefined;
        this.hud.push(k ? `${k.name} ${e.how === 'crash' ? 'forced down' : e.how === 'guns' ? 'gunned down' : 'hit'} ${x.name}` : `${x.name} crashed`, HUD.teamColor(k ? k.team : 1 - x.team));
        if (own) { this.hud.kill(); this.hud.note(`${x.name} destroyed  +100`, '#fff'); this.audio.kill(); }
        else if (e.assists.includes(s.me)) this.hud.note(`Assist on ${x.name}  +50`);
        if (e.id === s.me) { this.wreck.copy(x.rpos); this.deadFor = 0; this.input.rumble(1, 1, 900); this.stage.post.hurt = 1; }
        break;
      }
      case 'cat': if (own) { this.audio.catapult(); this.input.rumble(0.9, 0.7, 2400); } break;
      case 'round': this.input.touch.reset(); this.follow = s.me; this.camQ.copy(me.quat); this.beepAt = -1; this.hud.reset(); this.tracers.clear(); this.hud.note(`Round ${e.n}`, '#fff'); break;
      case 'roundEnd': this.hud.note(e.winner === -1 ? 'Draw' : `Team ${TEAM_NAMES[e.winner]} wins the round`, '#fff'); break;
    }
  }

  private ambientFx(view: WorldView, dt: number) {
    this.smokeT += dt;
    if (this.smokeT < 0.028) return;
    this.smokeT = 0;
    for (const j of view.jets) {
      if (j.mode === 'catapult') { this.fx.steam(j.rpos); this.fx.steam(j.rpos); }
      if (j.mode === 'deck' && Math.random() < 0.12) this.fx.steam(j.rpos);
      if (j.mode !== 'air') continue;
      if (j.hp < 60) this.fx.damageSmoke(v.set(0, 0.2, 6).applyQuaternion(j.rquat).add(j.rpos), j.vel, j.hp < 32);
      if (Math.abs(j.g) > 7.2) for (const s of [-1, 1]) this.fx.vapour(v.set(s * (1.8 + Math.random() * 2.4), 0.5, 0.5 + Math.random() * 2).applyQuaternion(j.rquat).add(j.rpos), j.vel);
    }
  }

  /** Chase or cockpit camera, spectating after a loss, and shake from speed, G and blasts. */
  private chase(view: WorldView, me: JetState, dt: number) {
    const cam = this.stage.camera;
    if (me.mode === 'dead') {
      this.deadFor += dt;
      if (this.deadFor < 2.8) {
        // Hold on the fireball for a moment.
        cam.position.lerp(v.copy(this.wreck).add(up.set(30, Math.max(14, 24 - this.wreck.y * 0.1), 46)), 1 - Math.exp(-1.6 * dt));
        cam.up.set(0, 1, 0);
        cam.lookAt(this.wreck);
        this.follow = me.id;
        return;
      }
      const f0 = view.jets[this.follow];
      if (f0.mode === 'dead') {
        const next = view.jets.find((j) => j.team === me.team && j.mode !== 'dead') ?? view.jets.find((j) => j.mode !== 'dead');
        if (next) { this.follow = next.id; this.camQ.copy(next.rquat); }
      }
    } else { this.follow = me.id; this.deadFor = 0; }
    const j = view.jets[this.follow];
    if (j.mode === 'dead') return;

    const speed = j.vel.length(), first = this.camMode === 1;
    this.shake = Math.max(0, this.shake - dt * 2.6);
    const g = Math.abs(j.g), tremble = (j.mode === 'catapult' ? 0.5 : 0) + (j.stalled && j.mode === 'air' ? 0.35 : 0) + smoothstep(5.5, 10, g) * 0.3 + (j.abOn ? 0.07 : 0) + this.shake;
    const n = (k: number) => Math.sin(this.time * (31 + k * 13.7) + k * 4) * Math.sin(this.time * (17 + k * 7.3) + k);
    this.camQ.slerp(j.rquat, first ? 1 : 1 - Math.exp(-7.5 * dt));
    if (first) {
      v.set(0, 1.3, -4.3).applyQuaternion(j.rquat).add(j.rpos);
      cam.position.copy(v);
      cam.quaternion.copy(j.rquat);
      if (this.input.lookBack) cam.quaternion.multiply(q.setFromAxisAngle(up.set(0, 1, 0), Math.PI));
    } else {
      const back = this.input.lookBack ? -1 : 1, deck = j.mode === 'deck';
      v.set(deck ? Math.sin(this.time * 0.15) * 3 : 0, deck ? 2.7 : 4.2, (deck ? 19 : 19.5 + clamp(speed / 340, 0, 1) * 3 + (j.abOn ? 1.6 : 0)) * back).applyQuaternion(this.camQ).add(j.rpos);
      if (v.y < 2.5) v.y = 2.5;
      cam.position.copy(v);
      f.set(0, 0, -1).applyQuaternion(j.rquat);
      up.set(0, 1, 0).applyQuaternion(this.camQ);
      cam.up.copy(up);
      cam.lookAt(v.copy(j.rpos).addScaledVector(f, 140 * back).addScaledVector(up, deck ? 2 : 9));
    }
    // Target lock: lean the view towards the target, but keep the aircraft in the picture.
    const tgt = this.input.touch.padlock && j === me && j.mode === 'air' && !this.input.lookBack ? view.jets[j.target] : undefined;
    let lean = 0;
    if (tgt && tgt.mode === 'air') {
      up.set(0, 1, 0).applyQuaternion(cam.quaternion);
      f.set(0, 0, 1).applyQuaternion(cam.quaternion);
      v.subVectors(cam.position, tgt.rpos).normalize(); // cameras look down -Z
      q.setFromUnitVectors(f, v).multiply(cam.quaternion);
      lean = Math.min(0.42, cam.quaternion.angleTo(q) * 0.5);
    }
    this.lean = damp(this.lean, lean, 4, dt);
    if (tgt && tgt.mode === 'air') cam.quaternion.rotateTowards(q, this.lean);
    cam.position.add(v.set(n(1), n(2), n(3)).multiplyScalar(tremble * (first ? 0.05 : 0.22)));
    cam.quaternion.multiply(q.set(n(4) * tremble * 0.005, n(5) * tremble * 0.005, n(6) * tremble * 0.008, 1).normalize());
    const fov = (first ? 68 : 60) + clamp((speed - 90) / 250, 0, 1) * 11 + (j.abOn ? 3 : 0);
    cam.fov = damp(cam.fov, fov, 3, dt);
    cam.updateProjectionMatrix();
    if (g > 9 && j === me && Math.random() < 0.2) this.input.rumble(0.25, 0.2, 80);
    this.camP.copy(cam.position);
  }

  /** Slow move along the ready squad while the player plans the launch. */
  private lobbyCam() {
    const cam = this.stage.camera, t = this.settings.team, a = Math.sin(this.time * 0.07);
    lanePose(t, 0, 0, 0, this.camP, q);
    v.set(20 - a * 7, 1.6 + (a + 1) * 1.6, -27 - a * 9).applyQuaternion(q).add(this.camP);
    cam.position.copy(v);
    cam.up.set(0, 1, 0);
    // Aim off-centre so the aircraft sit beside the board, not behind it.
    const side = innerWidth > 1000 || (innerWidth > 640 && innerWidth > innerHeight * 1.5) ? 15 : 0;
    cam.lookAt(f.set(-9 + side, 1.4, 6).applyQuaternion(q).add(this.camP));
    if (cam.fov !== 48) { cam.fov = 48; cam.updateProjectionMatrix(); }
  }

  private launchBeeps(view: WorldView, me: JetState) {
    if (me.mode !== 'deck') return;
    const t = Math.ceil(5 + (view.match.doctrine[me.team] === 'staggered' && me.slot % 2 ? 7 : 0) - view.match.roundTime);
    if (t !== this.beepAt && t >= 0 && t <= 3) this.audio.beep(t === 0);
    this.beepAt = t;
  }

  private sound(view: WorldView, me: JetState) {
    const j = view.jets[this.follow], own = j === me, live = j.mode !== 'dead' && view.match.phase !== 'matchEnd';
    this.audio.flight({
      on: live, throttle: j.throttle, ab: j.abOn, speed: j.vel.length(), g: j.g, stalled: own && j.stalled && j.mode === 'air',
      lock: own ? j.lock : 0, threat: own ? j.threat : -1, time: this.time, pullUp: own && this.pullUp(j, view.match.roundTime),
    });
    let near: JetState | null = null, d = 1e9;
    for (const o of view.jets) if (o !== j && o.mode === 'air') { const x = o.rpos.distanceTo(this.camP); if (x < d) { d = x; near = o; } }
    if (near) {
      v.subVectors(near.rpos, this.camP).normalize();
      const closing = -v.dot(up.subVectors(near.vel, j.vel));
      this.audio.pass(d, f.set(1, 0, 0).applyQuaternion(this.stage.camera.quaternion).dot(v), closing);
    } else this.audio.pass(1e6, 0, 0);
  }
}
