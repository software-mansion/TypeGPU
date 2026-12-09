import { describe, expect } from 'vitest';
import { tgpu, d } from 'typegpu';
import { glOptions } from '@typegpu/gl';
import { it } from './utils/extendedTest.ts';

describe('extern functions in GLSL', () => {
  it('emits calls, but no definition', () => {
    const hostLoad = tgpu.fn([d.vec2i], d.vec4u).extern('hostLoad');

    const load = tgpu.fn(
      [d.vec2i],
      d.vec4u,
    )((input) => {
      'use gpu';
      return hostLoad(input);
    });

    expect(tgpu.resolve([load], glOptions())).toMatchInlineSnapshot(`
      "uvec4 load(ivec2 input_1) {
        return hostLoad(input_1);
      }"
    `);
  });

  it('throws when the name is a reserved GLSL keyword', () => {
    const hostFn = tgpu.fn([], d.f32).extern('input');

    const main = () => {
      'use gpu';
      return hostFn();
    };

    expect(() => tgpu.resolve([main], glOptions())).toThrow(
      "Cannot use 'input' as the name of an extern function, the identifier is already taken.",
    );
  });
});
