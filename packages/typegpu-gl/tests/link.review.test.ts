import { expect } from 'vitest';
import { d, std, tgpu, unstable_linker } from 'typegpu';
import { initWithGL, glOptions } from '@typegpu/gl';
import { it } from './utils/extendedTest.ts';

it('links a GLSL function reading storage under its original identity', ({ gl }) => {
  const root = initWithGL({ gl });
  const data = root.createReadonly(d.arrayOf(d.f32, 4));
  const read = tgpu.fn([], d.f32)(() => data.$[0] as number);
  const linker = unstable_linker({ target: glOptions().unstable_target });
  const desc = linker.describe([read]);
  expect(linker.output(desc.roots).code).toContain('texelFetch');
  expect.soft(linker.output([read]).code).toBe(linker.output(desc.roots).code);
  expect(linker.describe([read]).fresh).toHaveLength(0);
});

it('discards the GLSL array wrapper of a failed request', () => {
  const target = glOptions().unstable_target;
  const linker = unstable_linker({ target });
  const old = d.struct({ a: d.u32 }).$name('Cell');
  const current = d.struct({ b: d.f32 }).$name('Cell');
  const failed = tgpu.privateVar(d.arrayOf(d.arrayOf(old, 2), 2));
  const good = tgpu.privateVar(d.arrayOf(d.arrayOf(current, 2), 2));
  const unsupported = tgpu.workgroupVar(d.u32);
  expect(() => linker.describe([failed, unsupported])).toThrow(/workgroup/);
  expect(linker.records).toHaveLength(0);
  linker.describe([good]);
  expect(linker.output([good]).code).toBe(tgpu.resolve([good], glOptions()));
});

it('retains the texture flip and sampler pairing across requests', ({ gl }) => {
  const root = initWithGL({ gl });
  const texture = root.createTexture({ size: [2, 2], format: 'rgba8unorm' }).$usage('sampled');
  const view = texture.createView().$name('tex');
  const linear = root.createSampler({ magFilter: 'linear' });
  const nearest = root.createSampler({ magFilter: 'nearest' });
  const a = tgpu.fn([], d.vec4f)(() => std.textureSample(view.$, linear.$, d.vec2f(0.5)));
  const b = tgpu.fn([], d.vec4f)(() => std.textureSample(view.$, nearest.$, d.vec2f(0.5)));
  const linker = unstable_linker({ target: glOptions().unstable_target });
  linker.describe([a]);
  linker.describe([b]);
  const together = tgpu.resolve([a, b], glOptions());
  expect(together).toContain('uniform highp sampler2D tex_1;');
  expect(linker.output([a, b]).code).toBe(together);
});

it('reserves names declared by a GLSL template', () => {
  const helper = tgpu
    .fn(
      [],
      d.f32,
    )(() => 1)
    .$name('helper');
  const linker = unstable_linker({ target: glOptions().unstable_target });
  const desc = linker.describe([], {
    template: '\nfloat helper() { return 2.0; }\nfloat caller() { return gen(); }',
    externals: { gen: helper },
  });
  expect(desc.roots[0]?.name).not.toBe('helper');
});
