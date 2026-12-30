export type QualityName = 'ultra' | 'balanced' | 'low';
export interface QualitySettings {
  /** Upper limit on rendered pixels per CSS pixel. */
  pixelRatio: number; msaa: number;
  /** Planar reflection size against the screen. 0 turns the pass off and the sea mirrors only the sky. */
  reflection: number; reflectEvery: number; reflectClouds: boolean;
  bloomScale: number;
  /** Light-shaft samples. 0 turns the pass off. */
  shaftSamples: number; shaftScale: number;
  shadow: number; clouds: number; particles: number; oceanDetail: number;
}
const DESKTOP: Record<QualityName, QualitySettings> = {
  ultra: { pixelRatio: 2, msaa: 4, reflection: 1, reflectEvery: 1, reflectClouds: true, bloomScale: 0.5, shaftSamples: 64, shaftScale: 0.5, shadow: 4096, clouds: 1, particles: 1, oceanDetail: 1 },
  balanced: { pixelRatio: 1.25, msaa: 4, reflection: 0.5, reflectEvery: 1, reflectClouds: true, bloomScale: 0.35, shaftSamples: 36, shaftScale: 0.33, shadow: 2048, clouds: 0.7, particles: 0.8, oceanDetail: 0.7 },
  low: { pixelRatio: 0.85, msaa: 0, reflection: 0.25, reflectEvery: 2, reflectClouds: false, bloomScale: 0.2, shaftSamples: 16, shaftScale: 0.2, shadow: 1024, clouds: 0.4, particles: 0.5, oceanDetail: 0.45 },
};
/** Phone GPUs choke on fill rate and extra passes, not triangles, so those go first. */
const MOBILE: Record<QualityName, QualitySettings> = {
  ultra: { pixelRatio: 1.5, msaa: 4, reflection: 0.5, reflectEvery: 1, reflectClouds: true, bloomScale: 0.35, shaftSamples: 32, shaftScale: 0.33, shadow: 2048, clouds: 0.7, particles: 0.8, oceanDetail: 0.7 },
  balanced: { pixelRatio: 1.5, msaa: 2, reflection: 0.25, reflectEvery: 2, reflectClouds: false, bloomScale: 0.2, shaftSamples: 14, shaftScale: 0.2, shadow: 1024, clouds: 0.4, particles: 0.5, oceanDetail: 0.5 },
  low: { pixelRatio: 1, msaa: 0, reflection: 0, reflectEvery: 1, reflectClouds: false, bloomScale: 0.15, shaftSamples: 0, shaftScale: 0.1, shadow: 1024, clouds: 0.25, particles: 0.3, oceanDetail: 0.4 },
};
export const qualityFor = (name: QualityName, mobile: boolean) => (mobile ? MOBILE : DESKTOP)[name];
