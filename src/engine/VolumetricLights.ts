import { AdditiveBlending, HalfFloatType, LinearFilter, type PerspectiveCamera, ShaderMaterial, Vector2, Vector3, WebGLRenderTarget, type WebGLRenderer } from 'three';
import { FullScreenQuad, Pass } from 'three/addons/postprocessing/Pass.js';
import { SUN_DIR } from './Atmosphere';

const VERT = 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';

/**
 * Volumetric light shafts. Step 1 keeps only the glare around the sun, so clouds, islands and
 * aircraft in front of it cut dark gaps. Step 2 smears that mask away from the sun twice, which
 * turns the gaps into beams. Runs at reduced resolution and is added to the HDR picture.
 */
export class VolumetricLightPass extends Pass {
  samples = 40;
  strength = 0.5;
  scale = 0.4;
  /** 0..1, how much of the sun the camera currently sees. Drives auto-exposure too. */
  sunFacing = 0;
  private a = new WebGLRenderTarget(4, 4, { type: HalfFloatType, minFilter: LinearFilter, depthBuffer: false });
  private b = this.a.clone();
  private sun = new Vector2();
  private p = new Vector3();
  private mask = new ShaderMaterial({
    uniforms: { t: { value: null }, sun: { value: this.sun }, aspect: { value: 1 } },
    vertexShader: VERT, depthTest: false, depthWrite: false,
    fragmentShader: `uniform sampler2D t; uniform vec2 sun; uniform float aspect; varying vec2 vUv;
      void main(){
        vec3 c = min(texture2D(t, vUv).rgb, vec3(40.0));
        if (!(c.r >= 0.0)) c = vec3(0.0);
        vec2 d = (vUv - sun) * vec2(aspect, 1.0);
        float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
        gl_FragColor = vec4(min(c, vec3(6.0)) * smoothstep(0.62, 1.7, l) * exp(-dot(d, d) * 9.0), 1.0);
      }`,
  });
  private blur = new ShaderMaterial({
    uniforms: { t: { value: null }, sun: { value: this.sun }, reach: { value: 0.5 }, decay: { value: 0.96 } },
    defines: { N: 40 }, vertexShader: VERT, depthTest: false, depthWrite: false,
    fragmentShader: `uniform sampler2D t; uniform vec2 sun; uniform float reach; uniform float decay; varying vec2 vUv;
      void main(){
        vec2 stepUv = (sun - vUv) * reach / float(N);
        float j = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
        vec2 uv = vUv + stepUv * j; vec3 s = vec3(0.0); float w = 1.0, tot = 0.0;
        for (int i = 0; i < N; i++) { s += texture2D(t, uv).rgb * w; tot += w; w *= decay; uv += stepUv; }
        gl_FragColor = vec4(s / tot, 1.0);
      }`,
  });
  private add = new ShaderMaterial({
    uniforms: { t: { value: null }, k: { value: 1 } }, vertexShader: VERT, blending: AdditiveBlending, transparent: true, depthTest: false, depthWrite: false,
    fragmentShader: 'uniform sampler2D t; uniform float k; varying vec2 vUv; void main(){ gl_FragColor = vec4(texture2D(t, vUv).rgb * k, 1.0); }',
  });
  private quad = new FullScreenQuad();

  constructor(private camera: PerspectiveCamera) { super(); this.needsSwap = false; }

  override setSize(w: number, h: number) {
    this.a.setSize(Math.max(2, w * this.scale | 0), Math.max(2, h * this.scale | 0));
    this.b.setSize(this.a.width, this.a.height);
    this.mask.uniforms.aspect.value = w / h;
  }
  setSamples(n: number) { this.samples = n; this.blur.defines.N = Math.max(8, n); this.blur.needsUpdate = true; }

  override render(renderer: WebGLRenderer, _write: WebGLRenderTarget, read: WebGLRenderTarget) {
    this.camera.getWorldDirection(this.p);
    const facing = this.p.dot(SUN_DIR);
    this.sunFacing = Math.max(0, facing);
    const fade = Math.max(0, Math.min(1, (facing - 0.25) / 0.4));
    if (fade <= 0 || this.samples < 8) return;
    this.p.copy(SUN_DIR).multiplyScalar(1000).add(this.camera.position).project(this.camera);
    this.sun.set(this.p.x * 0.5 + 0.5, this.p.y * 0.5 + 0.5);
    const run = (m: ShaderMaterial, src: WebGLRenderTarget, dst: WebGLRenderTarget) => {
      m.uniforms.t.value = src.texture; this.quad.material = m; renderer.setRenderTarget(dst); this.quad.render(renderer);
    };
    const auto = renderer.autoClear;
    renderer.autoClear = false;
    run(this.mask, read, this.a);
    this.blur.uniforms.reach.value = 0.85; this.blur.uniforms.decay.value = 0.965;
    run(this.blur, this.a, this.b);
    this.blur.uniforms.reach.value = 0.32; this.blur.uniforms.decay.value = 1;
    run(this.blur, this.b, this.a);
    this.add.uniforms.k.value = this.strength * fade;
    run(this.add, this.a, read);
    renderer.autoClear = auto;
  }
  override dispose() { this.a.dispose(); this.b.dispose(); this.quad.dispose(); }
}
