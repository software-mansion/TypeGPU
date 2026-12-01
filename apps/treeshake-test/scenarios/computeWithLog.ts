// Same as `compute`, but the shader calls console.log.
import { tgpu, d, std } from 'typegpu/$built$';

const root = await tgpu.init();
const values = root.createMutable(d.arrayOf(d.f32, 1024));

const pipeline = root.createGuardedComputePipeline((x) => {
  'use gpu';
  const v = values.$[x];
  console.log('value', v);
  values.$[x] = std.clamp(v, 0, 1);
});

pipeline.dispatchThreads(1024);
console.log(await values.read());
