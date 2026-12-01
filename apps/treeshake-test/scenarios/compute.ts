// A compute shader written in TypeScript, with buffers read back to JS.
import { tgpu, d, std } from 'typegpu/$built$';

const root = await tgpu.init();
const values = root.createMutable(d.arrayOf(d.f32, 1024));
const params = root.createUniform(d.struct({ scale: d.f32, offset: d.vec2f }));

const pipeline = root.createGuardedComputePipeline((x) => {
  'use gpu';
  const v = values.$[x];
  values.$[x] = std.clamp(v * params.$.scale + params.$.offset.x, 0, 1);
});

params.write({ scale: 2, offset: d.vec2f(1, 0) });
pipeline.dispatchThreads(1024);
console.log(await values.read());
