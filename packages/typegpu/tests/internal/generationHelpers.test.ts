import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { arrayOf } from '../../src/data/array.ts';
import { mat2x2f, mat3x3f, mat4x4f } from '../../src/data/matrix.ts';
import { abstractFloat, abstractInt, bool, f16, f32, i32, u32 } from '../../src/data/numeric.ts';
import { struct } from '../../src/data/struct.ts';
import { vec2f, vec2i, vec3f, vec3i, vec4f, vec4h } from '../../src/data/vector.ts';
import { coerceToSnippet, numericLiteralToSnippet } from '../../src/tgsl/generationHelpers.ts';
import { Swizzle } from '../../src/tgsl/swizzle.ts';
import { accessIndex } from '../../src/tgsl/accessIndex.ts';
import { accessProp } from '../../src/tgsl/accessProp.ts';
import { UnknownData } from '../../src/data/dataTypes.ts';
import { rsnip, snip } from '../../src/data/snippet.ts';
import { typeNodeOf } from '../../src/data/wgsirNode.ts';
import type { BaseData } from '../../src/data/wgslTypes.ts';
import * as wgsir from '../../src/wgsir/index.ts';
import { Void } from '../../src/data/wgslTypes.ts';
import { INTERNAL_setCtx } from '../../src/execMode.ts';
import { ResolutionCtxImpl } from '../../src/resolutionCtx.ts';
import { namespace } from '../../src/core/resolve/namespace.ts';

/**
 * A reference to a parameter named `name`, typed as `schema`
 */
function param(name: string, schema: BaseData): wgsir.ParamDecl {
  return [wgsir.paramKind, typeNodeOf(schema), name, []];
}

