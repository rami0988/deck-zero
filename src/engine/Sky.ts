import { BackSide, Mesh, PMREMGenerator, Scene, ShaderMaterial, SphereGeometry, type Texture, type WebGLRenderer } from 'three';
import { ATMOSPHERE_GLSL } from './Atmosphere';

/** Sky dome: scattering gradient, sun disc bright enough to bloom, and high cirrus. */
export class Sky {
  readonly mesh: Mesh;
  constructor() {
    this.mesh = new Mesh(new SphereGeometry(1, 48, 32), new ShaderMaterial({
      side: BackSide, depthWrite: false, depthTest: false, fog: false,
      uniforms: { disc: { value: 1 } },
      vertexShader: `varying vec3 vDir; void main(){ vDir = position;
        gl_Position = projectionMatrix * vec4(mat3(viewMatrix) * position * 5000.0, 1.0);
        gl_Position.z = gl_Position.w * 0.99999; }`, // pinned to the far plane, so the mirror camera's oblique clip never cuts it
      fragmentShader: `${ATMOSPHERE_GLSL}
        uniform float disc; varying vec3 vDir;
        float h(vec2 p){ return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5); }
        float n(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f); return mix(mix(h(i), h(i+vec2(1,0)), f.x), mix(h(i+vec2(0,1)), h(i+vec2(1,1)), f.x), f.y); }
        float fbm(vec2 p){ float a = 0.5, s = 0.0; for (int i = 0; i < 5; i++) { s += a*n(p); p = mat2(1.7,1.1,-1.1,1.7)*p; a *= 0.5; } return s; }
        void main(){
          vec3 d = normalize(vDir);
          vec3 c = atmosphere(vec3(d.x, max(d.y, 0.0), d.z));
          float mu = max(dot(d, SUN), 0.0);
          if (d.y > 0.02) {
            vec2 p = d.xz / (d.y + 0.12);
            float ci = smoothstep(0.42, 0.85, fbm(p * vec2(0.8, 2.6) + 3.0)) * smoothstep(0.02, 0.22, d.y);
            c = mix(c, vec3(0.82, 0.74, 0.70) + vec3(0.6, 0.36, 0.18) * pow(mu, 8.0), ci * 0.42);
          }
          c += vec3(1.0, 0.72, 0.42) * (pow(mu, 700.0) * 3.0 + smoothstep(0.99975, 0.99988, mu) * 55.0) * disc;
          gl_FragColor = vec4(c, 1.0);
        }`,
    }));
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -100;
  }
  /** Image-based light for the PBR materials, prefiltered from this very sky. */
  environment(renderer: WebGLRenderer): Texture {
    const mat = this.mesh.material as ShaderMaterial, s = new Scene();
    mat.uniforms.disc.value = 0; // the sun itself is a DirectionalLight; do not count it twice
    s.add(this.mesh);
    const gen = new PMREMGenerator(renderer), rt = gen.fromScene(s, 0, 0.1, 10000);
    s.remove(this.mesh);
    mat.uniforms.disc.value = 1;
    gen.dispose();
    return rt.texture;
  }
}
