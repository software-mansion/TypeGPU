import { describe, expect, vi } from 'vitest';
import { tgpu, d } from 'typegpu';
import { snip, makeResolvable, makeDereferenceable, wgsir } from 'typegpu/~internal';
import { it } from 'typegpu-testing-utility';

describe('makeDereferenceable', () => {
  it('should be resolved once and cached', () => {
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

            return ctx.gen.declareGlobalVar({
              scope: 'uniform',
              nameHint: 'intensity',
              dataType: d.f32,
              init: undefined,
              group: [wgsir.groupKind, 0],
              binding: 0,
            });
          },
        },
      ),
      {
        codegenMode: {
          getBaseSnippet(trackingProxy) {
            return snip(trackingProxy, d.f32, 'uniform');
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
        return vec4f(0f, (intensity + 1f), 0f, 1f);
      }

      fn fn2() -> vec4f {
        return vec4f((intensity + 2f), 0f, 0f, 1f);
      }"
    `);
  });
});
