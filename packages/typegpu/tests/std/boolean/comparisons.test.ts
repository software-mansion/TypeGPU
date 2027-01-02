import { describe, expect, expectTypeOf, it } from 'vitest';
import { tgpu, d, std } from 'typegpu';

describe.each([
  ['lt', std.lt, '<'],
  ['le', std.le, '<='],
  ['gt', std.gt, '>'],
  ['ge', std.ge, '>='],
] as const)('component-wise vector %s', (_name, comparison, operator) => {
  it.each([
    [d.vec2f, d.vec2b],
    [d.vec3f, d.vec3b],
    [d.vec4f, d.vec4b],
    [d.vec2i, d.vec2b],
    [d.vec3i, d.vec3b],
    [d.vec4i, d.vec4b],
    [d.vec2u, d.vec2b],
    [d.vec3u, d.vec3b],
    [d.vec4u, d.vec4b],
  ] as const)('resolves %s comparison in WGSL', (schema, booleanSchema) => {
    const compare = tgpu.fn([schema, schema], booleanSchema)((lhs, rhs) => comparison(lhs, rhs));

    expect(tgpu.resolve([compare])).toBe(
      `fn compare(lhs: ${schema.type}, rhs: ${schema.type}) -> ${booleanSchema.type} {\n` +
        `  return (lhs ${operator} rhs);\n}`,
    );
  });
});

describe.each<[string, (lhs: number, rhs: number) => boolean, string]>([
  ['eq', std.eq, '=='],
  ['ne', std.ne, '!='],
  ['lt', std.lt, '<'],
  ['le', std.le, '<='],
  ['gt', std.gt, '>'],
  ['ge', std.ge, '>='],
])('scalar %s', (_name, comparison, operator) => {
  it.each([d.f32, d.f16, d.i32, d.u32])('returns bool for %s operands', (schema) => {
    const compare = tgpu.fn([schema, schema], d.bool)((lhs, rhs) => comparison(lhs, rhs));

    expect(tgpu.resolve([compare])).toBe(
      `fn compare(lhs: ${schema.type}, rhs: ${schema.type}) -> bool {\n` +
        `  return (lhs ${operator} rhs);\n}`,
    );
  });

  it('converts a literal to the type of the other operand', () => {
    const compare = tgpu.fn([d.u32], d.bool)((value) => comparison(value, 1));

    expect(tgpu.resolve([compare])).toBe(
      `fn compare(value: u32) -> bool {\n  return (value ${operator} 1u);\n}`,
    );
  });
});

describe('comparison signatures on the GPU', () => {
  it('rejects vectors of different component types', () => {
    const f = () => {
      'use gpu';
      const x = d.vec3u();
      // @ts-expect-error
      return std.lt(x, d.vec3f());
    };

    expect(() => tgpu.resolve([f])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn*:f
      - fn*:f()
      - fn:lt: Data types vec3u, vec3f cannot be used together, because they have no common type. Use arguments of the same type. Supported types are: f32, f16, i32, u32, vec2f, vec3f, vec4f, vec2h, vec3h, vec4h, vec2i, vec3i, vec4i, vec2u, vec3u, vec4u.]
    `);
  });

  it('rejects vectors of different sizes', () => {
    const f = () => {
      'use gpu';
      const x = d.vec2f();
      // @ts-expect-error
      return std.eq(x, d.vec3f());
    };

    expect(() => tgpu.resolve([f])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn*:f
      - fn*:f()
      - fn:eq: Data types vec2f, vec3f cannot be used together, because they have no common type. Use arguments of the same type. Supported types are: f32, f16, i32, u32, vec2f, vec3f, vec4f, vec2h, vec3h, vec4h, vec2i, vec3i, vec4i, vec2u, vec3u, vec4u, bool, vec2<bool>, vec3<bool>, vec4<bool>.]
    `);
  });

  it('rejects scalars of different types', () => {
    const f = () => {
      'use gpu';
      const x = d.f32(1);
      const y = d.u32(2);
      return std.ge(x, y);
    };

    expect(() => tgpu.resolve([f])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn*:f
      - fn*:f()
      - fn:ge: Data types f32, u32 cannot be used together, because they have no common type. Use arguments of the same type. Supported types are: f32, f16, i32, u32, vec2f, vec3f, vec4f, vec2h, vec3h, vec4h, vec2i, vec3i, vec4i, vec2u, vec3u, vec4u.]
    `);
  });

  it('rejects a float literal compared to an integer', () => {
    const f = () => {
      'use gpu';
      const x = d.i32(1);
      return std.ge(x, 2.5);
    };

    expect(() => tgpu.resolve([f])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn*:f
      - fn*:f()
      - fn:ge: Data types i32, abstractFloat cannot be used together, because they have no common type. Use arguments of the same type. Supported types are: f32, f16, i32, u32, vec2f, vec3f, vec4f, vec2h, vec3h, vec4h, vec2i, vec3i, vec4i, vec2u, vec3u, vec4u.]
    `);
  });

  it('rejects ordering booleans', () => {
    const f = () => {
      'use gpu';
      const x = d.bool(true);
      // @ts-expect-error
      return std.lt(x, false);
    };

    expect(() => tgpu.resolve([f])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn*:f
      - fn*:f()
      - fn:lt: Unsupported data types: bool, bool. Supported types are: f32, f16, i32, u32, vec2f, vec3f, vec4f, vec2h, vec3h, vec4h, vec2i, vec3i, vec4i, vec2u, vec3u, vec4u.]
    `);
  });

  it('allows checking booleans for equality', () => {
    const f = () => {
      'use gpu';
      const x = d.vec2b();
      return std.allEq(x, d.vec2b(true, false));
    };

    expect(tgpu.resolve([f])).toMatchInlineSnapshot(`
      "fn f() -> bool {
        let x = vec2<bool>();
        return all((x == vec2<bool>(true, false)));
      }"
    `);
  });

  it('rejects allEq on vectors of different component types', () => {
    const f = () => {
      'use gpu';
      const x = d.vec3f();
      // @ts-expect-error
      return std.allEq(x, d.vec3u());
    };

    expect(() => tgpu.resolve([f])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn*:f
      - fn*:f()
      - fn:allEq: Data types vec3f, vec3u cannot be used together, because they have no common type. Use arguments of the same type. Supported types are: f32, f16, i32, u32, vec2f, vec3f, vec4f, vec2h, vec3h, vec4h, vec2i, vec3i, vec4i, vec2u, vec3u, vec4u, bool, vec2<bool>, vec3<bool>, vec4<bool>.]
    `);
  });
});

