import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { arrayOf } from '../../src/data/array.ts';
import { mat2x2f, mat3x3f, mat4x4f } from '../../src/data/matrix.ts';
import { f32, u32 } from '../../src/data/numeric.ts';
import { struct } from '../../src/data/struct.ts';
import { vec2f, vec2i, vec3f, vec3i, vec4f, vec4h } from '../../src/data/vector.ts';
import { numberLiteral } from '../../src/tgsl/generationHelpers.ts';
import { accessIndex } from '../../src/tgsl/accessIndex.ts';
import { accessProp } from '../../src/tgsl/accessProp.ts';
import { constructKnown } from '../../src/tgsl/gen/construct.ts';
import { INTERNAL_setCtx } from '../../src/execMode.ts';
import { ResolutionCtxImpl } from '../../src/resolutionCtx.ts';
import * as ir from '../../src/wgsir/index.ts';

// Values are IR nodes: a literal is `[literalKind, type, value]`, every expression has its type
// at index 1.

/** A runtime value of the given type, standing in for a parameter or a variable */
function runtime(schema: unknown): ir.ExprNode {
  return [ir.paramKind, ir.nodeOf(schema) as ir.TypeNode, 'foo'] as unknown as ir.ExprNode;
}

describe('generationHelpers', () => {
  let ctx: ResolutionCtxImpl;

  beforeEach(() => {
    ctx = new ResolutionCtxImpl({ minify: false });
    INTERNAL_setCtx(ctx);
  });

  afterEach(() => {
    INTERNAL_setCtx(undefined);
  });

  describe('numberLiteral', () => {
    it('types integers as AbstractInt and the rest as AbstractFloat', () => {
      expect(numberLiteral(1)).toStrictEqual([ir.literalKind, ir.abstractInt, 1]);
      expect(numberLiteral(1.1)).toStrictEqual([ir.literalKind, ir.abstractFloat, 1.1]);
      expect(numberLiteral(1e10)).toStrictEqual([ir.literalKind, ir.abstractInt, 1e10]);
      expect(numberLiteral(0.5)).toStrictEqual([ir.literalKind, ir.abstractFloat, 0.5]);
      expect(numberLiteral(-45)).toStrictEqual([ir.literalKind, ir.abstractInt, -45]);
      expect(numberLiteral(0x1a)).toStrictEqual([ir.literalKind, ir.abstractInt, 26]);
      expect(numberLiteral(0b101)).toStrictEqual([ir.literalKind, ir.abstractInt, 5]);
    });
  });

  describe('accessProp', () => {
    const MyStruct = struct({
      foo: f32,
      bar: vec3f,
    });

    it('accesses struct members', () => {
      const target = runtime(MyStruct);
      expect(accessProp(ctx, target, 'foo')).toStrictEqual([ir.memberKind, ir.f32, target, 'foo']);
      expect(accessProp(ctx, target, 'bar')).toStrictEqual([
        ir.memberKind,
        ir.nodeOf(vec3f),
        target,
        'bar',
      ]);
      expect(accessProp(ctx, target, 'notfound')).toBe(undefined);
    });

    it('swizzles vectors', () => {
      const target = runtime(vec4f);
      expect(accessProp(ctx, target, 'x')).toStrictEqual([ir.swizzleKind, ir.f32, target, 'x']);
      expect(accessProp(ctx, target, 'yz')).toStrictEqual([
        ir.swizzleKind,
        ir.nodeOf(vec2f),
        target,
        'yz',
      ]);
      expect(accessProp(ctx, target, 'xyzw')).toStrictEqual([
        ir.swizzleKind,
        ir.nodeOf(vec4f),
        target,
        'xyzw',
      ]);
    });

    it('finds nothing on scalars', () => {
      expect(accessProp(ctx, runtime(u32), 'x')).toBe(undefined);
      expect(accessProp(ctx, [ir.literalKind, ir.bool, true], 'x')).toBe(undefined);
    });
  });

  describe('accessIndex', () => {
    const index = runtime(u32);

    it('indexes arrays', () => {
      const target = runtime(arrayOf(f32, 2));
      expect(accessIndex(ctx, target, index)).toStrictEqual([ir.indexKind, ir.f32, target, index]);
    });

    it('indexes vector components', () => {
      const target1 = runtime(vec2i);
      const target2 = runtime(vec4h);
      expect(accessIndex(ctx, target1, index)).toStrictEqual([
        ir.indexKind,
        ir.i32,
        target1,
        index,
      ]);
      expect(accessIndex(ctx, target2, index)).toStrictEqual([
        ir.indexKind,
        ir.f16,
        target2,
        index,
      ]);
    });

    it('indexes matrix columns', () => {
      for (const [mat, column] of [
        [mat2x2f, vec2f],
        [mat3x3f, vec3f],
        [mat4x4f, vec4f],
      ] as const) {
        const target = runtime(mat);
        const columns = accessProp(ctx, target, 'columns');
        expect(columns && accessIndex(ctx, columns, index)).toStrictEqual([
          ir.indexKind,
          ir.nodeOf(column),
          target,
          index,
        ]);
      }
    });

    it('finds nothing on scalars', () => {
      expect(accessIndex(ctx, runtime(f32), index)).toBe(undefined);
    });
  });

  describe('constructKnown', () => {
    it('makes literals of JS numbers and booleans', () => {
      expect(constructKnown(ctx, 1)).toStrictEqual([ir.literalKind, ir.abstractInt, 1]);
      expect(constructKnown(ctx, 2.5)).toStrictEqual([ir.literalKind, ir.abstractFloat, 2.5]);
      expect(constructKnown(ctx, -10)).toStrictEqual([ir.literalKind, ir.abstractInt, -10]);
      expect(constructKnown(ctx, true)).toStrictEqual([ir.literalKind, ir.bool, true]);
      expect(constructKnown(ctx, false)).toStrictEqual([ir.literalKind, ir.bool, false]);
    });

    it('types numbers with the expected scalar type', () => {
      expect(constructKnown(ctx, 1, ir.f32)).toStrictEqual([ir.literalKind, ir.f32, 1]);
    });

    it('constructs vectors', () => {
      expect(constructKnown(ctx, vec3i(1, 2, 3))).toStrictEqual([
        ir.constructKind,
        ir.nodeOf(vec3i),
        [
          [ir.literalKind, ir.abstractInt, 1],
          [ir.literalKind, ir.abstractInt, 2],
          [ir.literalKind, ir.abstractInt, 3],
        ],
      ]);
    });

    it('constructs arrays only of a known type', () => {
      const arr = arrayOf(f32, 2);
      expect(constructKnown(ctx, [1, 2])).toBe(undefined);
      expect(constructKnown(ctx, [1, 2], ir.nodeOf(arr))).toStrictEqual([
        ir.constructKind,
        ir.nodeOf(arr),
        [
          [ir.literalKind, ir.f32, 1],
          [ir.literalKind, ir.f32, 2],
        ],
      ]);
    });

    it('has no node for values without a shader representation', () => {
      expect(constructKnown(ctx, f32)).toBe(undefined);
      expect(constructKnown(ctx, undefined)).toBe(undefined);
      expect(constructKnown(ctx, 'foo')).toBe(undefined);
      expect(constructKnown(ctx, {})).toBe(undefined);
      expect(constructKnown(ctx, null)).toBe(undefined);
      expect(constructKnown(ctx, () => {})).toBe(undefined);
    });
  });
});
