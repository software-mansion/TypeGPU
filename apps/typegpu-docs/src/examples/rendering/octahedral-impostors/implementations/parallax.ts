import { d, std } from 'typegpu';
import { Frame, impostorLayout, modelRadius, sampleNormal } from '../impostor.ts';

const steps = 16;
const thickness = (4 * modelRadius) / steps;

const gapAt = (frame: d.InferGPU<typeof Frame>, height: number) => {
  'use gpu';
  const surface = std.textureSampleLevel(
    impostorLayout.$.heightAtlas,
    impostorLayout.$.sampler,
    frame.uv + frame.uvSlope * height,
    frame.layer,
    frame.level,
  ).r;
  return height - surface;
};

export const sampleParallaxFrame = (frame: d.InferGPU<typeof Frame>) => {
  'use gpu';
  let above = d.f32(modelRadius);
  let aboveGap = gapAt(frame, above);
  for (let step = 1; step <= steps; step++) {
    const height = std.mix(modelRadius, -modelRadius, d.f32(step) / steps);
    const gap = gapAt(frame, height);
    // Deeper crossings pass behind a silhouette this frame cannot see around
    if (aboveGap >= 0 && gap <= 0 && gap > -thickness) {
      const hit = std.mix(above, height, aboveGap / std.max(aboveGap - gap, 1e-4));
      return sampleNormal(frame, frame.uv + frame.uvSlope * hit);
    }

    above = height;
    aboveGap = gap;
  }
  return d.vec4f();
};
