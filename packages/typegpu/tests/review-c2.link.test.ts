import { expect } from 'vitest';
import { d, tgpu, unstable_linker } from 'typegpu';
import { it } from 'typegpu-testing-utility';
import { ResolutionCtxImpl } from '../src/resolutionCtx.ts';
import { bindingUseProbe } from '../src/core/resolve/effects.ts';

it('describe snapshots visibility even when its groups are first read after a later request', ({
  root,
}) => {
  const value = root.createUniform(d.f32);
  const vertex = tgpu.vertexFn({ out: { pos: d.builtin.position } })(() => ({
    pos: d.vec4f(value.$),
  }));
  const fragment = tgpu.fragmentFn({ out: d.vec4f })(() => d.vec4f(value.$));
  const linker = unstable_linker();
  const first = linker.describe([vertex]);
  const later = linker.describe([fragment]);
  expect(later.catchall?.[1].layout.entries['0']?.visibility).toEqual(['vertex', 'fragment']);
  expect(first.catchall?.[1].layout.entries['0']?.visibility).toEqual(['vertex']);
  expect(first.usedBindGroupLayouts[0]).toBe(first.catchall?.[1].layout);
});

it('a groupsPer item conflict identifies the layout that can be pinned', ({ root }) => {
  const value = root.createUniform(d.f32);
  const layout = tgpu.bindGroupLayout({ x: { uniform: d.f32 } }).$name('manual');
  const fixed = tgpu.fn([], d.f32)(() => value.$);
  const manual = tgpu.fn([], d.f32)(() => layout.$.x);
  const both = tgpu.fn([], d.f32)(() => fixed() + manual());
  const linker = unstable_linker({ groupsPer: 'item' });
  linker.describe([fixed]);
  linker.describe([manual]);
  expect(() => linker.describe([both])).toThrow(
    /manual.*Pin the layout.*catch-all group cannot be pinned/,
  );
});

it('replaying a fixed binding records a single use per stage', ({ root }) => {
  const value = root.createUniform(d.f32);
  const ctx = new ResolutionCtxImpl();
  for (const stage of ['vertex', 'vertex', 'fragment'] as const) {
    ctx.withShaderStage(stage, () => {
      ctx.resolve(value);
      ctx.resolve(value);
    });
  }
  expect([...ctx.rootEffects.get(bindingUseProbe)].map((use) => use.entryStage)).toEqual([
    'vertex',
    'fragment',
  ]);
});
