import { BoxGeometry, BufferAttribute, BufferGeometry, CanvasTexture, CapsuleGeometry, Color, CylinderGeometry, DoubleSide, ExtrudeGeometry, Group, InstancedMesh, Matrix4, Mesh, MeshBasicMaterial, MeshStandardMaterial, PlaneGeometry, Quaternion, Shape, SphereGeometry, SRGBColorSpace, Vector3 } from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { DECK_UV, deckTextures, hullTextures } from '../engine/ProceduralPBR';
import { DECK_Y } from '../sim/constants';
import { makeRng } from '../sim/math';
import { carrierPos, carrierYaw, DECK_OUTLINE, ISLAND_BOX, LANES } from '../sim/worldgen';
import type { Doctrine, Team } from '../sim/types';
import { launchTime } from '../sim/worldgen';
import { jetAssets } from './Jet';

let hull: MeshStandardMaterial | null = null;
const box = (w: number, h: number, l: number, x: number, y: number, z: number) => new BoxGeometry(w, h, l).translate(x, y, z);
/** Box UVs in metres so plating has the same scale everywhere. */
function metreUv(g: BufferGeometry, s = 1 / 16): BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  const p = n.getAttribute('position'), m = n.getAttribute('normal'), uv = new Float32Array(p.count * 2);
  for (let i = 0; i < p.count; i++) {
    const ax = Math.abs(m.getX(i)), ay = Math.abs(m.getY(i)), az = Math.abs(m.getZ(i));
    const [u, v] = ay > ax && ay > az ? [p.getX(i), p.getZ(i)] : ax > az ? [p.getZ(i), p.getY(i)] : [p.getX(i), p.getY(i)];
    uv[i * 2] = u * s; uv[i * 2 + 1] = -v * s;
  }
  n.setAttribute('uv', new BufferAttribute(uv, 2));
  return n;
}

export class Carrier {
  readonly root = new Group();
  private radar: Mesh;
  private laneLights: InstancedMesh;
  private laneCount = 0;
  private beacons: MeshBasicMaterial;
  private jbd: Mesh[] = [];
  private c = new Color();