describe('comparisons on the CPU', () => {
  it('compare scalars', () => {
    expect(std.eq(1, 1)).toBe(true);
    expect(std.ne(1, 1)).toBe(false);
    expect(std.lt(1, 2)).toBe(true);
    expect(std.le(2, 2)).toBe(true);
    expect(std.gt(1, 2)).toBe(false);
    expect(std.ge(2, 1)).toBe(true);
    expect(std.eq(true, true)).toBe(true);
    expect(std.ne(true, false)).toBe(true);
  });

  it('return false for every ordering involving NaN', () => {
    expect(std.lt(NaN, 1)).toBe(false);
    expect(std.le(NaN, 1)).toBe(false);
    expect(std.gt(NaN, 1)).toBe(false);
    expect(std.ge(NaN, 1)).toBe(false);
    expect(std.eq(NaN, NaN)).toBe(false);
    expect(std.ne(NaN, NaN)).toBe(true);
  });

  it('reject mixing scalars and vectors', () => {
    // @ts-expect-error
    expect(() => std.lt(d.vec2f(), 1)).toThrowErrorMatchingInlineSnapshot(
      `[Error: Unsupported signature. Expected the following kinds to be equal: 'vec2f, number'.]`,
    );
    // @ts-expect-error
    expect(() => std.eq(1, true)).toThrowErrorMatchingInlineSnapshot(
      `[Error: Unsupported signature. Expected the following kinds to be equal: 'number, boolean'.]`,
    );
  });

  it('reject ordering booleans', () => {
    // @ts-expect-error
    expect(() => std.lt(true, false)).toThrowErrorMatchingInlineSnapshot(
      `[Error: Unsupported signature. Expected one of 'number, vec2i, vec3i, vec4i, vec2f, vec3f, vec4f, vec2h, vec3h, vec4h, vec2u, vec3u, vec4u', got 'boolean'.]`,
    );
  });

  it('have the right return types', () => {
    expectTypeOf(std.eq(1, 2)).toEqualTypeOf<boolean>();
    expectTypeOf(std.eq(true, false)).toEqualTypeOf<boolean>();
    expectTypeOf(std.ne(1, 2)).toEqualTypeOf<boolean>();
    expectTypeOf(std.lt(1, 2)).toEqualTypeOf<boolean>();
    expectTypeOf(std.le(1, 2)).toEqualTypeOf<boolean>();
    expectTypeOf(std.gt(1, 2)).toEqualTypeOf<boolean>();
    expectTypeOf(std.ge(1, 2)).toEqualTypeOf<boolean>();
    expectTypeOf(std.lt(d.vec3f(), d.vec3f())).toEqualTypeOf<d.v3b>();
    expectTypeOf(std.eq(d.vec2b(), d.vec2b())).toEqualTypeOf<d.v2b>();
  });
});
