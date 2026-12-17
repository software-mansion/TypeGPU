import { d, tgpu } from 'typegpu';
import { helloGpu } from './math.tsf';
import { shade, label, attenuate, shaderLine } from './view.tsfx';

export { label, shaderLine };
export const wgsl = tgpu.resolve(
  [tgpu.fn([], d.i32)(helloGpu), tgpu.fn([d.vec3f, d.mat3x3f], d.f32)(shade), attenuate],
  { names: 'strict' },
);
