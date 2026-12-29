import { ACESFilmicToneMapping, PCFShadowMap, WebGLRenderer } from 'three';

export function createRenderer(canvas: HTMLCanvasElement): WebGLRenderer {
  const r = new WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance', stencil: false });
  r.toneMapping = ACESFilmicToneMapping; // applied once, in the final grading pass
  r.shadowMap.enabled = true;
  r.shadowMap.type = PCFShadowMap;
  r.info.autoReset = false;
  return r;
}
