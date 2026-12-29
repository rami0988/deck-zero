import { Color, FogExp2, ShaderChunk, Vector3 } from 'three';

/** Late-afternoon sun, side-on to both carriers so neither team launches into the glare. */
export const SUN_DIR = new Vector3(0.88, 0.235, -0.34).normalize();
export const FOG_DENSITY = 0.000105;
const n = (v: number) => v.toFixed(6);

/**
 * One analytic sky used by the sky dome, the ocean, the clouds and the fog of every built-in
 * material. Because they share it, distant objects dissolve into exactly the sky behind them.
 */
export const ATMOSPHERE_GLSL = /* glsl */ `
#ifndef ATMOS
#define ATMOS
const vec3 SUN = vec3(${n(SUN_DIR.x)}, ${n(SUN_DIR.y)}, ${n(SUN_DIR.z)});
vec3 atmosphere(vec3 d) {
  float y = max(d.y, 0.0);
  float mu = max(dot(d, SUN), 0.0);
  float low = exp(-y * 4.2);
  vec3 col = mix(vec3(0.035, 0.115, 0.32), vec3(0.40, 0.52, 0.64), pow(1.0 - y, 3.6));
  col = mix(col, vec3(0.86, 0.60, 0.40), low * (0.16 + 0.55 * pow(mu, 3.0)) * exp(-y * 5.0));
  col += vec3(1.0, 0.56, 0.26) * pow(mu, 9.0) * 0.30 * low;
  col += vec3(1.0, 0.78, 0.50) * pow(mu, 90.0) * 0.55;
  return col;
}
/* Exponential fog that thins out with height, coloured by the sky in the same direction. */
vec3 aerial(vec3 col, vec3 toPoint, float camY, float density) {
  float dist = length(toPoint);
  vec3 d = toPoint / max(dist, 0.001);
  float h0 = abs(camY), h1 = abs(camY + toPoint.y);
  float thin = 0.5 * (exp(-h0 / 1500.0) + exp(-h1 / 1500.0));
  float od = density * dist * mix(0.22, 1.0, thin);
  float f = 1.0 - exp(-od * od * 1.1 - od * 0.32);
  return mix(col, atmosphere(normalize(vec3(d.x, max(d.y, 0.0) * 0.6 + 0.012, d.z))), clamp(f, 0.0, 1.0));
}
#endif
`;

/** Replaces Three's flat fog with the scattering model above, for all standard materials. */
export function installAerialFog(): FogExp2 {
  ShaderChunk.fog_pars_vertex = '#ifdef USE_FOG\nvarying vec3 vFogView;\n#endif';
  ShaderChunk.fog_vertex = '#ifdef USE_FOG\nvFogView = mvPosition.xyz;\n#endif';
  ShaderChunk.fog_pars_fragment = `#ifdef USE_FOG\nuniform vec3 fogColor;\nuniform float fogDensity;\nvarying vec3 vFogView;\n${ATMOSPHERE_GLSL}\n#endif`;
  ShaderChunk.fog_fragment = `#ifdef USE_FOG
    gl_FragColor.rgb = aerial(gl_FragColor.rgb, transpose(mat3(viewMatrix)) * vFogView, cameraPosition.y, fogDensity);
  #endif`;
  return new FogExp2(new Color(0.6, 0.65, 0.7), FOG_DENSITY);
}
