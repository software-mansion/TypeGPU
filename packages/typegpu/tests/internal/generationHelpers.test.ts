import { describe, expect, it } from 'vitest';
import { d } from 'typegpu';
import { ResolutionCtxImpl } from '../../src/resolutionCtx.ts';
import { accessIndex } from '../../src/tgsl/accessIndex.ts';
import { accessProp } from '../../src/tgsl/accessProp.ts';
import { originOf } from '../../src/tgsl/gen/facts.ts';
import { isBox } from '../../src/tgsl/gen/value.ts';
import { constructKnown } from '../../src/tgsl/gen/construct.ts';
import { numberLiteral } from '../../src/tgsl/generationHelpers.ts';
import * as ir from '../../src/wgsir/index.ts';
import { matOf, vecOf } from '../../src/wgsir/typeNodes.ts';

function local(type: ir.TypeNode): ir.VarDecl {
  return [ir.varKind, type, 'foo', undefined];
}

describe('generation helpers', () => {
  const ctx = new ResolutionCtxImpl();

  it('distinguishes abstract integer and float literals', () => {
    for (const n of [1, 1e10, -45, 0x1a, 0b101]) {
      expect(numberLiteral(n)).toEqual([ir.literalKind, ir.abstractInt, n]);
    }
    for (const n of [1.1, 0.5, 2 ** 63]) {
      expect(numberLiteral(n)).toEqual([ir.literalKind, ir.abstractFloat, n]);
    }
    expect(numberLiteral(2 ** 53)).toEqual([ir.literalKind, ir.abstractInt, 2n ** 53n]);
  });

  describe('accessProp', () => {
    it('looks up struct properties by name', () => {
      const type = ctx.resolveType(d.struct({ foo: d.f32, bar: d.vec3f }));
      const target = local(type);
      expect(accessProp(ctx, target, 'foo')).toEqual([ir.memberKind, ir.f32, target, 'foo']);
      expect(accessProp(ctx, target, 'bar')).toEqual([
        ir.memberKind,
        vecOf(3, ir.f32),
        target,
        'bar',
      ]);
      expect(accessProp(ctx, target, 'notfound')).toBeUndefined();
    });

    it('only a single component retains the vector’s address', () => {
      const target = local(vecOf(4, ir.f32));
      for (const [prop, type] of [
        ['x', ir.f32],
        ['yz', vecOf(2, ir.f32)],
        ['xyzw', target[1]],
      ] as const) {
        const value = accessProp(ctx, target, prop);
        expect(value).toEqual([ir.swizzleKind, type, target, prop]);
        if (!value || isBox(value)) throw new Error('expected a swizzle');
        expect(originOf(undefined, value)).toBe(prop === 'x' ? 'function' : 'runtime');
      }
    });

    it('has no component properties on primitives', () => {
      for (const type of [ir.u32, ir.bool] as const) {
        expect(accessProp(ctx, local(type), 'x')).toBeUndefined();
      }
    });
  });

  describe('accessIndex', () => {
    const index: ir.ParamDecl = [ir.paramKind, ir.u32, 'i', []];

    it('returns the element type of an array', () => {
      const target = local([ir.arrayKind, ir.f32, 2]);
      expect(accessIndex(ctx, target, index)).toEqual([ir.indexKind, ir.f32, target, index]);
    });

    it('returns the component type of a vector', () => {
      for (const vec of [vecOf(2, ir.i32), vecOf(4, ir.f16)]) {
        const target = local(vec);
        expect(accessIndex(ctx, target, index)).toEqual([ir.indexKind, vec[1], target, index]);
      }
    });

    it('returns the column type of a matrix', () => {
      for (const size of [2, 3, 4] as const) {
        const target = local(matOf(size, size, ir.f32));
        const columns = accessProp(ctx, target, 'columns');
        expect(columns && accessIndex(ctx, columns, index)).toEqual([
          ir.indexKind,
          vecOf(size, ir.f32),
          target,
          index,
        ]);
      }
    });

    it('does not index scalars', () => {
      expect(accessIndex(ctx, local(ir.f32), index)).toBeUndefined();
    });
  });

  describe('valueOf', () => {
    it('creates scalar literals for numbers and booleans', () => {
      for (const value of [1, 2.5, -10, 0])
        expect(ctx.valueOf(value)).toEqual(numberLiteral(value));
      for (const value of [true, false])
        expect(ctx.valueOf(value)).toEqual([ir.literalKind, ir.bool, value]);
    });

    it('keeps schemas, untyped arrays and other JavaScript values in boxes by identity', () => {
      for (const value of [
        d.f32,
        d.vec3i,
        d.arrayOf(d.f32, 2),
        [1, 2, 3],
        [1, 2.5, -0.5],
        [1, true, 'hello'],
        [],
        undefined,
        'foo',
        {},
        null,
        () => {},
      ]) {
        const result = ctx.valueOf(value);
        expect(isBox(result)).toBe(true);
        if (isBox(result)) expect(result.value).toBe(value);
      }
    });
  });

  describe('constructKnown', () => {
    it('types numbers with the expected scalar type', () => {
      expect(constructKnown(ctx, 1, ir.f32)).toStrictEqual([ir.literalKind, ir.f32, 1]);
    });

    it('constructs vectors', () => {
      expect(constructKnown(ctx, d.vec3i(1, 2, 3))).toStrictEqual([
        ir.constructKind,
        vecOf(3, ir.i32),
        [
          [ir.literalKind, ir.abstractInt, 1],
          [ir.literalKind, ir.abstractInt, 2],
          [ir.literalKind, ir.abstractInt, 3],
        ],
      ]);
    });

    it('constructs arrays only of a known type', () => {
      const arr = d.arrayOf(d.f32, 2);
      expect(constructKnown(ctx, [1, 2])).toBe(undefined);
      expect(constructKnown(ctx, [1, 2], ctx.resolveType(arr))).toStrictEqual([
        ir.constructKind,
        ctx.resolveType(arr),
        [
          [ir.literalKind, ir.f32, 1],
          [ir.literalKind, ir.f32, 2],
        ],
      ]);
    });
  });
});