describe('generationHelpers', () => {
  beforeEach(() => {
    const ctx = new ResolutionCtxImpl({
      minify: false,
      namespace: namespace(),
    });
    INTERNAL_setCtx(ctx);
  });

  afterEach(() => {
    INTERNAL_setCtx(undefined);
  });

  describe('numericLiteralToSnippet', () => {
    it('should convert numeric literals to correct snippets', () => {
      expect(numericLiteralToSnippet(1)).toEqual(
        snip(1, abstractInt, /* origin */ 'constant', /* possibleSideEffects */ false),
      );

      expect(numericLiteralToSnippet(1.1)).toEqual(
        snip(1.1, abstractFloat, /* origin */ 'constant', /* possibleSideEffects */ false),
      );

      expect(numericLiteralToSnippet(1e10)).toEqual(
        snip(1e10, abstractInt, /* origin */ 'constant', /* possibleSideEffects */ false),
      );

      expect(numericLiteralToSnippet(0.5)).toEqual(
        snip(0.5, abstractFloat, /* origin */ 'constant', /* possibleSideEffects */ false),
      );

      expect(numericLiteralToSnippet(-45)).toEqual(
        snip(-45, abstractInt, /* origin */ 'constant', /* possibleSideEffects */ false),
      );

      expect(numericLiteralToSnippet(0x1a)).toEqual(
        snip(0x1a, abstractInt, /* origin */ 'constant', /* possibleSideEffects */ false),
      );

      expect(numericLiteralToSnippet(0b101)).toEqual(
        snip(5, abstractInt, /* origin */ 'constant', /* possibleSideEffects */ false),
      );
    });
  });

  describe('accessProp', () => {
    const MyStruct = struct({
      foo: f32,
      bar: vec3f,
    });

    it('should return struct property types', () => {
      const foo = param('foo', MyStruct);
      const target = rsnip(foo, MyStruct, 'local-def');
      expect(accessProp(target, 'foo')).toStrictEqual(
        rsnip([wgsir.memberKind, wgsir.f32, foo, 'foo'], f32, /* origin */ 'local-def'),
      );
      expect(accessProp(target, 'bar')).toStrictEqual(
        rsnip(
          [wgsir.memberKind, typeNodeOf(vec3f), foo, 'bar'],
          vec3f,
          /* origin */ 'local-def',
        ),
      );
      expect(accessProp(target, 'notfound')).toStrictEqual(undefined);
    });

    it('should return swizzle types on vectors', () => {
      const target = rsnip(param('foo', vec4f), vec4f, 'local-def');

      expect(accessProp(target, 'x')).toStrictEqual(
        snip(new Swizzle(target, 'x'), f32, /* origin */ 'local-def'),
      );
      expect(accessProp(target, 'yz')).toStrictEqual(
        snip(new Swizzle(target, 'yz'), vec2f, /* origin */ 'runtime'),
      );
      expect(accessProp(target, 'xyzw')).toStrictEqual(
        snip(new Swizzle(target, 'xyzw'), vec4f, /* origin */ 'runtime'),
      );
    });

    it('should return undefined when applied to primitives or invalid', () => {
      const target1 = rsnip(param('foo', u32), u32, /* origin */ 'runtime');
      const target2 = rsnip(param('foo', bool), bool, /* origin */ 'runtime');
      expect(accessProp(target1, 'x')).toBe(undefined);
      expect(accessProp(target2, 'x')).toBe(undefined);
    });
  });

  describe('accessIndex', () => {
    const arr = arrayOf(f32, 2);
    const i = param('i', u32);
    const index = rsnip(i, u32, /* origin */ 'runtime');

    /**
     * `foo[i]`, with `foo` typed as `schema`
     */
    function indexed(schema: BaseData, elementSchema: BaseData) {
      return rsnip(
        [wgsir.indexKind, typeNodeOf(elementSchema), param('foo', schema), i],
        elementSchema,
        'runtime',
      );
    }

    it('returns element type for arrays', () => {
      const target = rsnip(param('foo', arr), arr, /* origin */ 'runtime');
      expect(accessIndex(target, index)).toStrictEqual(indexed(arr, f32));
    });

    it('returns vector component', () => {
      const target1 = rsnip(param('foo', vec2i), vec2i, /* origin */ 'runtime');
      const target2 = rsnip(param('foo', vec4h), vec4h, /* origin */ 'runtime');
      expect(accessIndex(target1, index)).toStrictEqual(indexed(vec2i, i32));
      expect(accessIndex(target2, index)).toStrictEqual(indexed(vec4h, f16));
    });

    it('returns matrix column type', () => {
      const columnsOf = (schema: BaseData) =>
        accessProp(rsnip(param('foo', schema), schema, /* origin */ 'runtime'), 'columns');
      const target1 = columnsOf(mat2x2f);
      const target2 = columnsOf(mat3x3f);
      const target3 = columnsOf(mat4x4f);
      expect(target1 && accessIndex(target1, index)).toStrictEqual(indexed(mat2x2f, vec2f));
      expect(target2 && accessIndex(target2, index)).toStrictEqual(indexed(mat3x3f, vec3f));
      expect(target3 && accessIndex(target3, index)).toStrictEqual(indexed(mat4x4f, vec4f));
    });

    it('returns undefined otherwise', () => {
      const target = rsnip(param('foo', f32), f32, /* origin */ 'runtime');
      expect(accessIndex(target, index)).toBe(undefined);
    });
  });

  describe('coerceToSnippet', () => {
    const arr = arrayOf(f32, 2);

    it('coerces JS numbers', () => {
      expect(coerceToSnippet(1)).toEqual(
        snip(1, abstractInt, /* origin */ 'constant', /* possibleSideEffects */ false),
      );
      expect(coerceToSnippet(2.5)).toEqual(
        snip(2.5, abstractFloat, /* origin */ 'constant', /* possibleSideEffects */ false),
      );
      expect(coerceToSnippet(-10)).toEqual(
        snip(-10, abstractInt, /* origin */ 'constant', /* possibleSideEffects */ false),
      );
      expect(coerceToSnippet(0.0)).toEqual(
        snip(0, abstractInt, /* origin */ 'constant', /* possibleSideEffects */ false),
      );
    });

    it('coerces JS booleans', () => {
      expect(coerceToSnippet(true)).toEqual(
        snip(true, bool, /* origin */ 'constant', /* possibleSideEffects */ false),
      );
      expect(coerceToSnippet(false)).toEqual(
        snip(false, bool, /* origin */ 'constant', /* possibleSideEffects */ false),
      );
    });

    it(`coerces schemas to UnknownData (as they're not instance types)`, () => {
      expect(coerceToSnippet(f32)).toEqual(
        snip(f32, UnknownData, /* origin */ 'constant', /* possibleSideEffects */ false),
      );
      expect(coerceToSnippet(vec3i)).toEqual(
        snip(vec3i, UnknownData, /* origin */ 'constant', /* possibleSideEffects */ false),
      );
      expect(coerceToSnippet(arr)).toEqual(
        snip(arr, UnknownData, /* origin */ 'constant', /* possibleSideEffects */ false),
      );
    });

    it('coerces arrays to unknown', () => {
      const resInt = coerceToSnippet([1, 2, 3]);
      expect(resInt.dataType).toBe(UnknownData);

      const resFloat = coerceToSnippet([1.0, 2.5, -0.5]);
      expect(resFloat.dataType).toBe(UnknownData);
    });

    it('returns UnknownData for arrays of incompatible types', () => {
      const res = coerceToSnippet([1, true, 'hello']);
      expect(res.dataType).toBe(UnknownData);
      expect(res.value).toEqual([1, true, 'hello']); // Original array value
    });

    it('returns UnknownData for empty arrays', () => {
      const res = coerceToSnippet([]);
      expect(res.dataType).toBe(UnknownData);
      expect(res.value).toEqual([]);
    });

    it('returns Void for undefined', () => {
      expect(coerceToSnippet(undefined)).toEqual(
        snip(undefined, Void, /* origin */ 'constant', /* possibleSideEffects */ false),
      );
    });

    it('returns UnknownData for other types', () => {
      expect(coerceToSnippet('foo')).toEqual(
        snip('foo', UnknownData, /* origin */ 'constant', /* possibleSideEffects */ false),
      );
      expect(coerceToSnippet({})).toEqual(
        snip({}, UnknownData, /* origin */ 'constant', /* possibleSideEffects */ false),
      );
      expect(coerceToSnippet(null)).toEqual(
        snip(null, UnknownData, /* origin */ 'constant', /* possibleSideEffects */ false),
      );
      const fn = () => {};
      expect(coerceToSnippet(fn)).toEqual(
        snip(fn, UnknownData, /* origin */ 'constant', /* possibleSideEffects */ false),
      );
    });
  });
});
