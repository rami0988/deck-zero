import { HalfFloatType, LinearFilter, Matrix4, type Object3D, PerspectiveCamera, Plane, type Scene, Vector3, Vector4, WebGLRenderTarget, type WebGLRenderer } from 'three';

/**
 * Real-time planar reflection: renders the scene once more from a camera mirrored below y = 0,
 * with an oblique near plane so nothing under the surface leaks into the picture.
 */
export class PlanarReflections {
  readonly target = new WebGLRenderTarget(16, 16, { type: HalfFloatType, minFilter: LinearFilter, magFilter: LinearFilter });
  /** World position -> reflection texture coordinates. */
  readonly matrix = new Matrix4();
  hidden: Object3D[] = [];
  everyNth = 1;
  enabled = true;
  private cam = new PerspectiveCamera();
  private frame = 0;
  private plane = new Plane();
  private clip = new Vector4();
  private q = new Vector4();

  setSize(w: number, h: number) { this.target.setSize(Math.max(16, w | 0), Math.max(16, h | 0)); }

  render(renderer: WebGLRenderer, scene: Scene, camera: PerspectiveCamera) {
    if (!this.enabled) return;
    if (this.frame++ % this.everyNth) return;
    const c = this.cam;
    camera.updateMatrixWorld();
    // Mirror the camera across the water plane.
    const e = camera.matrixWorld.elements;
    const pos = new Vector3(e[12], -e[13], e[14]);
    const look = new Vector3(-e[8], e[9], -e[10]);
    const up = new Vector3(e[4], -e[5], e[6]);
    c.position.copy(pos);
    c.up.copy(up);
    c.lookAt(look.add(pos));
    c.near = camera.near;
    c.far = camera.far;
    c.updateMatrixWorld();
    c.projectionMatrix.copy(camera.projectionMatrix);
    this.matrix.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1)
      .multiply(c.projectionMatrix).multiply(c.matrixWorldInverse);

    // Oblique near-plane clipping (Lengyel).
    this.plane.set(new Vector3(0, 1, 0), 0.4).applyMatrix4(c.matrixWorldInverse);
    this.clip.set(this.plane.normal.x, this.plane.normal.y, this.plane.normal.z, this.plane.constant);
    const p = c.projectionMatrix.elements;
    this.q.set((Math.sign(this.clip.x) + p[8]) / p[0], (Math.sign(this.clip.y) + p[9]) / p[5], -1, (1 + p[10]) / p[14]);
    this.clip.multiplyScalar(2 / this.clip.dot(this.q));
    p[2] = this.clip.x; p[6] = this.clip.y; p[10] = this.clip.z + 1; p[14] = this.clip.w;
    c.projectionMatrixInverse.copy(c.projectionMatrix).invert();

    const vis = this.hidden.map((o) => o.visible);
    for (const o of this.hidden) o.visible = false;
    const old = renderer.getRenderTarget(), auto = renderer.shadowMap.autoUpdate;
    renderer.shadowMap.autoUpdate = false; // reuse this frame's shadows
    renderer.setRenderTarget(this.target);
    renderer.clear();
    renderer.render(scene, c);
    renderer.setRenderTarget(old);
    renderer.shadowMap.autoUpdate = auto;
    this.hidden.forEach((o, k) => { o.visible = vis[k]; });
  }
}
