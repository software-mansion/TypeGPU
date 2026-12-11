import { describe, expect } from 'vitest';
import { tgpu, d } from 'typegpu';
import { glOptions } from '@typegpu/gl';
import { it } from './utils/extendedTest.ts';

describe('externalDefinitions in GLSL', () => {
  it('emits references, but no definitions', () => {
    const hostLoad = tgpu.fn(
      [d.vec2i],
      d.vec4u,
    )`(coords: vec2i) -> vec4u { return vec4u(); }`.$name('hostLoad');
    const HostParams = d.struct({ scale: d.f32 }).$name('HostParams');

    const load = tgpu.fn(
      [d.vec2i, HostParams],
      d.vec4u,
    )((input, params) => {
      'use gpu';
      return hostLoad(input) * d.u32(params.scale);
    });

    expect(tgpu.resolve([load], { ...glOptions(), externalDefinitions: [hostLoad, HostParams] }))
      .toMatchInlineSnapshot(`
      "uvec4 load(ivec2 input_1, HostParams params) {
        return (hostLoad(input_1) * uint(params.scale));
      }"
    `);
  });

  it('throws when a name is a reserved GLSL keyword', () => {
    const hostFn = tgpu.fn([], d.f32)`() -> f32 { return 1; }`.$name('input');

    expect(() => tgpu.resolve([], { ...glOptions(), externalDefinitions: [hostFn] })).toThrow(
      "Cannot use 'input' as the name of an external definition, the identifier is already taken.",
    );
  });
});
