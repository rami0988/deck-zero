import { BoxGeometry, BufferAttribute, BufferGeometry, ConeGeometry, CylinderGeometry, SphereGeometry } from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { JET_UV } from '../engine/ProceduralPBR';

type V3 = [number, number, number];

/** Skins a tube through superellipse cross-sections: [z, halfWidth, top, bottom, y, power, x?]. */
function loft(sections: number[][], n = 32): BufferGeometry {
  const pos: number[] = [], idx: number[] = [];
  for (const [z, w, t, b, y, p, x = 0] of sections) for (let k = 0; k < n; k++) {
    const a = (k / n) * Math.PI * 2, c = Math.cos(a), s = Math.sin(a), e = 2 / p;
    pos.push(x + Math.sign(c) * Math.abs(c) ** e * w, y + Math.sign(s) * Math.abs(s) ** e * (s > 0 ? t : b), z);
  }
  for (let r = 0; r < sections.length - 1; r++) for (let k = 0; k < n; k++) {
    const a = r * n + k, b = r * n + ((k + 1) % n), c = a + n, d = b + n;
    idx.push(a, b, c, b, d, c);
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** A thin lifting surface with an aerofoil section between a root and a tip chord. */
function airfoil(rootLE: V3, rootTE: V3, tipLE: V3, tipTE: V3, thickRoot: number, thickTip: number, up: V3): BufferGeometry {
  const prof = [[0, 0], [0.04, 0.42], [0.18, 0.86], [0.4, 1], [0.7, 0.6], [1, 0.04]];
  const ring = [...prof.map(([u, h]) => [u, h]), ...prof.slice(1, -1).reverse().map(([u, h]) => [u, -h])];
  const pos: number[] = [], idx: number[] = [], spans = 6, n = ring.length;
  for (let s = 0; s <= spans; s++) {
    const t = s / spans, th = (thickRoot + (thickTip - thickRoot) * t) / 2;
    for (const [u, h] of ring) for (let k = 0; k < 3; k++) {
      const le = rootLE[k] + (tipLE[k] - rootLE[k]) * t, te = rootTE[k] + (tipTE[k] - rootTE[k]) * t;
      pos.push(le + (te - le) * u + up[k] * h * th);
    }
  }
  for (let s = 0; s < spans; s++) for (let k = 0; k < n; k++) {
    const a = s * n + k, b = s * n + ((k + 1) % n), c = a + n, d = b + n;
    idx.push(a, c, b, b, c, d);
  }
  const cap = spans * n;
  for (let k = 1; k < n - 1; k++) idx.push(cap, cap + k, cap + k + 1);
  let g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  // Fix the winding for whichever side of the aircraft this is on.
  const span: V3 = [tipLE[0] - rootLE[0], tipLE[1] - rootLE[1], tipLE[2] - rootLE[2]];
  const ch: V3 = [rootTE[0] - rootLE[0], rootTE[1] - rootLE[1], rootTE[2] - rootLE[2]];
  const cx = [span[1] * ch[2] - span[2] * ch[1], span[2] * ch[0] - span[0] * ch[2], span[0] * ch[1] - span[1] * ch[0]];
  if (cx[0] * up[0] + cx[1] * up[1] + cx[2] * up[2] < 0) idx.reverse();
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

function bare(g: BufferGeometry): BufferGeometry {
  const o = g.index ? g : g;
  for (const k of Object.keys(o.attributes)) if (k !== 'position' && k !== 'normal' && k !== 'uv') o.deleteAttribute(k);
  return o;
}
function planUv(g: BufferGeometry, fin = false): BufferGeometry {
  const p = g.getAttribute('position'), uv = new Float32Array(p.count * 2), U = JET_UV;
  for (let k = 0; k < p.count; k++) {
    if (fin) { uv[k * 2] = (p.getZ(k) - U.finZ) / U.finL; uv[k * 2 + 1] = U.split + 0.004 + (Math.max(0, p.getY(k) - 0.3) / U.finH) * (1 - U.split - 0.008); }
    else { uv[k * 2] = (p.getX(k) - U.x0) / U.w; uv[k * 2 + 1] = ((p.getZ(k) - U.z0) / U.l) * U.split; }
  }
  g.setAttribute('uv', new BufferAttribute(uv, 2));
  return bare(g);
}
const merge = (l: BufferGeometry[]) => mergeGeometries(l.map((g) => (g.index ? g.toNonIndexed() : g)), false)!;
const rod = (r0: number, r1: number, len: number, x: number, y: number, z: number, seg = 14, open = false) => new CylinderGeometry(r1, r0, len, seg, 1, open).rotateX(Math.PI / 2).translate(x, y, z);

/** Twin-engine, twin-tail carrier fighter. Metres, nose along -Z. */
export function buildJetGeometry() {
  const S = [1, -1];
  const paint: BufferGeometry[] = [
    planUv(loft([
      [-9.4, 0.02, 0.02, 0.02, -0.1, 2], [-9.1, 0.12, 0.11, 0.1, -0.1, 2], [-8.3, 0.31, 0.27, 0.25, -0.07, 2], [-7.2, 0.52, 0.44, 0.4, -0.03, 2],
      [-6, 0.7, 0.6, 0.53, 0.01, 2.1], [-4.8, 0.84, 0.72, 0.62, 0.04, 2.2], [-3.6, 0.95, 0.84, 0.69, 0.07, 2.3], [-2.4, 1.16, 0.88, 0.74, 0.08, 2.5],
      [-1, 1.52, 0.85, 0.8, 0.05, 2.8], [0.8, 1.74, 0.78, 0.84, 0, 3], [2.8, 1.76, 0.7, 0.8, -0.02, 3], [4.8, 1.68, 0.62, 0.72, -0.02, 3], [6.4, 1.55, 0.56, 0.64, -0.02, 2.9], [7.5, 1.44, 0.5, 0.56, -0.02, 2.7],
    ], 40)),
    // Dorsal spine behind the canopy.
    planUv(loft([[-3.2, 0.34, 0.42, 0.1, 0.72, 2], [-1.8, 0.4, 0.4, 0.1, 0.72, 2], [1, 0.3, 0.24, 0.1, 0.66, 2], [4.5, 0.16, 0.1, 0.1, 0.55, 2]], 18)),
  ];
  const dark: BufferGeometry[] = [], metal: BufferGeometry[] = [], stores: BufferGeometry[] = [];
  for (const s of S) {
    paint.push(
      planUv(airfoil([s * 1.2, 0.14, -2.1], [s * 1.5, 0.1, 4.7], [s * 6.35, 0.02, 2.35], [s * 6.35, 0.02, 4.25], 0.34, 0.09, [0, 1, 0])),
      planUv(airfoil([s * 0.62, 0.3, -5.9], [s * 1.0, 0.14, 0.6], [s * 1.72, 0.13, -2.3], [s * 2.0, 0.12, 0.6], 0.14, 0.05, [0, 1, 0])), // strake
      planUv(airfoil([s * 1.22, 0.32, 3.5], [s * 1.3, 0.32, 7.3], [s * 2.28, 3.35, 6.2], [s * 2.28, 3.35, 7.75], 0.24, 0.07, [0.95 * s, -0.33, 0]), true),
      // Intake trunk under the strake.
      planUv(loft([[-3, 0.42, 0.44, 0.46, -0.32, 5, s * 1.28], [-1, 0.5, 0.46, 0.5, -0.32, 4.5, s * 1.24], [2, 0.44, 0.3, 0.46, -0.32, 3.5, s * 1.0], [4, 0.2, 0.1, 0.3, -0.3, 3, s * 0.8]], 24)),
      planUv(rod(0.1, 0.07, 2.3, s * 6.4, 0.02, 3, 8)), // wingtip rail
    );
    dark.push(bare(new BoxGeometry(0.7, 0.74, 0.03).translate(s * 1.28, -0.33, -3.01)));
    metal.push(bare(rod(0.66, 0.52, 1.5, s * 0.72, -0.03, 8.15, 24, true)), bare(rod(0.47, 0.6, 1.42, s * 0.72, -0.03, 8.12, 24, true).scale(1, 1, 1)));
    dark.push(bare(rod(0.55, 0.55, 0.04, s * 0.72, -0.03, 7.5, 20)));
    for (const x of [6.62, 4.6]) {
      const y = x > 6 ? 0.02 : -0.52, z = x > 6 ? 2.5 : 1.6;
      stores.push(bare(rod(0.095, 0.095, 2.6, s * x, y, z, 10)), bare(new ConeGeometry(0.095, 0.45, 10).rotateX(-Math.PI / 2).translate(s * x, y, z - 1.52)));
      for (const r of [0, Math.PI / 2]) stores.push(bare(new BoxGeometry(0.66, 0.02, 0.34).rotateZ(r + 0.78).translate(s * x, y, z + 1.05)), bare(new BoxGeometry(0.42, 0.02, 0.22).rotateZ(r + 0.78).translate(s * x, y, z - 0.6)));
      if (x < 6) paint.push(planUv(new BoxGeometry(0.08, 0.42, 1.3).translate(s * x, -0.22, 1.9)));
    }
  }
  metal.push(bare(rod(0.045, 0.02, 1, 0, -0.1, -9.8, 8)));
  const stab = (s: number) => planUv(airfoil([s * 1.35, -0.06, 5.6], [s * 1.35, -0.06, 8.3], [s * 3.95, -0.12, 7.6], [s * 3.95, -0.12, 8.75], 0.16, 0.05, [0, 1, 0]));
  const canopy = new SphereGeometry(1, 28, 18, 0, Math.PI * 2, 0, Math.PI * 0.62).scale(0.5, 0.74, 1.95).translate(0, 0.52, -4.75);
  const pilot = merge([bare(new SphereGeometry(0.17, 12, 10).translate(0, 0.98, -4.6)), bare(new BoxGeometry(0.44, 0.5, 0.3).translate(0, 0.6, -4.5)), bare(new BoxGeometry(0.4, 0.8, 0.14).translate(0, 0.75, -4.22)), bare(new BoxGeometry(0.5, 0.24, 0.4).translate(0, 0.68, -5.6))]);
  const wheel = (x: number, y: number, z: number, r: number) => bare(new CylinderGeometry(r, r, 0.2, 16).rotateZ(Math.PI / 2).translate(x, y, z));
  const strut = (x: number, z: number) => bare(new CylinderGeometry(0.07, 0.09, 1.5, 8).translate(x, -1.25, z));
  const gear = merge([strut(0, -5.2), wheel(-0.16, -2, -5.2, 0.27), wheel(0.16, -2, -5.2, 0.27), strut(1.35, 1.6), strut(-1.35, 1.6), wheel(1.35, -1.9, 1.6, 0.38), wheel(-1.35, -1.9, 1.6, 0.38)]);
  return { paint: merge(paint), dark: merge(dark), metal: merge(metal), stores: merge(stores), stabR: stab(1), stabL: stab(-1), canopy, pilot, gear };
}

export function buildMissileGeometry(): BufferGeometry {
  const l: BufferGeometry[] = [bare(rod(0.13, 0.13, 2.7, 0, 0, 0, 10)), bare(new ConeGeometry(0.13, 0.5, 10).rotateX(-Math.PI / 2).translate(0, 0, -1.6))];
  for (const r of [0.78, 0.78 + Math.PI / 2]) l.push(bare(new BoxGeometry(0.85, 0.03, 0.4).rotateZ(r).translate(0, 0, 1.1)), bare(new BoxGeometry(0.6, 0.03, 0.25).rotateZ(r).translate(0, 0, -0.7)));
  return merge(l);
}
