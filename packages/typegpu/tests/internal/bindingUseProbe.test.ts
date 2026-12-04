import { it } from 'typegpu-testing-utility';
import { describe, expect } from 'vitest';
import { d, tgpu } from '../../src/index.js';
import { bindingUseProbe } from '../../src/core/resolve/bindingUse.ts';
import type { Namespace } from '../../src/core/resolve/namespace.ts';
import { getName } from '../../src/shared/meta.ts';
import { $internal } from '../../src/shared/symbols.ts';

/**
 * Lists the binding uses recorded in each cached instance of `item`,
 * which is exactly what gets replayed when the item is a cache hit.
 */
function cachedBindingUses(names: Namespace, item: object) {
  const instances = names[$internal].resolvedInstances.get(item) ?? [];
  return instances.map((instance) =>
    [...(instance.result.probes?.get(bindingUseProbe) ?? [])].map(
      (use) => `${getName(use.binding.resource)} @ ${use.entryStage}`,
    ),
  );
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

    const names = tgpu['~unstable'].namespace();
    const { catchall } = tgpu.resolveWithContext([main, helper], { names });

    expect(cachedBindingUses(names, util)).toMatchInlineSnapshot(`
      [
        [
          "scale @ none",
        ],
      ]
    `);
    expect(cachedBindingUses(names, main)).toMatchInlineSnapshot(`
      [
        [
          "scale @ vertex",
        ],
      ]
    `);
    expect(cachedBindingUses(names, helper)).toMatchInlineSnapshot(`
      [
        [
          "scale @ none",
        ],
      ]
    `);

    expect(catchall?.[1].layout.entries).toStrictEqual({ 0: { uniform: d.f32 } });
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

    const names = tgpu['~unstable'].namespace();
    const { catchall } = tgpu.resolveWithContext([helper, main], { names });

    expect(cachedBindingUses(names, util)).toMatchInlineSnapshot(`
      [
        [
          "scale @ none",
        ],
      ]
    `);
    expect(cachedBindingUses(names, helper)).toMatchInlineSnapshot(`
      [
        [
          "scale @ none",
        ],
      ]
    `);
    expect(cachedBindingUses(names, main)).toMatchInlineSnapshot(`
      [
        [
          "scale @ vertex",
        ],
      ]
    `);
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

    expect(cachedBindingUses(names, util)).toMatchInlineSnapshot(`
      [
        [
          "scale @ none",
        ],
      ]
    `);
    expect(cachedBindingUses(names, main)).toMatchInlineSnapshot(`
      [
        [
          "scale @ vertex",
        ],
      ]
    `);
    expect(catchall?.[1].layout.entries).toStrictEqual({
      0: { uniform: d.f32, visibility: ['vertex'] },
    });
  });

  it('replays the uses of each slot-dependent instance when reused under different slot values', ({
    root,
  }) => {
    const first = root.createUniform(d.f32).$name('first');
    const second = root.createUniform(d.f32).$name('second');
    const valueSlot = tgpu.slot(first);

    const read = tgpu.fn(
      [],
      d.f32,
    )(() => {
      'use gpu';
      return valueSlot.$ * 2;
    });
    const readFirst = read.with(valueSlot, first);
    const readSecond = read.with(valueSlot, second);

    // Instantiates both versions of `read` outside of any stage
    const helper = tgpu.fn(
      [],
      d.f32,
    )(() => {
      'use gpu';
      return readFirst() + readSecond();
    });

    // Reuses both instances, which should have their uses replayed within the vertex stage
    const main = tgpu.vertexFn({ out: { pos: d.builtin.position } })(() => {
      'use gpu';
      return { pos: d.vec4f(readFirst(), readSecond(), 0, 1) };
    });

    const names = tgpu['~unstable'].namespace();
    const { catchall } = tgpu.resolveWithContext([helper, main], { names });

    expect(cachedBindingUses(names, read)).toMatchInlineSnapshot(`
      [
        [
          "first @ none",
        ],
        [
          "second @ none",
        ],
      ]
    `);
    expect(cachedBindingUses(names, main)).toMatchInlineSnapshot(`
      [
        [
          "first @ vertex",
          "second @ vertex",
        ],
      ]
    `);
    expect(catchall?.[1].layout.entries).toStrictEqual({
      0: { uniform: d.f32 },
      1: { uniform: d.f32 },
    });
  });

  it('gives each slot-dependent instance vertex visibility when only used in a vertex shader', ({
    root,
  }) => {
    const first = root.createUniform(d.f32).$name('first');
    const second = root.createUniform(d.f32).$name('second');
    const valueSlot = tgpu.slot(first);

    const read = tgpu.fn(
      [],
      d.f32,
    )(() => {
      'use gpu';
      return valueSlot.$ * 2;
    });
    const readFirst = read.with(valueSlot, first);
    const readSecond = read.with(valueSlot, second);

    const main = tgpu.vertexFn({ out: { pos: d.builtin.position } })(() => {
      'use gpu';
      return { pos: d.vec4f(readFirst(), readSecond(), readFirst(), 1) };
    });

    const names = tgpu['~unstable'].namespace();
    const { catchall } = tgpu.resolveWithContext([main], { names });

    expect(cachedBindingUses(names, read)).toHaveLength(2);
    expect(catchall?.[1].layout.entries).toStrictEqual({
      0: { uniform: d.f32, visibility: ['vertex'] },
      1: { uniform: d.f32, visibility: ['vertex'] },
    });
  });
});
