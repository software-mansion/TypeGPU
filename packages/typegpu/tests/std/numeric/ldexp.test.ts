import { describe, expect, it } from 'vitest';
import { d, std, tgpu } from 'typegpu';

describe('ldexp', () => {
  it('works for abstract float and i32', () => {
    const scaled = () => {
      'use gpu';
      const e = 1;
      return std.ldexp(0.5, e);
    };

    expect(tgpu.resolve([scaled])).toMatchInlineSnapshot(`
      "fn scaled() -> f32 {
        const e = 1;
        return ldexp(0.5f, e);
      }"
    `);
  });

  it('works for abstract float and i32 parameter', () => {
    const scaled = tgpu.fn(
      [d.i32],
      d.f32,
    )((e) => {
      'use gpu';
      return std.ldexp(0.5, e);
    });

    expect(tgpu.resolve([scaled])).toMatchInlineSnapshot(`
      "fn scaled(e: i32) -> f32 {
        return ldexp(0.5f, e);
      }"
    `);
  });

  it('keeps literal arguments abstract', () => {
    const scaled = () => {
      'use gpu';
      return std.ldexp(0.5, 2);
    };

    expect(tgpu.resolve([scaled])).toMatchInlineSnapshot(`
      "fn scaled() -> f32 {
        return ldexp(0.5, 2);
      }"
    `);
  });

  it('works for concrete floats and vectors', () => {
    const scaled = () => {
      'use gpu';
      const e = 1;
      const a = std.ldexp(d.f32(0.5), e);
      const b = std.ldexp(d.f16(0.5), e);
      const c = std.ldexp(d.vec3h(0.5), d.vec3i(e));
    };

    expect(tgpu.resolve([scaled])).toMatchInlineSnapshot(`
      "fn scaled() {
        const e = 1;
        let a = ldexp(0.5f, e);
        let b = ldexp(0.5h, e);
        let c = ldexp(vec3h(0.5), vec3i(e));
      }"
    `);
  });
});
