import { expect } from 'vitest';
import { d, std, tgpu, unstable_linker } from 'typegpu';
import { initWithGL, glOptions, glLinkOptions } from '@typegpu/gl';
import { it } from './utils/extendedTest.ts';

// Needs the GLSL storage lowering (storage buffers read through texelFetch), not on this base
it.todo('links a GLSL function reading storage under its original identity');

it('discards the GLSL array wrapper of a failed request', () => {
  const linker = unstable_linker(glLinkOptions());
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
  const c = tgpu.fn([], d.vec4f)(() => std.textureSample(view.$, linear.$, d.vec2f(0.25)));
  const linker = unstable_linker(glLinkOptions());
  linker.describe([a]);
  linker.describe([c]);
  const together = tgpu.resolve([a, c], glOptions());
  expect(together.match(/tex_flipY\)/g)).toHaveLength(2);
  expect(linker.output([a, c]).code).toBe(together);

  // This base's GLSL pairs a texture with one sampler (what the ref's `tex_1` needs isn't here)
  expect(() => tgpu.resolve([a, b], glOptions())).toThrow(/multiple samplers/);
  expect(() => linker.describe([b])).toThrow(/multiple samplers/);
  expect(linker.records.map((r) => r.name)).not.toContain('b');
});

it('reserves names declared by a GLSL template', () => {
  const helper = tgpu
    .fn(
      [],
      d.f32,
    )(() => 1)
    .$name('helper');
  const linker = unstable_linker(glLinkOptions());
  const desc = linker.describe([], {
    template: '\nfloat helper() { return 2.0; }\nfloat caller() { return gen(); }',
    externals: { gen: helper },
  });
  expect(desc.roots[0]?.name).not.toBe('helper');
});

it('prints a function lowered for GLSL once, when two requests reach it', ({ gl }) => {
  const root = initWithGL({ gl });
  const texture = root.createTexture({ size: [2, 2], format: 'rgba8unorm' }).$usage('sampled');
  const view = texture.createView().$name('tex');
  const sampler = root.createSampler({ magFilter: 'linear' });
  // Sampling drops the sampler argument and flips the coordinates: the helper is copied
  const sampleAt = tgpu.fn([d.vec2f], d.vec4f)((uv) => std.textureSample(view.$, sampler.$, uv));
  const a = tgpu.fn([], d.vec4f)(() => sampleAt(d.vec2f(0.5)));
  const b = tgpu.fn([], d.vec4f)(() => sampleAt(d.vec2f(0.25)));
  const linker = unstable_linker(glLinkOptions());
  linker.describe([a]);
  linker.describe([b]);
  const code = linker.output([a, b]).code;
  expect(code.match(/vec4 sampleAt\(/g)).toHaveLength(1);
  expect(code).toBe(tgpu.resolve([a, b], glOptions()));
});

it('links a raw WGSL function as GLSL', () => {
  const add = tgpu.fn([d.f32, d.f32], d.f32)('(a: f32, b: f32) -> f32 { return a + b; }');
  const twice = tgpu.fn([d.f32], d.f32)((x) => add(x, x));
  const linker = unstable_linker(glLinkOptions());
  linker.describe([twice]);
  expect(linker.output([twice]).code).toBe(tgpu.resolve([twice], glOptions()));
  expect(tgpu.resolve([twice], glOptions())).toMatchInlineSnapshot(`
    "float add(float a, float b) {
      return a + b;
    }

    float twice(float x) {
      return add(x, x);
    }"
  `);
});
