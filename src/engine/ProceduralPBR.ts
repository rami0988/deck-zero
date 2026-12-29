import { CanvasTexture, ClampToEdgeWrapping, NoColorSpace, RepeatWrapping, SRGBColorSpace, type Texture } from 'three';
import { fbm2, makeRng } from '../sim/math';
import { LANES } from '../sim/worldgen';

type Ctx = CanvasRenderingContext2D;
export interface PBRMaps { map: Texture; normalMap: Texture; roughnessMap: Texture; metalnessMap: Texture }

function canvas(w: number, h: number): [HTMLCanvasElement, Ctx] {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return [c, c.getContext('2d', { willReadFrequently: true })!];
}
function texture(c: HTMLCanvasElement, srgb: boolean, repeat = false): Texture {
  const t = new CanvasTexture(c);
  t.flipY = false;
  t.colorSpace = srgb ? SRGBColorSpace : NoColorSpace;
  t.wrapS = t.wrapT = repeat ? RepeatWrapping : ClampToEdgeWrapping;
  t.anisotropy = 8;
  return t;
}

/** Tileable value noise, 0..1. */
function tileNoise(size: number, cells: number, seed: number): Float32Array {
  const rng = makeRng(seed), g = Float32Array.from({ length: cells * cells }, rng);
  const out = new Float32Array(size * size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const fx = (x / size) * cells, fy = (y / size) * cells;
    const x0 = fx | 0, y0 = fy | 0;
    let u = fx - x0, v = fy - y0;
    u = u * u * (3 - 2 * u); v = v * v * (3 - 2 * v);
    const x1 = (x0 + 1) % cells, y1 = (y0 + 1) % cells;
    const a = g[y0 * cells + x0], b = g[y0 * cells + x1], c = g[y1 * cells + x0], d = g[y1 * cells + x1];
    out[y * size + x] = (a + (b - a) * u) * (1 - v) + (c + (d - c) * u) * v;
  }
  return out;
}
function tileFbm(size: number, cells: number, oct: number, seed: number): Float32Array {
  const out = new Float32Array(size * size);
  let amp = 0.5, sum = 0;
  for (let o = 0; o < oct; o++, amp *= 0.5, cells *= 2) {
    const n = tileNoise(size, Math.min(cells, size), seed + o * 13);
    for (let i = 0; i < out.length; i++) out[i] += n[i] * amp;
    sum += amp;
  }
  for (let i = 0; i < out.length; i++) out[i] /= sum;
  return out;
}

