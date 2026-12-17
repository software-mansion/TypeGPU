import { expect, it } from 'vitest';
import * as ir from '../../src/wgsir/index.ts';
import * as t from '../../src/wgsir/typing.ts';
import { matOf, vecOf } from '../../src/wgsir/typeNodes.ts';
import { alignOf, bufferViewAccepts, sizeOf } from '../../src/wgsir/layout.ts';
import * as b from './wgsir/build.ts';

const n: ir.OverrideDecl = [ir.overrideKind, ir.u32, 'n', b.u(2), []];
const atomic: ir.AtomicTypeNode = [ir.atomicKind, ir.u32];

it('T01 Shifting an abstract integer prematurely narrows the left operand to i32', () => {
  expect(t.binarySignature('<<', ir.abstractInt, ir.u32)).toStrictEqual({
    argTypes: [ir.abstractInt, ir.u32],
    returnType: ir.abstractInt,
  });
});

it('T02 Boolean XOR has no WGSL overload', () => {
  expect(() => t.binarySignature('^', ir.bool, ir.bool)).toThrow(t.SignatureError);
});

it('T03 Boolean vectors are accepted as numeric operands', () => {
  const mask = vecOf(2, ir.bool);
  expect(() => t.binarySignature('+', mask, mask)).toThrow(t.SignatureError);
});

it('T04 A scalar cannot be added to a matrix', () => {
  expect(() => t.binarySignature('+', matOf(2, 2, ir.f32), ir.f32)).toThrow(t.SignatureError);
});

it('T05 WGSL unary negation has no matrix overload', () => {
  expect(() => t.unarySignature('-', matOf(2, 2, ir.f32))).toThrow(t.SignatureError);
});

it('T06 Equal nonnumeric types pass the scalar path even for atomic multiplication', () => {
  expect(() => t.binarySignature('*', atomic, atomic)).toThrow(t.SignatureError);
});

it('T07 Struct identity is insufficient to make struct equality an operator', () => {
  const s = b.struct('S', [['a', ir.f32]]);
  expect(() => t.binarySignature('==', s, s)).toThrow(t.SignatureError);
});

it('T08 WGSL binary overload selection silently inserts a concrete signedness cast', () => {
  expect(() => t.binarySignature('+', ir.i32, ir.u32)).toThrow(t.SignatureError);
});

it('T09 Scalar conversions accept vector arguments', () => {
  expect(() => t.constructorSignature(ir.f32, [b.vec2f])).toThrow(t.SignatureError);
});

it('T10 Mixed vector components cannot change concrete element type in a constructor', () => {
  expect(() => t.constructorSignature(b.vec3f, [b.vec2i, ir.f32])).toThrow(t.SignatureError);
});

it('T11 Matrix columns of the right height but different element types pass unchecked', () => {
  expect(() => t.constructorSignature(matOf(2, 2, ir.f32), [b.vec2i, b.vec2f])).toThrow(
    t.SignatureError,
  );
});

it('T12 A runtime-sized array has no zero constructor', () => {
  expect(() => t.constructorSignature([ir.arrayKind, ir.u32, 0], [])).toThrow(t.SignatureError);
});

it('T13 A workgroup array sized by an override has no zero constructor', () => {
  expect(() => t.constructorSignature([ir.arrayKind, ir.u32, n], [])).toThrow(t.SignatureError);
});

it('T14 Fixed arrays with literal count nodes reject exactly the right number of arguments', () => {
  const array: ir.ArrayTypeNode = [ir.arrayKind, ir.f32, b.u(2)];
  expect(t.constructorSignature(array, [ir.f32, ir.f32]).returnType).toBe(array);
});

it('T15 A struct containing an atomic has no value constructor', () => {
  expect(() => t.constructorSignature(b.struct('S', [['x', atomic]]), [])).toThrow(
    t.SignatureError,
  );
});

it('T16 Equal creation-time array counts compare unequal across signedness and spelling', () => {
  expect(t.typesEqual([ir.arrayKind, ir.f32, 2], [ir.arrayKind, ir.f32, b.u(2)])).toBe(true);
});

