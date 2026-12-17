import { it } from 'typegpu-testing-utility';
import { describe, expect } from 'vitest';
import { d, tgpu, unstable_linker } from '../../src/index.js';
import type { ResolvableObject } from '../../src/types.ts';

/**
 * Describes each item in a request of its own, so that items after the first reach the shared
 * utility as a cache hit (which replays the binding uses recorded when it was generated).
 */
function linkedCatchall(items: ResolvableObject[]) {
  const linker = unstable_linker();
  const roots = items.flatMap((item) => linker.describe([item]).roots);
  return linker.output(roots).catchall;
}

describe('bindingUseProbe', () => {
  it('replays stage-less uses when a utility first used by a vertex shader is reused by a regular function', ({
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

    const { catchall } = tgpu.resolveWithContext([main, helper]);
    const linked = linkedCatchall([main, helper]);

    expect(catchall?.[1].layout.entries).toStrictEqual({ 0: { uniform: d.f32 } });
    expect(linked?.[1].layout.entries).toStrictEqual({ 0: { uniform: d.f32 } });
  });

  it('assigns the vertex stage when the cached utility is replayed inside a vertex shader', ({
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

    const { catchall } = tgpu.resolveWithContext([helper, main]);
    const linked = linkedCatchall([helper, main]);
    expect(catchall?.[1].layout.entries).toStrictEqual({ 0: { uniform: d.f32 } });
    expect(linked?.[1].layout.entries).toStrictEqual({ 0: { uniform: d.f32 } });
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

    const { catchall } = tgpu.resolveWithContext([main, main]);
    const linked = linkedCatchall([main, main]);
    expect(catchall?.[1].layout.entries).toStrictEqual({
      0: { uniform: d.f32, visibility: ['vertex'] },
    });
    expect(linked?.[1].layout.entries).toStrictEqual({
      0: { uniform: d.f32, visibility: ['vertex'] },
    });
  });
});