  constructor(readonly team: Team, detail: number) {
    hull ??= new MeshStandardMaterial({ ...hullTextures(), roughness: 1, metalness: 1 });
    const rng = makeRng(40 + team);
    const add = (g: BufferGeometry, m: Mesh['material']) => { const x = new Mesh(g, m); x.castShadow = x.receiveShadow = true; this.root.add(x); return x; };

    // Deck slab with a painted top.
    const shape = new Shape(DECK_OUTLINE.map(([x, z]) => ({ x, y: z }) as never));
    const slab = new ExtrudeGeometry(shape, { depth: 2.4, bevelEnabled: false }).rotateX(Math.PI / 2).translate(0, DECK_Y, 0);
    const p = slab.getAttribute('position'), uv = new Float32Array(p.count * 2);
    for (let i = 0; i < p.count; i++) { uv[i * 2] = (p.getX(i) - DECK_UV.x0) / DECK_UV.w; uv[i * 2 + 1] = (p.getZ(i) - DECK_UV.z0) / DECK_UV.l; }
    const sn = slab.getAttribute('normal');
    for (let i = 0; i < p.count; i++) if (Math.abs(sn.getY(i)) < 0.5) { uv[i * 2] = (p.getX(i) + p.getZ(i)) / 16; uv[i * 2 + 1] = p.getY(i) / 16; }
    slab.setAttribute('uv', new BufferAttribute(uv, 2));
    add(slab, [new MeshStandardMaterial({ ...deckTextures(team, detail), roughness: 1, metalness: 1 }), hull]);

    // Hull: flared bow, slab sides, sponsons under the angled deck.
    const ribs: [number, number, number, number][] = [ // z, half-width at waterline, at deck, keel lean
      [-163, 0.4, 13, 8], [-150, 3, 16, 5], [-125, 9, 19, 2], [-90, 15.5, 21, 0], [-40, 19, 23, 0], [60, 19.5, 24, 0], [130, 18.5, 24, 0], [160, 16, 23, 0],
    ];
    const pos: number[] = [], idx: number[] = [], rows = 7, ring = rows * 2;
    for (const [z, w, d, lean] of ribs) for (const s of [1, -1]) for (let r = 0; r < rows; r++) {
      const t = r / (rows - 1), y = -6 + t * (DECK_Y - 2.3 + 6), f = Math.pow(Math.max(0, (y + 1) / DECK_Y), 2.2);
      pos.push(s * (w + (d - w) * f), y, z - lean * t);
    }
    for (let k = 0; k < ribs.length - 1; k++) for (const o of [0, rows]) for (let r = 0; r < rows - 1; r++) {
      const a = k * ring + o + r, b = a + 1, c = a + ring, d = b + ring;
      if (o) idx.push(a, c, b, b, c, d); else idx.push(a, b, c, b, d, c);
    }
    const last = (ribs.length - 1) * ring;
    for (let r = 0; r < rows - 1; r++) { const a = last + r, b = a + rows; idx.push(a, a + 1, b, a + 1, b + 1, b); }
    for (let r = 0; r < rows - 1; r++) { const a = r, b = a + rows; idx.push(a, b, a + 1, a + 1, b, b + 1); }
    const hg = new BufferGeometry(); hg.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3)); hg.setIndex(idx); hg.computeVertexNormals();
    const hm = hull.clone(); hm.side = DoubleSide;
    add(metreUv(hg), hm);

    // Superstructure and everything bolted to the ship.
    const B = ISLAND_BOX, cx = (B.x0 + B.x1) / 2, Y = DECK_Y;
    const parts = [
      box(11, 11, 46, cx, Y + 5.5, 48), box(12, 4.4, 32, cx - 0.4, Y + 13, 46), box(10.4, 3.6, 24, cx - 0.3, Y + 16.8, 44), box(7, 5, 13, cx, Y + 21, 48),
      box(14, 0.5, 34, cx - 0.8, Y + 11, 46), box(13, 0.4, 26, cx - 0.5, Y + 15.2, 44), box(1.6, 17, 1.6, cx, Y + 32, 48), box(9, 0.5, 0.5, cx, Y + 34, 48), box(6, 0.4, 0.4, cx, Y + 38, 48),
      box(4, 6, 5, cx + 1, Y + 14, 67), box(2.2, 9, 2.2, cx + 1, Y + 20, 67),
      // sponsons and galleries
      box(26, 5, 118, -36, Y - 4.8, 8), box(13, 4.5, 90, 30, Y - 4.6, 20), box(10, 4, 30, 29, Y - 4.4, 120), box(8, 4, 26, -29, Y - 4.4, 130),
      ...[-140, -110, -85].flatMap((z) => [box(2, 1.6, 14, 20 + (z + 140) * 0.06, Y - 2.6, z), box(2, 1.6, 14, -21, Y - 2.6, z)]),
      // aircraft elevators, slightly proud of the hull
      box(5, 1.2, 18, 40.5, Y - 0.62, -30), box(5, 1.2, 18, 41.5, Y - 0.62, 100),
      ...Array.from({ length: 9 }, (_, k) => new CylinderGeometry(0.06, 0.12, 9 + rng() * 6, 5).translate(cx - 5 + rng() * 10, Y + 25, 34 + rng() * 26)),
      // hatches, lockers, ladders and cable runs on every face of the superstructure
      ...Array.from({ length: 90 }, () => {
        const lvl = [[Y + 1, 9, 11, 46, 48], [Y + 11.4, 3, 12, 32, 46], [Y + 15.6, 2.2, 10.4, 24, 44]][(rng() * 3) | 0], side = rng() < 0.7, s = rng() < 0.5 ? -1 : 1;
        const w = 0.5 + rng() * 1.7, h = rng() < 0.3 ? lvl[1] * 0.8 : 0.5 + rng() * 1.8, y = lvl[0] + h / 2 + rng() * Math.max(0, lvl[1] - h);
        return side ? box(0.5, h, w, cx + (s * lvl[2]) / 2, y, lvl[4] + (rng() - 0.5) * lvl[3] * 0.92) : box(w, h, 0.5, cx + (rng() - 0.5) * lvl[2] * 0.9, y, lvl[4] + (s * lvl[3]) / 2);
      }),
      // walkway rails
      ...[[Y + 12.3, 14, 34, 46, -0.8], [Y + 16.4, 13, 26, 44, -0.5]].flatMap(([y, w, l, z, o]) => [-1, 1].flatMap((s) => [box(0.07, 0.07, l, cx + o + (s * w) / 2, y, z), box(w, 0.07, 0.07, cx + o, y, z + (s * l) / 2)])),
    ].map((g) => metreUv(g));
    for (const [x, y, z, r] of [[cx + 3, Y + 20.6, 36, 1.7], [cx - 3, Y + 20.6, 37, 1.3], [cx, Y + 25, 53, 1.5], [cx, Y + 41, 48, 0.9]]) parts.push(metreUv(new SphereGeometry(r, 16, 12).translate(x, y, z)));
    // Close-in weapon mounts.
    for (const [x, z] of [[37, -52], [-47, -58], [32, 158], [-29, 158]]) parts.push(metreUv(new CylinderGeometry(1.1, 1.4, 2.4, 12).translate(x, Y - 1, z)), metreUv(new CylinderGeometry(0.22, 0.22, 3, 8).rotateX(1.4).translate(x, Y + 0.7, z - 1.6)));
    for (const g of parts) if (!g.getAttribute('normal')) g.computeVertexNormals();
    add(mergeGeometries(parts, false)!, hull);

    this.radar = add(metreUv(mergeGeometries([box(8, 2.6, 0.4, 0, 0, 0), box(0.5, 3, 0.5, 0, -1.4, 0.4)], false)!), hull);
    this.radar.position.set(cx, Y + 27, 41);

    // Lit bridge windows and hull numbers.
    const glass = new MeshStandardMaterial({ color: 0x0a1014, roughness: 0.08, metalness: 0.7, emissive: new Color(1, 0.62, 0.28), emissiveIntensity: 0.55 });
    const win: BufferGeometry[] = [];
    for (let k = 0; k < 13; k++) { win.push(box(0.12, 1.3, 1.9, cx - 6.46, Y + 13.6, 32 + k * 2.4), box(0.12, 1.3, 1.9, cx + 5.66, Y + 13.6, 32 + k * 2.4)); if (k < 9) win.push(box(0.12, 1.2, 1.9, cx - 5.56, Y + 17.4, 34 + k * 2.4)); }
    for (let k = 0; k < 5; k++) { win.push(box(1.7, 1.3, 0.12, cx - 4.8 + k * 2.2, Y + 13.6, 29.94), box(1.5, 1.2, 0.12, cx - 4.2 + k * 1.95, Y + 17.4, 31.94)); }
    add(mergeGeometries(win, false)!, glass);
    const cv = document.createElement('canvas'); cv.width = 256; cv.height = 256;
    const x2 = cv.getContext('2d')!; x2.fillStyle = '#e4e6e3'; x2.font = '800 230px "Saira Extra Condensed", sans-serif'; x2.textAlign = 'center'; x2.fillText(team ? '86' : '47', 128, 210);
    const nt = new CanvasTexture(cv); nt.colorSpace = SRGBColorSpace;
    const nm = new MeshStandardMaterial({ map: nt, transparent: true, roughness: 0.7, polygonOffset: true, polygonOffsetFactor: -2 });
    for (const s of [-1, 1]) { const m = new Mesh(new PlaneGeometry(9, 9), nm); m.position.set(cx + s * 5.56, Y + 5.8, 58); m.rotation.y = (s * Math.PI) / 2; this.root.add(m); }

    // Jet blast deflectors behind each catapult.
    const jm = new MeshStandardMaterial({ color: 0x5b5f63, roughness: 0.6, metalness: 0.5 });
    for (const l of LANES) {
      const g = new Mesh(box(10, 0.25, 4.4, 0, 0, -2.2), jm);
      g.position.set(l.x + Math.sin(l.yaw) * 17, Y + 0.05, l.z + Math.cos(l.yaw) * 17); g.rotation.order = 'YXZ'; g.rotation.y = l.yaw; g.castShadow = true;
      this.root.add(g); this.jbd.push(g);
    }

    /* ---- Instanced deck dressing ---- */
    const M = new Matrix4(), q = new Quaternion(), up = new Vector3(0, 1, 0), one = new Vector3(1, 1, 1), v = new Vector3();
    const inst = (g: BufferGeometry, m: Mesh['material'], items: { x: number; y: number; z: number; r?: number; c?: Color }[], shadow = true) => {
      const im = new InstancedMesh(g, m, items.length);
      items.forEach((it, k) => { im.setMatrixAt(k, M.compose(v.set(it.x, it.y, it.z), q.setFromAxisAngle(up, it.r ?? 0), one)); if (it.c) im.setColorAt(k, it.c); });
      im.castShadow = im.receiveShadow = shadow; im.frustumCulled = false; this.root.add(im); return im;
    };
    // Parked air wing: real jet geometry, instanced.
    const a = jetAssets();
    const spots = [[29, 92, -1.0], [28, 106, -1.0], [28, 120, -1.0], [27, 134, -1.0], [26, 148, -1.0], [30, -38, 2.4], [31, -22, 2.4]].map(([x, z, r]) => ({ x, y: Y + 2.3, z, r }));
    for (const [g, m] of [[a.geo.paint, a.paint[team]], [a.geo.stabL, a.paint[team]], [a.geo.stabR, a.paint[team]], [a.geo.metal, a.metal], [a.geo.canopy, a.glass], [a.geo.gear, a.gear], [a.geo.stores, a.stores]] as const) inst(g, m, spots);
    // Deck crew in their jersey colours, and tow tractors.
    const jersey = [0xe8b417, 0x2f8f46, 0x6c3fa0, 0xb8261f, 0x2758a8, 0xdddddd];
    const crew = Array.from({ length: 34 }, (_, k) => { const l = LANES[k % 4], near = k < 20; return { x: near ? l.x + (rng() < 0.5 ? -1 : 1) * (10.2 + rng() * 2) : 14 + rng() * 9, y: Y + 0.9, z: near ? l.z - 6 + rng() * 18 : 20 + rng() * 130, c: new Color(jersey[(rng() * 6) | 0]) }; });
    inst(mergeGeometries([new CapsuleGeometry(0.24, 0.42, 3, 8).translate(0, 0.32, 0), new CapsuleGeometry(0.075, 0.45, 2, 6).rotateZ(0.5).translate(0.3, 0.38, 0), new CapsuleGeometry(0.075, 0.45, 2, 6).rotateZ(-0.35).translate(-0.29, 0.34, 0), new SphereGeometry(0.17, 10, 8).translate(0, 0.86, 0)], false)!, new MeshStandardMaterial({ roughness: 0.85 }), crew);
    inst(mergeGeometries([new CapsuleGeometry(0.1, 0.62, 2, 6).translate(0.13, -0.48, 0), new CapsuleGeometry(0.1, 0.62, 2, 6).translate(-0.13, -0.48, 0), new SphereGeometry(0.1, 8, 6).translate(0, 0.84, 0.11)], false)!, new MeshStandardMaterial({ color: 0x22262c, roughness: 0.9 }), crew.map(({ x, y, z }) => ({ x, y, z })));
    inst(mergeGeometries([box(1.7, 0.9, 3.2, 0, 0.75, 0), box(1.5, 0.6, 1, 0, 1.4, 0.8)], false)!, new MeshStandardMaterial({ color: 0xd9a21c, roughness: 0.55 }), Array.from({ length: 8 }, (_, k) => ({ x: 17 + rng() * 5, y: Y, z: 8 + k * 17, r: rng() * 6 })));

    // Deck-edge and catapult lights: HDR colours, so they bloom.
    this.beacons = new MeshBasicMaterial({ color: 0xffffff, fog: false });
    const edge: { x: number; y: number; z: number; c: Color }[] = [];
    DECK_OUTLINE.forEach(([x, z], k) => {
      const [x1, z1] = DECK_OUTLINE[(k + 1) % DECK_OUTLINE.length], n = Math.max(1, Math.round(Math.hypot(x1 - x, z1 - z) / 9));
      for (let t = 0; t < n; t++) edge.push({ x: x + ((x1 - x) * t) / n, y: Y + 0.25, z: z + ((z1 - z) * t) / n, c: team ? new Color(6, 1.1, 0.5) : new Color(0.5, 2.2, 7) });
    });
    for (const [x, y, z] of [[cx, Y + 42.4, 48], [cx - 4.4, Y + 34.4, 48], [cx + 4.4, Y + 34.4, 48]]) edge.push({ x, y, z, c: new Color(10, 0.7, 0.4) });
    inst(new SphereGeometry(0.24, 8, 6), this.beacons, edge, false);
    const lane = LANES.flatMap((l) => Array.from({ length: 24 }, (_, k) => k).flatMap((k) => [-1, 1].map((s) => {
      const d = (k * l.len) / 24; return { x: l.x - Math.sin(l.yaw) * d + Math.cos(l.yaw) * s * 8.2, y: Y + 0.16, z: l.z - Math.cos(l.yaw) * d - Math.sin(l.yaw) * s * 8.2, c: new Color(1, 1, 1) };
    })));
    this.laneCount = 48;
    this.laneLights = inst(new SphereGeometry(0.17, 6, 5), this.beacons, lane, false);
    this.root.rotation.y = carrierYaw(team);
  }

  /** `busy[slot]` is true while an aircraft is still on that catapult. */
  update(time: number, roundTime: number, doctrine: Doctrine, busy: boolean[]) {
    carrierPos(this.team, roundTime, this.root.position);
    this.radar.rotation.y = time * 1.3;
    for (let s = 0; s < LANES.length; s++) {
      const go = roundTime >= launchTime(s, doctrine);
      const tilt = busy[s] ? -0.95 : 0;
      this.jbd[s].rotation.x += (tilt * -1 - this.jbd[s].rotation.x) * 0.06;
      // Lights chase towards the bow: amber while holding, green when cleared.
      for (let k = 0; k < this.laneCount; k++) {
        const w = 0.25 + 5 * Math.pow(Math.max(0, Math.cos((k >> 1) * 0.42 - time * 7)), 8);
        if (!busy[s]) this.c.setRGB(0.5, 0.5, 0.45); else if (go) this.c.setRGB(0.15 * w, 1.6 * w, 0.4 * w); else this.c.setRGB(1.5 * w, 0.75 * w, 0.06 * w);
        this.laneLights.setColorAt(s * this.laneCount + k, this.c);
      }
    }
    this.laneLights.instanceColor!.needsUpdate = true;
  }
}
