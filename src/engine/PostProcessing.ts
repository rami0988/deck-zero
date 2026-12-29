import { Data3DTexture, HalfFloatType, LinearFilter, type PerspectiveCamera, RGBAFormat, type Scene, ShaderMaterial, UnsignedByteType, Vector2, Vector3, WebGLRenderTarget, type WebGLRenderer } from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { clamp, damp, smoothstep } from '../sim/math';
import type { QualitySettings } from './Quality';
import { VolumetricLightPass } from './VolumetricLights';

/** 32-cubed colour lookup table: cool shadows, warm highlights, a gentle S-curve. */
function filmicLut(n = 32): Data3DTexture {
  const d = new Uint8Array(n * n * n * 4);
  let i = 0;
  for (let b = 0; b < n; b++) for (let g = 0; g < n; g++) for (let r = 0; r < n; r++) {
    const c = [r, g, b].map((v) => v / (n - 1));
    const l = c[0] * 0.2126 + c[1] * 0.7152 + c[2] * 0.0722;
    const sh = 1 - smoothstep(0, 0.45, l), hi = smoothstep(0.5, 1, l);
    const tint = [-0.014 * sh + 0.018 * hi, 0.004 * sh + 0.006 * hi, 0.022 * sh - 0.02 * hi];
    c.forEach((v, k) => {
      const curve = v + 0.1 * (v * v * (3 - 2 * v) - v);
      d[i++] = clamp(l + (curve - l) * 1.1 + tint[k], 0, 1) * 255;
    });
    d[i++] = 255;
  }
  const t = new Data3DTexture(d, n, n, n);
  t.format = RGBAFormat; t.type = UnsignedByteType; t.minFilter = t.magFilter = LinearFilter; t.unpackAlignment = 1; t.needsUpdate = true;
  return t;
}

const GradeShader = {
  name: 'ColorGrade',
  uniforms: { tDiffuse: { value: null }, vig: { value: 0.3 }, gload: { value: 0 }, hurt: { value: 0 }, time: { value: 0 } },
  vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse; uniform highp sampler3D lut; uniform float vig, gload, hurt, time; varying vec2 vUv;
    void main() {
      vec2 c = vUv - 0.5;
      float r2 = dot(c, c);
      // Slight lens dispersion that grows under G load.
      float ca = 0.0012 + 0.005 * gload;
      vec3 col = vec3(texture2D(tDiffuse, vUv - c * r2 * ca * 6.0).r, texture2D(tDiffuse, vUv).g, texture2D(tDiffuse, vUv + c * r2 * ca * 6.0).b);
      gl_FragColor = vec4(max(col, 0.0), 1.0);
      #include <tonemapping_fragment>
      vec3 s = pow(clamp(gl_FragColor.rgb, 0.0, 1.0), vec3(1.0 / 2.2));
      s = texture(lut, s * (31.0 / 32.0) + 0.5 / 32.0).rgb;
      s *= 1.0 - vig * smoothstep(0.12, 0.62, r2);
      // Tunnel vision and greyout in hard turns.
      float tun = smoothstep(0.55 - gload * 0.5, 0.62 - gload * 0.2, sqrt(r2) + 0.02) * gload;
      s = mix(s, vec3(dot(s, vec3(0.3, 0.6, 0.1))), gload * 0.6) * (1.0 - tun * 0.93);
      s = mix(s, vec3(0.55, 0.03, 0.02), hurt * smoothstep(0.08, 0.5, r2) * 0.75);
      s += (fract(sin(dot(gl_FragCoord.xy + time, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) * 0.014;
      gl_FragColor = vec4(s, 1.0);
    }`,
};

export class PostProcessing {
  readonly composer: EffectComposer;
  readonly shafts: VolumetricLightPass;
  private bloom: UnrealBloomPass;
  private grade: ShaderPass;
  private exposure = 1;
  private gload = 0;
  hurt = 0;
  private dir = new Vector3();

  constructor(private renderer: WebGLRenderer, scene: Scene, private camera: PerspectiveCamera) {
    this.composer = new EffectComposer(renderer, new WebGLRenderTarget(4, 4, { type: HalfFloatType }));
    this.composer.addPass(new RenderPass(scene, camera));
    this.shafts = new VolumetricLightPass(camera);
    this.composer.addPass(this.shafts);
    // Everything in the scene is HDR. Only light sources exceed 1.0, so the threshold alone makes
    // the bloom selective: burners, tracers, beacons, explosions, sun glitter.
    this.bloom = new UnrealBloomPass(new Vector2(4, 4), 0.42, 0.62, 1.15);
    this.composer.addPass(this.bloom);
    const mat = new ShaderMaterial({ ...GradeShader, uniforms: { ...GradeShader.uniforms, lut: { value: filmicLut() } } });
    this.grade = new ShaderPass(mat);
    this.composer.addPass(this.grade);
  }

  apply(q: QualitySettings) {
    this.composer.renderTarget1.samples = this.composer.renderTarget2.samples = q.msaa;
    this.composer.renderTarget1.dispose();
    this.composer.renderTarget2.dispose();
    this.shafts.scale = q.shaftScale;
    this.shafts.setSamples(q.shaftSamples);
    this.bloom.enabled = q.bloomScale > 0;
    this.bloomScale = q.bloomScale;
  }
  private bloomScale = 0.5;

  setSize(w: number, h: number, ratio: number) {
    this.composer.setPixelRatio(ratio);
    this.composer.setSize(w, h);
    this.bloom.setSize(w * ratio * this.bloomScale * 2, h * ratio * this.bloomScale * 2);
  }

  /** `g` in G units; `shade` 0..1 is how hidden the sun is by cloud or rock. */
  render(dt: number, g: number, shade: number) {
    const u = this.grade.uniforms;
    this.camera.getWorldDirection(this.dir);
    const glare = Math.pow(this.shafts.sunFacing, 10) * (1 - shade);
    const load = clamp((Math.abs(g) - 6.8) / 4.2, 0, 1);
    this.gload = damp(this.gload, load, load > this.gload ? 0.9 : 2.2, dt); // blood drains slowly, returns faster
    // The eye closes down against the sun quickly and recovers slowly.
    const goal = 1.06 - 0.42 * glare - 0.16 * this.gload;
    this.exposure = damp(this.exposure, goal, goal < this.exposure ? 3.2 : 1.1, dt);
    this.renderer.toneMappingExposure = this.exposure;
    this.hurt = Math.max(0, this.hurt - dt * 1.8);
    u.gload.value = this.gload;
    u.hurt.value = this.hurt;
    u.time.value = (u.time.value + dt * 61) % 100;
    this.composer.render(dt);
  }
}
