import { d, tgpu } from 'typegpu';
import { hello } from './math.tsf';
import { shade, label, attenuate } from './view.tsfx';

export { label };
export const wgsl = tgpu.resolve(
  [tgpu.fn([], d.i32)(hello), tgpu.fn([d.vec3f, d.mat3x3f], d.f32)(shade), attenuate],
  { names: 'strict' },
);
