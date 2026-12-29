import { BufferAttribute, BufferGeometry, Color, Group, Mesh, MeshStandardMaterial, Vector3 } from 'three';
import { fbm2, smoothstep } from '../sim/math';
import { islandHeight, ISLANDS } from '../sim/worldgen';

/** Sea stacks, meshed from the same height function the collisions use. */
export function buildIslands(): Group {
  const g = new Group();
  const mat = new MeshStandardMaterial({ vertexColors: true, roughness: 0.94, metalness: 0 });
  // World-space rock detail in the shader, so cliffs never stretch.
  mat.onBeforeCompile = (s) => {
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vWp;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvWp = (modelMatrix * vec4(position, 1.0)).xyz;');
    s.fragmentShader = s.fragmentShader.replace('#include <common>', `#include <common>
      varying vec3 vWp;
      float h3(vec3 p){ p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
      float n3(vec3 x){ vec3 i = floor(x), f = fract(x); f = f*f*(3.0-2.0*f);
        return mix(mix(mix(h3(i), h3(i+vec3(1,0,0)), f.x), mix(h3(i+vec3(0,1,0)), h3(i+vec3(1,1,0)), f.x), f.y), mix(mix(h3(i+vec3(0,0,1)), h3(i+vec3(1,0,1)), f.x), mix(h3(i+vec3(0,1,1)), h3(i+vec3(1,1,1)), f.x), f.y), f.z); }
      float rock(vec3 p){ return n3(p * vec3(0.09, 0.22, 0.09)) * 0.55 + n3(p * vec3(0.27, 0.8, 0.27)) * 0.3 + n3(p * 1.1) * 0.15; }`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        float rk = rock(vWp); diffuseColor.rgb *= 0.55 + 0.9 * rk;
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.035, 0.04, 0.035), smoothstep(9.0, 1.0, vWp.y) * 0.8);`)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(roughnessFactor, 0.35, smoothstep(7.0, 0.5, vWp.y));')
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        { vec3 dx = dFdx(vWp), dy = dFdy(vWp); float e = 1.0 - smoothstep(600.0, 3200.0, length(vWp - cameraPosition));
          float hx = dFdx(rk), hy = dFdy(rk); vec3 wn = normalize(cross(dx, dy)); vec3 r1 = cross(dy, wn), r2 = cross(wn, dx); float dt = dot(dx, r1);
          vec3 grad = (hx * r1 + hy * r2) * sign(dt) / max(abs(dt), 1e-4);
          normal = normalize(normal - (viewMatrix * vec4(clamp(grad * 2.6, -0.8, 0.8), 0.0)).xyz * e); }`);
  };
  const rock = new Color(0.33, 0.27, 0.21), pale = new Color(0.52, 0.44, 0.34), grass = new Color(0.115, 0.165, 0.055), c = new Color(), n = new Vector3();
  for (const i of ISLANDS) {
    const spokes = Math.round(Math.min(230, 70 + i.r * 0.4)), rings = Math.round(Math.min(84, 30 + i.r * 0.12));
    const pos: number[] = [], col: number[] = [], idx: number[] = [];
    for (let r = 0; r <= rings; r++) for (let s = 0; s < spokes; s++) {
      const a = (s / spokes) * Math.PI * 2, d = Math.pow(r / rings, 0.85) * i.r * 1.24;
      const x = i.x + Math.cos(a) * d, z = i.z + Math.sin(a) * d;
      pos.push(x, islandHeight(i, x, z), z);
    }
    for (let r = 0; r < rings; r++) for (let s = 0; s < spokes; s++) {
      const a = r * spokes + s, b = r * spokes + ((s + 1) % spokes), e = a + spokes, f = b + spokes;
      idx.push(a, b, e, b, f, e);
    }
    const geo = new BufferGeometry();
    geo.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
    geo.setIndex(idx);
    // Normals come from the height function itself, so there is no seam or pinch at the summit.
    const nrm = new Float32Array(pos.length), E = 3;
    for (let k = 0; k < pos.length; k += 3) {
      const x = pos[k], z = pos[k + 2];
      n.set(islandHeight(i, x - E, z) - islandHeight(i, x + E, z), 2 * E, islandHeight(i, x, z - E) - islandHeight(i, x, z + E)).normalize().toArray(nrm, k);
    }
    geo.setAttribute('normal', new BufferAttribute(nrm, 3));
    const na = geo.getAttribute('normal');
    for (let k = 0; k < na.count; k++) {
      n.fromBufferAttribute(na as BufferAttribute, k);
      const x = pos[k * 3], y = pos[k * 3 + 1], z = pos[k * 3 + 2];
      c.copy(rock).lerp(pale, smoothstep(0.35, 0.7, fbm2(y / 17 + i.seed, (x + z) / 90, 3)));
      c.lerp(grass, smoothstep(0.62, 0.86, n.y + (fbm2(x / 30, z / 30, 3) - 0.5) * 0.3) * smoothstep(25, 60, y));
      col.push(c.r, c.g, c.b);
    }
    geo.setAttribute('color', new BufferAttribute(new Float32Array(col), 3));
    const m = new Mesh(geo, mat);
    m.castShadow = m.receiveShadow = true;
    g.add(m);
  }
  return g;
}
