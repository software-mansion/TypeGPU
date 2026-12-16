import { it } from 'typegpu-testing-utility';
import { describe, expect } from 'vitest';
import { d, tgpu } from '../../src/index.js';
describe('binding visibility', () => {
  it('includes stage-less uses when a utility first used by a vertex shader is reused by a regular function', ({
    root,
  }) => {
    const scale = root.createUniform(d.f32);

    const util = tgpu.fn(
      [],
      d.f32,
    )(() => {
      'use gpu';
      return scale.$ * 2;
    });

    const main = tgpu.vertexFn({ out: { pos: d.builtin.position } })(() => {
      'use gpu';
      return { pos: d.vec4f(util(), 0, 0, 1) };
    });

    const helper = tgpu.fn(
      [],
      d.f32,
    )(() => {
      'use gpu';
      return util() + 1;
    });

    const names = tgpu['~unstable'].namespace();
    const { catchall } = tgpu.resolveWithContext([main, helper], { names });

    expect(tgpu.resolveWithContext([util], { names }).catchall?.[1].layout.entries).toStrictEqual({
      0: { uniform: d.f32 },
    });
    expect(tgpu.resolveWithContext([main], { names }).catchall?.[1].layout.entries).toStrictEqual({
      0: { uniform: d.f32, visibility: ['vertex'] },
    });
    expect(tgpu.resolveWithContext([helper], { names }).catchall?.[1].layout.entries).toStrictEqual(
      { 0: { uniform: d.f32 } },
    );

    expect(catchall?.[1].layout.entries).toStrictEqual({ 0: { uniform: d.f32 } });
  });

  it('assigns the vertex stage when the cached utility is reached inside a vertex shader', ({
    root,
  }) => {
    const scale = root.createUniform(d.f32);

    const util = tgpu.fn(
      [],
      d.f32,
    )(() => {
      'use gpu';
      return scale.$ * 2;
    });

    const helper = tgpu.fn(
      [],
      d.f32,
    )(() => {
      'use gpu';
      return util() + 1;
    });

    const main = tgpu.vertexFn({ out: { pos: d.builtin.position } })(() => {
      'use gpu';
      return { pos: d.vec4f(util(), 0, 0, 1) };
    });

    const names = tgpu['~unstable'].namespace();
    const { catchall } = tgpu.resolveWithContext([helper, main], { names });

    expect(tgpu.resolveWithContext([util], { names }).catchall?.[1].layout.entries).toStrictEqual({
      0: { uniform: d.f32 },
    });
    expect(tgpu.resolveWithContext([helper], { names }).catchall?.[1].layout.entries).toStrictEqual(
      { 0: { uniform: d.f32 } },
    );
    expect(tgpu.resolveWithContext([main], { names }).catchall?.[1].layout.entries).toStrictEqual({
      0: { uniform: d.f32, visibility: ['vertex'] },
    });
    expect(catchall?.[1].layout.entries).toStrictEqual({ 0: { uniform: d.f32 } });
  });

  it('only gives the binding vertex visibility when nothing outside a stage uses it', ({
    root,
  }) => {
    const scale = root.createUniform(d.f32);

    const util = tgpu.fn(
      [],
      d.f32,
    )(() => {
      'use gpu';
      return scale.$ * 2;
    });

    const main = tgpu.vertexFn({ out: { pos: d.builtin.position } })(() => {
      'use gpu';
      return { pos: d.vec4f(util(), 0, 0, 1) };
    });

    const names = tgpu['~unstable'].namespace();
    const { catchall } = tgpu.resolveWithContext([main, main], { names });

    expect(tgpu.resolveWithContext([util], { names }).catchall?.[1].layout.entries).toStrictEqual({
      0: { uniform: d.f32 },
    });
    expect(tgpu.resolveWithContext([main], { names }).catchall?.[1].layout.entries).toStrictEqual({
      0: { uniform: d.f32, visibility: ['vertex'] },
    });
    expect(catchall?.[1].layout.entries).toStrictEqual({
      0: { uniform: d.f32, visibility: ['vertex'] },
    });
  });
});
