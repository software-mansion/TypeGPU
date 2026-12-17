import { describe, expect, vi } from 'vitest';
import { tgpu, d } from 'typegpu';
import { makeResolvable, makeDereferenceable } from 'typegpu/~internal';
import { it } from 'typegpu-testing-utility';
import { resourceNode } from '../src/tgsl/gen/resources.ts';

describe('makeDereferenceable', () => {
  it('should be resolved once and cached', ({ root }) => {
    const source = root.createUniform(d.f32).$name('intensity');
    const spy = vi.fn();

    const intensity = makeDereferenceable(
      makeResolvable(
        {},
        {
          asString() {
            return 'intensity';
          },
          resolve(ctx) {
            spy();
            return ctx.resolve(source);
          },
        },
      ),
      {
        codegenMode: {
          getBaseSnippet() {
            return resourceNode(this);
          },
        },
        normalMode: {
          get(): number {
            throw new Error(`Cannot be used in JS.`);
          },
        },
      },
    );

    function fn1() {
      'use gpu';
      return d.vec4f(0, intensity.$ + 1, 0, 1);
    }

    function fn2() {
      'use gpu';
      return d.vec4f(intensity.$ + 2, 0, 0, 1);
    }

    const resolved = tgpu.resolve([fn1, fn2]);

    expect(spy).toHaveBeenCalledOnce();

    expect(resolved).toMatchInlineSnapshot(`
      "@group(0) @binding(0) var<uniform> intensity: f32;

      fn fn1() -> vec4f {
        return vec4f(0f, intensity + 1f, 0f, 1f);
      }

      fn fn2() -> vec4f {
        return vec4f(intensity + 2f, 0f, 0f, 1f);
      }"
    `);
  });
});