it('T17 Sharing a non-identifier override expression conflates distinct array types', () => {
  const count = b.bin(ir.u32, '*', n, b.u(2));
  expect(t.typesEqual([ir.arrayKind, ir.f32, count], [ir.arrayKind, ir.f32, count])).toBe(false);
});

it('T18 Automatic conversions omit the language-defined abstract modf result ranks', () => {
  const result = (type: ir.TypeNode, suffix: string): ir.IntrinsicTypeNode => [
    ir.intrinsicTypeKind,
    b.struct('__modf_result_' + suffix, [
      ['fract', type],
      ['whole', type],
    ]),
  ];
  const src = result(ir.abstractFloat, 'abstract');
  expect([
    t.rankOf(t.conversion(src, result(ir.f32, 'f32'), false)),
    t.rankOf(t.conversion(src, result(ir.f16, 'f16'), false)),
  ]).toEqual([1, 2]);
});

it('T19 Concretizing an abstract frexp result leaves abstract members in the type', () => {
  const src: ir.IntrinsicTypeNode = [
    ir.intrinsicTypeKind,
    b.struct('__frexp_result_abstract', [
      ['fract', ir.abstractFloat],
      ['exp', ir.abstractInt],
    ]),
  ];
  expect(t.structOf(t.concretize(src))?.[1]).toBe('__frexp_result_f32');
});

it('T20 The length of an abstract float is prematurely forced to f32', () => {
  expect(t.floatReductionSignature([ir.abstractFloat]).returnType).toBe(ir.abstractFloat);
});

it('T21 A common f16 vector type depends on argument order in distance', () => {
  const v = vecOf(2, ir.abstractFloat);
  const h = vecOf(2, ir.f16);
  expect(t.floatReductionSignature([v, h]).returnType).toBe(ir.f16);
});

it('T22 Variadic min/max reports a signature even when no common type exists', () => {
  expect(() => t.variadicUnifySignature([b.vec2i, b.vec3f])).toThrow(t.SignatureError);
});

it('T23 Deduplicating candidates changes the reported index of the winner', () => {
  const candidates = [ir.f16, ir.f16, ir.u32] as const;
  expect(t.bestConversion([ir.u32], candidates)?.candidateIndex).toBe(2);
});

it('T24 The implicit pointer mask for operand zero leaks to operand 32', () => {
  const ptr = t.pointerTo(ir.i32, 'function', 'read_write');
  const args = Array<ir.TypeNode>(33).fill(ir.i32);
  args[0] = ptr;
  args[32] = ptr;
  expect(t.convertTo(args, ir.i32, 1)).toBeUndefined();
});

it('T25 An implicit dereference cannot also perform an unrelated struct conversion', () => {
  const a = b.struct('A', [['x', ir.f32]]);
  const dest = b.struct('B', [['y', ir.u32]]);
  const ptr = t.pointerTo(a, 'function', 'read_write');
  expect(t.conversion(ptr, dest, true, true)).toBe(t.NO_CONVERSION);
});

it('T26 Buffer views can turn a read-only pointer into a writable one', () => {
  const src = t.pointerTo([ir.bufferKind, 16], 'storage', 'read');
  const dest = t.pointerTo([ir.bufferKind, 8], 'storage', 'read_write');
  expect(bufferViewAccepts(src, dest)).toBe(false);
});

it('T27 Layout mistakes a named constant count for an override', () => {
  const count = b.globalConst(ir.u32, 'count', b.u(2));
  expect(sizeOf([ir.arrayKind, ir.f32, count])).toBe(8);
});

it('T28 Bare handles are assigned a fictitious four-byte layout', () => {
  expect(() => alignOf(ir.sampler)).toThrow();
});

it('T29 A scalar zero constructor for an abstract type has no WGSL spelling', () => {
  expect(() => t.constructorSignature(ir.abstractInt, [])).toThrow(t.SignatureError);
});

it('T30 An inferred abstract array cannot be built from concrete boolean elements', () => {
  expect(() =>
    t.constructorSignature([ir.arrayKind, ir.abstractInt, 2], [ir.bool, ir.bool]),
  ).toThrow(t.SignatureError);
});
