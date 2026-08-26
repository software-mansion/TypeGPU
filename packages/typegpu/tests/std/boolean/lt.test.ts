import { describe, expect, it } from 'vitest';
import { d, tgpu } from 'typegpu';
import {
  mat2x2f,
  vec2b,
  vec2f,
  vec2i,
  vec3b,
  vec3f,
  vec3i,
  vec4b,
  vec4f,
  vec4i,
} from 'typegpu/data';
import { lt } from 'typegpu/std';

describe('lt', () => {
  it('compares integer vectors', () => {
    expect(lt(vec2i(1, -1), vec2i(0, 0))).toStrictEqual(vec2b(false, true));
    expect(lt(vec3i(10, 20, 20), vec3i(10, 20, 30))).toStrictEqual(vec3b(false, false, true));
    expect(lt(vec4i(1, 2, 3, 4), vec4i(4, 2, 3, 1))).toStrictEqual(
      vec4b(true, false, false, false),
    );
  });

  it('compares float vectors', () => {
    expect(lt(vec2f(0.1, 1.1), vec2f(0.1, 2))).toStrictEqual(vec2b(false, true));
    expect(lt(vec3f(1.2, 2.3, 3.4), vec3f(2.3, 3.2, 3.4))).toStrictEqual(vec3b(true, true, false));
    expect(lt(vec4f(0.1, -0.2, -0.3, 0.4), vec4f(0.1, 0.2, 0.3, 0.4))).toStrictEqual(
      vec4b(false, true, true, false),
    );
  });

  it('throws on invalid arguments', () => {
    // @ts-expect-error
    expect(() => lt(vec2f(), vec3f())).toThrowErrorMatchingInlineSnapshot(
      `[Error: Unsupported signature. Expected the following kinds to be equal: 'vec2f, vec3f'.]`,
    );
    // @ts-expect-error
    expect(() => lt(vec2b(), vec2b())).toThrowErrorMatchingInlineSnapshot(
      `[Error: Unsupported signature. Expected one of 'number, vec2i, vec3i, vec4i, vec2f, vec3f, vec4f, vec2h, vec3h, vec4h, vec2u, vec3u, vec4u', got 'vec2<bool>'.]`,
    );
    // @ts-expect-error
    expect(() => lt(mat2x2f(), mat2x2f())).toThrowErrorMatchingInlineSnapshot(
      `[Error: Unsupported signature. Expected one of 'number, vec2i, vec3i, vec4i, vec2f, vec3f, vec4f, vec2h, vec3h, vec4h, vec2u, vec3u, vec4u', got 'mat2x2f'.]`,
    );
  });

  it('rejects mismatched vector schemas on CPU and GPU paths', () => {
    // @ts-expect-error mismatched vector schemas are intentionally tested
    expect(() => lt(d.vec3u(), d.vec3f())).toThrowErrorMatchingInlineSnapshot(
      `[Error: Unsupported signature. Expected the following kinds to be equal: 'vec3u, vec3f'.]`,
    );

    const f = () => {
      'use gpu';
      const x = d.vec3u();
      // @ts-expect-error mismatched vector schemas are intentionally tested
      return lt(x, d.vec3f());
    };

    expect(() => tgpu.resolve([f])).toThrowError(
      /Unsupported signature\. Expected the following kinds to be equal: 'vec3u, vec3f'\./,
    );
  });
});
