import { DirectionalLight, HemisphereLight, PerspectiveCamera, Scene, Vector3, type WebGLRenderer } from 'three';
import { cloudBlocks, terrainBlocks } from '../sim/worldgen';
import { damp } from '../sim/math';
import type { Team } from '../sim/types';
import { Carrier } from '../entities/Carrier';
import { installAerialFog, SUN_DIR } from './Atmosphere';
import { Clouds } from './Clouds';
import { buildIslands } from './Islands';
import { Ocean } from './Ocean';
import { PlanarReflections } from './PlanarReflections';
import { PostProcessing } from './PostProcessing';
import { qualityFor, type QualitySettings } from './Quality';
import { createRenderer } from './Renderer';
import { Sky } from './Sky';

/** Owns the static world, the lights and the frame's render order. */
export class GameScene {
  readonly renderer: WebGLRenderer;
  readonly scene = new Scene();
  readonly camera = new PerspectiveCamera(62, 1, 1, 60000);
  readonly carriers: Carrier[];
  readonly post: PostProcessing;
  private reflections = new PlanarReflections();
  private ocean: Ocean;
  private clouds: Clouds;
  private sun = new DirectionalLight(0xffd2a0, 3.6);
  private shade = 0;
  private shadeGoal = 0;
  private shadeT = 0;
  private quality: QualitySettings = qualityFor('balanced', false);
  private far = new Vector3();

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = createRenderer(canvas);
    const s = this.scene;
    s.fog = installAerialFog();
    const sky = new Sky();
    s.environment = sky.environment(this.renderer);
    s.environmentIntensity = 0.85;
    s.add(sky.mesh, new HemisphereLight(0x9fbbe0, 0x1c3a44, 0.35));
    this.sun.castShadow = true;
    this.sun.shadow.bias = -0.0006;
    this.sun.shadow.normalBias = 0.05;
    s.add(this.sun, this.sun.target);
    s.add(buildIslands());
    this.carriers = ([0, 1] as Team[]).map((t) => new Carrier(t, 1));
    for (const c of this.carriers) s.add(c.root);
    this.ocean = new Ocean(this.reflections);
    this.clouds = new Clouds();
    s.add(this.ocean.mesh, this.ocean.foam, this.clouds.mesh);
    this.post = new PostProcessing(this.renderer, s, this.camera);
  }

  setQuality(q: QualitySettings) {
    this.quality = q;
    this.post.apply(q);
    this.ocean.setDetail(q.oceanDetail);
    this.clouds.setDensity(q.clouds);
    this.reflections.enabled = q.reflection > 0;
    this.ocean.setMirror(this.reflections.enabled);
    this.reflections.everyNth = q.reflectEvery;
    this.reflections.hidden = [this.ocean.mesh, this.ocean.foam, ...(q.reflectClouds ? [] : [this.clouds.mesh])];
    this.sun.shadow.mapSize.setScalar(q.shadow);
    this.sun.shadow.map?.dispose();
    this.sun.shadow.map = null;
    this.resize();
  }
  resize() {
    const w = window.innerWidth, h = window.innerHeight, q = this.quality;
    const ratio = Math.min(q.pixelRatio, window.devicePixelRatio * (q.pixelRatio < 1 ? q.pixelRatio : 1));
    this.renderer.setPixelRatio(ratio);
    this.renderer.setSize(w, h);
    this.post.setSize(w, h, ratio);
    this.reflections.setSize(w * ratio * q.reflection, h * ratio * q.reflection);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  render(dt: number, time: number, roundTime: number, focus: Vector3, g: number) {
    const cam = this.camera.position;
    // Shadows: wide enough for a whole deck near a ship, tight around the aircraft elsewhere.
    const near = this.carriers.some((c) => c.root.position.distanceTo(focus) < 700);
    const size = near ? 200 : 26, sc = this.sun.shadow.camera;
    if (sc.right !== size) { sc.left = sc.bottom = -size; sc.right = sc.top = size; sc.near = 10; sc.far = 1600; sc.updateProjectionMatrix(); }
    this.sun.target.position.copy(focus);
    this.sun.position.copy(focus).addScaledVector(SUN_DIR, 700);

    this.shadeT -= dt;
    if (this.shadeT <= 0) {
      this.shadeT = 0.2;
      this.far.copy(cam).addScaledVector(SUN_DIR, 7000);
      this.shadeGoal = terrainBlocks(cam, this.far) ? 1 : cloudBlocks(cam, this.far) ? 0.7 : 0;
    }
    this.shade = damp(this.shade, this.shadeGoal, 4, dt);

    this.ocean.update(time, roundTime, cam);
    this.clouds.update(cam);
    this.renderer.info.reset();
    this.reflections.render(this.renderer, this.scene, this.camera);
    this.post.render(dt, g, this.shade);
  }
}