/** Turns a greyscale height canvas into a tangent-space normal map. */
function normalFromHeight(src: HTMLCanvasElement, strength: number, wrap = false): HTMLCanvasElement {
  const { width: w, height: h } = src;
  const s = src.getContext('2d')!.getImageData(0, 0, w, h).data;
  const [c, ctx] = canvas(w, h);
  const img = ctx.createImageData(w, h);
  const at = (x: number, y: number) => {
    if (wrap) { x = (x + w) % w; y = (y + h) % h; } else { x = Math.min(w - 1, Math.max(0, x)); y = Math.min(h - 1, Math.max(0, y)); }
    return s[(y * w + x) * 4] / 255;
  };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const nx = (at(x - 1, y) - at(x + 1, y)) * strength, ny = (at(x, y - 1) - at(x, y + 1)) * strength;
    const l = 1 / Math.sqrt(nx * nx + ny * ny + 1), k = (y * w + x) * 4;
    img.data[k] = (nx * l * 0.5 + 0.5) * 255;
    img.data[k + 1] = (ny * l * 0.5 + 0.5) * 255;
    img.data[k + 2] = (l * 0.5 + 0.5) * 255;
    img.data[k + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

/** Multiplies grain into a canvas so flat fills read as painted metal or asphalt. */
function grain(ctx: Ctx, amount: number, cells: number, seed: number, streak = 1) {
  const { width: w, height: h } = ctx.canvas;
  const n = tileFbm(512, cells, 5, seed), img = ctx.getImageData(0, 0, w, h), d = img.data;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const k = (y * w + x) * 4;
    const v = 1 + (n[((((y / streak) | 0) & 511) << 9) + (x & 511)] - 0.5) * amount;
    d[k] *= v; d[k + 1] *= v; d[k + 2] *= v;
  }
  ctx.putImageData(img, 0, 0);
}

/* ------------------------------------------------------------------ Fighter ------------------------------------------------------------------ */
/** Atlas layout: top 75 % is the planform (x -7..7 m, z -9.5..9.5 m); below it the tail fins. */
export const JET_UV = { x0: -7, w: 14, z0: -9.5, l: 19, split: 0.75, finZ: 3, finL: 6, finH: 3.6 };

export function jetTextures(team: 0 | 1, size = 2048): PBRMaps {
  const [ac, a] = canvas(size, size), [hc, h] = canvas(size, size), [rc, r] = canvas(size, size);
  const px = size / JET_UV.w, pz = (size * JET_UV.split) / JET_UV.l;
  const X = (x: number) => (x - JET_UV.x0) * px, Z = (z: number) => (z - JET_UV.z0) * pz;
  const rng = makeRng(77);
  const accent = team === 0 ? '#1f5fae' : '#b3261c';
  const dark = team === 0 ? '#5d6874' : '#66615c';
  const base = team === 0 ? '#8b98a5' : '#9a958d';

  a.fillStyle = base; a.fillRect(0, 0, size, size);
  h.fillStyle = '#808080'; h.fillRect(0, 0, size, size);
  // Packed like glTF: green = roughness, blue = metalness.
  r.fillStyle = 'rgb(0,112,150)'; r.fillRect(0, 0, size, size);

  // Soft-edged two-tone camouflage.
  a.filter = `blur(${size / 170}px)`;
  a.fillStyle = dark;
  for (const [x, z, w, l, t] of [[-4.6, 1.2, 2.6, 2.2, 0.5], [4.2, 2.6, 2.4, 1.9, -0.4], [0.3, -5.2, 1.3, 2.6, 0.1], [-0.5, 3.5, 1.7, 2.4, 0.3], [2, -0.6, 1.4, 1.7, 0.7], [-3.2, 7.2, 1.6, 1.1, 0], [3.1, 7.4, 1.2, 1.2, 0]]) {
    a.beginPath(); a.ellipse(X(x), Z(z), w * px * 0.62, l * pz * 0.62, t, 0, 7); a.fill();
  }
  a.filter = 'none';

  const line = (pts: number[][], w = 1.6) => {
    for (const [c, style, lw] of [[a, 'rgba(24,28,34,.62)', w], [h, '#2a2a2a', w * 1.3], [r, 'rgb(0,190,60)', w]] as [Ctx, string, number][]) {
      c.strokeStyle = style; c.lineWidth = (lw * size) / 2048; c.beginPath();
      pts.forEach(([x, z], k) => (k ? c.lineTo(X(x), Z(z)) : c.moveTo(X(x), Z(z)))); c.stroke();
    }
  };
  const rivets = (x0: number, z0: number, x1: number, z1: number) => {
    const n = Math.floor(Math.hypot(x1 - x0, z1 - z0) / 0.13);
    for (let k = 0; k <= n; k++) {
      const x = X(x0 + ((x1 - x0) * k) / n), z = Z(z0 + ((z1 - z0) * k) / n), s = size / 1700;
      h.fillStyle = '#b4b4b4'; h.beginPath(); h.arc(x, z, s, 0, 7); h.fill();
      a.fillStyle = 'rgba(30,34,40,.33)'; a.beginPath(); a.arc(x, z, s * 0.8, 0, 7); a.fill();
    }
  };
  // Fuselage frames and stringers.
  for (let z = -8; z < 8.4; z += 0.95) { line([[-1.9, z], [1.9, z]]); rivets(-1.8, z + 0.09, 1.8, z + 0.09); }
  for (const x of [-1.2, -0.5, 0.5, 1.2]) line([[x, -6], [x, 8.6]], 1.2);
  // Wing panels, flaps and access hatches, both sides.
  for (const s of [-1, 1]) {
    for (let k = 1; k < 5; k++) { const x = 1.6 + k; line([[s * x, -1.8 + k * 0.92], [s * x, 4.6 - k * 0.08]], 1.3); rivets(s * (x + 0.08), -1.6 + k * 0.92, s * (x + 0.08), 4.4 - k * 0.08); }
    line([[s * 1.6, 0.8], [s * 6.4, 3.05]]);
    line([[s * 1.6, 3.75], [s * 6.4, 3.6]], 2.6);
    line([[s * 4, 3.65], [s * 4, 4.5]], 2.6);
    line([[s * 1.6, 7.6], [s * 3.8, 7.9]], 1.4);
    for (let k = 0; k < 9; k++) {
      const x = s * (1.8 + rng() * 3.6), z = 1.4 + rng() * 2;
      line([[x, z], [x + 0.42, z], [x + 0.42, z + 0.36], [x, z + 0.36], [x, z]], 1.1);
    }
  }
  for (let k = 0; k < 16; k++) { const x = -1.5 + rng() * 2.7, z = -5 + rng() * 12, w = 0.25 + rng() * 0.4; line([[x, z], [x + w, z], [x + w, z + w], [x, z + w], [x, z]], 1.2); }

  // Livery: leading-edge stripe, spine flash, numerals, insignia.
  a.fillStyle = accent;
  for (const s of [-1, 1]) {
    a.beginPath();
    [[4.9, 1.25], [5.7, 1.95], [5.7, 4.3], [4.9, 4.35]].forEach(([x, z], k) => (k ? a.lineTo(X(s * x), Z(z)) : a.moveTo(X(s * x), Z(z)))); a.fill();
  }
  a.beginPath(); [[-0.16, -2.4], [0.16, -2.4], [0.42, 7.4], [-0.42, 7.4]].forEach(([x, z], k) => (k ? a.lineTo(X(x), Z(z)) : a.moveTo(X(x), Z(z)))); a.fill();
  a.save(); a.translate(X(-3.1), Z(1.9)); a.fillStyle = 'rgba(28,32,38,.85)'; a.font = `800 ${1.15 * px}px "Saira Extra Condensed", sans-serif`; a.textAlign = 'center'; a.fillText(team ? '405' : '201', 0, 0); a.restore();
  a.save(); a.translate(X(3.2), Z(1.75)); a.strokeStyle = 'rgba(235,238,240,.9)'; a.fillStyle = accent; a.lineWidth = px * 0.1;
  a.beginPath(); a.arc(0, 0, px * 0.5, 0, 7); a.fill(); a.stroke();
  a.fillStyle = 'rgba(235,238,240,.95)'; a.beginPath();
  if (team === 0) { a.moveTo(0, -px * 0.3); a.lineTo(px * 0.28, px * 0.22); a.lineTo(-px * 0.28, px * 0.22); } else a.rect(-px * 0.2, -px * 0.2, px * 0.4, px * 0.4);
  a.fill(); a.restore();

  // Exhaust soot and heat-stained bare metal around the nozzles.
  const soot = a.createLinearGradient(0, Z(5.6), 0, Z(8.8)); soot.addColorStop(0, 'rgba(30,26,24,0)'); soot.addColorStop(1, 'rgba(30,26,24,.75)');
  a.fillStyle = soot; a.fillRect(X(-1.5), Z(5.6), px * 3, pz * 3.4);
  const bare = r.createLinearGradient(0, Z(6), 0, Z(8.5)); bare.addColorStop(0, 'rgba(0,80,235,0)'); bare.addColorStop(1, 'rgba(0,80,235,1)');
  r.fillStyle = bare; r.fillRect(X(-1.5), Z(6), px * 3, pz * 3);
  // Airflow streaks behind panel gaps.
  a.globalAlpha = 0.13;
  for (let k = 0; k < 260; k++) { a.fillStyle = rng() < 0.55 ? '#1b1d20' : '#dfe4e8'; a.fillRect(X(-6.5 + rng() * 13), Z(-7 + rng() * 14), 1 + rng() * 3, pz * (0.2 + rng() * 1)); }
  a.globalAlpha = 1;

  // Tail fins.
  const fy = size * JET_UV.split, fh = size - fy;
  a.fillStyle = base; a.fillRect(0, fy, size, fh); h.fillStyle = '#808080'; h.fillRect(0, fy, size, fh); r.fillStyle = 'rgb(0,112,150)'; r.fillRect(0, fy, size, fh);
  a.fillStyle = accent; a.fillRect(0, fy + fh * 0.62, size, fh * 0.38);
  a.fillStyle = '#e8ebee'; a.fillRect(0, fy + fh * 0.57, size, fh * 0.035);
  a.save(); a.translate(size * 0.33, fy + fh * 0.18); a.scale(1, -1); a.fillStyle = '#23272d'; a.font = `800 ${fh * 0.27}px "Saira Extra Condensed", sans-serif`; a.textAlign = 'center'; a.fillText(team ? 'RC' : 'BW', 0, 0); a.restore();
  for (const c of [a, h]) { c.strokeStyle = c === a ? 'rgba(24,28,34,.6)' : '#2a2a2a'; c.lineWidth = size / 900; for (let k = 1; k < 6; k++) { c.beginPath(); c.moveTo(0, fy + (fh * k) / 6); c.lineTo(size, fy + (fh * k) / 6); c.stroke(); } c.beginPath(); c.moveTo(size * 0.52, fy); c.lineTo(size * 0.6, size); c.stroke(); }

  grain(a, 0.3, 8, 5, 3);
  grain(r, 0.55, 16, 9, 4);
  const rm = texture(rc, false);
  return { map: texture(ac, true), normalMap: texture(normalFromHeight(hc, 1.5), false), roughnessMap: rm, metalnessMap: rm };
}

/* ------------------------------------------------------------------ Flight deck ------------------------------------------------------------------ */
export const DECK_UV = { x0: -56, w: 112, z0: -172, l: 344 };

export function deckTextures(team: 0 | 1, scale = 1): PBRMaps {
  const W = Math.round(1400 * scale), H = Math.round(4096 * scale);
  const [ac, a] = canvas(W, H), [hc, h] = canvas(W, H), [rc, r] = canvas(W, H);
  const px = W / DECK_UV.w, pz = H / DECK_UV.l;
  const X = (x: number) => (x - DECK_UV.x0) * px, Z = (z: number) => (z - DECK_UV.z0) * pz;
  const rng = makeRng(31);
  a.fillStyle = '#3d4145'; a.fillRect(0, 0, W, H);
  h.fillStyle = '#808080'; h.fillRect(0, 0, W, H);
  r.fillStyle = 'rgb(0,214,20)'; r.fillRect(0, 0, W, H);

  // Resurfaced patches and plate seams.
  for (let k = 0; k < 90; k++) { a.fillStyle = `rgba(${rng() < 0.5 ? '20,22,24' : '110,112,112'},${0.05 + rng() * 0.1})`; a.fillRect(X(-52 + rng() * 90), Z(-165 + rng() * 320), px * (4 + rng() * 14), pz * (4 + rng() * 22)); }
  for (const c of [a, h]) {
    c.strokeStyle = c === a ? 'rgba(15,16,18,.4)' : '#5c5c5c'; c.lineWidth = 1.4 * scale;
    for (let z = -168; z < 168; z += 12) { c.beginPath(); c.moveTo(0, Z(z)); c.lineTo(W, Z(z)); c.stroke(); }
    for (let x = -50; x < 45; x += 9) { c.beginPath(); c.moveTo(X(x), 0); c.lineTo(X(x), H); c.stroke(); }
  }
  // Tie-down points.
  for (let z = -164; z < 164; z += 4) for (let x = -50; x < 40; x += 4.5) { a.fillStyle = 'rgba(12,13,14,.5)'; a.fillRect(X(x), Z(z), 2 * scale, 2 * scale); h.fillStyle = '#404040'; h.fillRect(X(x), Z(z), 2 * scale, 2 * scale); }

  const along = (x: number, z: number, yaw: number, fn: () => void) => { for (const c of [a, r]) { c.save(); c.translate(X(x), Z(z)); c.scale(px, pz); c.rotate(-yaw); } fn(); for (const c of [a, r]) c.restore(); };
  const paint = (style: string, x: number, z: number, w: number, l: number) => { a.fillStyle = style; a.fillRect(x, z, w, l); r.fillStyle = 'rgb(0,150,10)'; r.fillRect(x, z, w, l); };

  // Angled landing area: white edges, dashed yellow centreline, arresting-wire zone.
  along(-15, 160, 0.155, () => {
    paint('#d9dad6', -11.5, -236, 0.7, 236); paint('#d9dad6', 11, -236, 0.7, 236);
    for (let k = 0; k < 19; k++) paint('#d8a92a', -0.35, -236 + k * 12.4, 0.7, 7);
    a.globalAlpha = 0.5; // rubber laid down by years of traps
    for (let k = 0; k < 150; k++) { a.fillStyle = `rgba(10,10,11,${0.12 + rng() * 0.25})`; a.fillRect((rng() < 0.5 ? -1 : 1) * (1.3 + rng() * 1.1) - 0.2, -200 + rng() * 135, 0.22 + rng() * 0.3, 10 + rng() * 40); }
    a.globalAlpha = 1;
    for (let k = 0; k < 4; k++) { a.fillStyle = '#17181a'; a.fillRect(-13, -62 - k * 13, 26, 0.28); }
  });
  // Red and white foul line.
  for (let z = -60; z < 150; z += 6) { along(20, z, 0, () => { paint(((z / 6) | 0) % 2 ? '#a8362c' : '#d9dad6', 0, 0, 0.6, 6); }); }

  // Catapult tracks, launch boxes and holdback marks.
  for (const l of LANES) along(l.x, l.z, l.yaw, () => {
    a.fillStyle = '#26282b'; a.fillRect(-0.9, -l.len, 1.8, l.len);
    r.fillStyle = 'rgb(0,95,200)'; r.fillRect(-0.28, -l.len, 0.56, l.len);
    a.fillStyle = '#8d9194'; a.fillRect(-0.28, -l.len, 0.56, l.len); a.fillStyle = '#0c0d0e'; a.fillRect(-0.09, -l.len, 0.18, l.len);
    for (const s of [-1, 1]) for (let k = 0; k < 24; k++) paint('#d8a92a', s * 7.6 - 0.2, -l.len + k * 5, 0.4, 3);
    paint('#d8a92a', -7.8, 8.5, 15.6, 0.5);
    for (let k = 0; k < 5; k++) paint('#d9dad6', -7 + k * 3.1, 9.6, 1.6, 0.6);
  });
  // Hull number at the bow, readable on approach.
  a.save(); a.translate(X(0), Z(-150)); a.scale(px, pz); a.fillStyle = 'rgba(222,223,219,.92)'; a.font = '800 21px "Saira Extra Condensed", sans-serif'; a.textAlign = 'center'; a.fillText(team ? '86' : '47', 0, 15); a.restore();
  // Oil and scorch marks.
  for (let k = 0; k < 130; k++) { const x = X(-48 + rng() * 84), z = Z(-150 + rng() * 300), s = px * (0.5 + rng() * 2.6), g = a.createRadialGradient(x, z, 0, x, z, s); g.addColorStop(0, `rgba(8,8,9,${0.15 + rng() * 0.35})`); g.addColorStop(1, 'rgba(8,8,9,0)'); a.fillStyle = g; a.fillRect(x - s, z - s, s * 2, s * 2); }
  grain(a, 0.5, 64, 3); grain(h, 0.7, 128, 4); grain(r, 0.35, 32, 6);
  const rm = texture(rc, false);
  return { map: texture(ac, true), normalMap: texture(normalFromHeight(hc, 1.1), false), roughnessMap: rm, metalnessMap: rm };
}

/* ------------------------------------------------------------------ Tiling surfaces ------------------------------------------------------------------ */
function greyCanvas(size: number, f: (i: number) => number) {
  const [c, ctx] = canvas(size, size), img = ctx.createImageData(size, size);
  for (let i = 0; i < size * size; i++) { const v = Math.max(0, Math.min(1, f(i))) * 255; img.data.set([v, v, v, 255], i * 4); }
  ctx.putImageData(img, 0, 0);
  return c;
}
/** Painted ship steel with weld seams and rust. */
export function hullTextures(): PBRMaps {
  const S = 1024, [ac, a] = canvas(S, S), [hc, h] = canvas(S, S), [rc, r] = canvas(S, S), rng = makeRng(8);
  a.fillStyle = '#737c84'; a.fillRect(0, 0, S, S); h.fillStyle = '#808080'; h.fillRect(0, 0, S, S); r.fillStyle = 'rgb(0,150,60)'; r.fillRect(0, 0, S, S);
  for (let y = 0; y < 8; y++) for (let x = 0; x < 4; x++) {
    const o = 0;
    a.fillStyle = `rgba(${rng() < 0.5 ? '0,0,0' : '255,255,255'},${rng() * 0.05})`; a.fillRect(x * 256 + o, y * 128, 256, 128);
    for (const c of [a, h]) { c.strokeStyle = c === a ? 'rgba(20,24,28,.16)' : '#969696'; c.lineWidth = 1.6; c.strokeRect(x * 256 + o, y * 128, 256, 128); }
    if (rng() < 0.6) { const X = x * 256 + rng() * 256, g = a.createLinearGradient(0, y * 128, 0, y * 128 + 190); g.addColorStop(0, 'rgba(112,58,30,.45)'); g.addColorStop(1, 'rgba(112,58,30,0)'); a.fillStyle = g; a.fillRect(X, y * 128, 3 + rng() * 9, 190); }
  }
  grain(a, 0.28, 16, 12); grain(h, 0.2, 32, 13);
  const rm = texture(rc, false, true);
  return { map: texture(ac, true, true), normalMap: texture(normalFromHeight(hc, 1.4, true), false, true), roughnessMap: rm, metalnessMap: rm };
}
/** Fine ripples for the ocean, on top of the Gerstner swell. */
export function waterNormal(size = 512) {
  const a = tileFbm(size, 7, 5, 21), b = tileFbm(size, 11, 4, 57);
  const ridge = (v: number) => 1 - Math.abs(v * 2 - 1);
  return texture(normalFromHeight(greyCanvas(size, (i) => ridge(a[i]) * 0.6 + ridge(b[i]) * 0.4), 7, true), false, true);
}
export function foamTexture(size = 512) {
  const a = tileFbm(size, 9, 5, 91), b = tileFbm(size, 23, 4, 14);
  return texture(greyCanvas(size, (i) => Math.pow(1 - Math.abs(a[i] * 2 - 1), 5) * 0.8 + Math.pow(1 - Math.abs(b[i] * 2 - 1), 7) * 0.55), false, true);
}
/** RG = two cloud noises, alpha = soft puff. */
export function puffTexture(size = 256) {
  const n = tileFbm(size, 4, 6, 33), [c, ctx] = canvas(size, size), img = ctx.createImageData(size, size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const i = y * size + x, dx = (x / size) * 2 - 1, dy = (y / size) * 2 - 1, d = Math.hypot(dx, dy);
    const v = fbm2(dx * 3.2 + 7, dy * 3.2 + 3, 5);
    const al = Math.max(0, Math.min(1, (1 - d) * 1.7 + (v - 0.55) * 2.1)) * Math.max(0, Math.min(1, (1 - d) * 5));
    img.data.set([n[i] * 255, v * 255, 0, 255], i * 4);
    img.data[i * 4 + 2] = al * al * (3 - 2 * al) * 255; // blue holds the mask: avoids premultiplied-alpha loss
  }
  ctx.putImageData(img, 0, 0);
  return texture(c, false);
}
