export type QualityName = 'ultra' | 'balanced' | 'performance';
export interface QualitySettings {
  pixelRatio: number; msaa: number; reflection: number; reflectEvery: number; reflectClouds: boolean;
  bloomScale: number; shaftSamples: number; shaftScale: number; shadow: number; clouds: number; particles: number; oceanDetail: number;
}
export const QUALITY: Record<QualityName, QualitySettings> = {
  ultra: { pixelRatio: 2, msaa: 4, reflection: 1, reflectEvery: 1, reflectClouds: true, bloomScale: 0.5, shaftSamples: 64, shaftScale: 0.5, shadow: 4096, clouds: 1, particles: 1, oceanDetail: 1 },
  balanced: { pixelRatio: 1.25, msaa: 4, reflection: 0.5, reflectEvery: 1, reflectClouds: true, bloomScale: 0.35, shaftSamples: 36, shaftScale: 0.33, shadow: 2048, clouds: 0.7, particles: 0.8, oceanDetail: 0.7 },
  performance: { pixelRatio: 0.85, msaa: 0, reflection: 0.25, reflectEvery: 2, reflectClouds: false, bloomScale: 0.2, shaftSamples: 16, shaftScale: 0.2, shadow: 1024, clouds: 0.4, particles: 0.5, oceanDetail: 0.45 },
};
