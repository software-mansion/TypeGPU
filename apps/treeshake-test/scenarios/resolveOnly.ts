// Only generating WGSL, no GPU resources.
import { tgpu, d, std } from 'typegpu/$built$';

const scale = tgpu.fn(
  [d.f32],
  d.f32,
)((v) => {
  'use gpu';
  return std.clamp(v * 2, 0, 1);
});

console.log(tgpu.resolve([scale]));
