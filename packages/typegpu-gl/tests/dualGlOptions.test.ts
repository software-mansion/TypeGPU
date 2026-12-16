import { describe, expect, it } from 'vitest';
import { tgpu, d } from 'typegpu';
import { dualGlOptions, resolveGlsl } from '@typegpu/gl';

describe('dualGlOptions (deprecated)', () => {
  const vertex = tgpu.vertexFn({
    in: { idx: d.builtin.vertexIndex },
    out: { pos: d.builtin.position, uv: d.vec2f },
  })(({ idx }) => {
    'use gpu';
    const uv = d.vec2f(d.f32(idx % 2), d.f32(idx / 2));
    return { pos: d.vec4f(uv, 0, 1), uv };
  });

  const fragment = tgpu.fragmentFn({ in: { uv: d.vec2f }, out: d.vec4f })(({ uv }) => {
    'use gpu';
    return d.vec4f(uv, 0, 1);
  });

  it('resolves each stage the way resolveGlsl does', () => {
    const options = dualGlOptions();
    const stages = resolveGlsl([vertex, fragment]);

    expect(tgpu.resolve([vertex, fragment], options.vertex)).toBe(stages.vertex);
    expect(tgpu.resolve([vertex, fragment], options.fragment)).toBe(stages.fragment);
  });

  it('throws when the stage is missing', () => {
    expect(() => tgpu.resolve([fragment], dualGlOptions().vertex)).toThrow(
      'No vertex entry function was resolved',
    );
  });
});
