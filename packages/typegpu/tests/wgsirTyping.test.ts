import { roundTrip } from './internal/wgsir/roundTrip.ts';
import { describe, expect, it } from 'vitest';
import { d } from 'typegpu';
import * as wgsir from '../src/wgsir/index.ts';
import * as typing from '../src/wgsir/typing.ts';
import {
  addMember,
  closeStruct,
  isOpenStruct,
  matOf,
  openStruct,
  vecOf,
} from '../src/wgsir/typeNodes.ts';
import { assertValidNode } from '../src/wgsir/meta.ts';
import { alignOf, bufferViewAccepts, sizeOf } from '../src/wgsir/layout.ts';
import { sizeOf as schemaSizeOf } from '../src/data/sizeOf.ts';
import { alignmentOf as schemaAlignmentOf } from '../src/data/alignmentOf.ts';
import { schemasEqualNominally } from '../src/data/schemasEqual.ts';
import type { BaseData, Ptr } from '../src/data/wgslTypes.ts';

type Entry = { label: string; schema: BaseData; implicit: boolean };

const scalars: Record<string, BaseData> = {
  abstractInt: d.abstractInt,
  abstractFloat: d.abstractFloat,
  f32: d.f32,
  i32: d.i32,
  u32: d.u32,
  f16: d.f16,
  bool: d.bool,
};
const vectors: Record<string, BaseData> = {
  vec2f: d.vec2f,
  vec3f: d.vec3f,
  vec4f: d.vec4f,
  vec2h: d.vec2h,
  vec3h: d.vec3h,
  vec4h: d.vec4h,
  vec2i: d.vec2i,
  vec3i: d.vec3i,
  vec4i: d.vec4i,
  vec2u: d.vec2u,
  vec3u: d.vec3u,
  vec4u: d.vec4u,
  vec2b: d.vec2b,
  vec3b: d.vec3b,
  vec4b: d.vec4b,
};
const matrices: Record<string, BaseData> = {
  mat2x2f: d.mat2x2f,
  mat3x3f: d.mat3x3f,
  mat4x4f: d.mat4x4f,
};

const StructA = d.struct({ a: d.f32 }).$name('StructA');
const StructB = d.struct({ a: d.f32 }).$name('StructB');
const StructC = d.struct({ x: d.vec3f, y: d.align(32, d.u32), z: d.size(20, d.vec2h) });
const composites: Record<string, BaseData> = {
  'array<f32,4>#1': d.arrayOf(d.f32, 4),
  'array<f32,4>#2': d.arrayOf(d.f32, 4),
  'array<u32,4>': d.arrayOf(d.u32, 4),
  'array<f32,8>': d.arrayOf(d.f32, 8),
  'array<f32>': d.arrayOf(d.f32, 0),
  'array<StructA,3>': d.arrayOf(StructA, 3),
  StructA,
  StructB,
  StructC,
  'atomic<u32>': d.atomic(d.u32),
  'atomic<i32>': d.atomic(d.i32),
  'ptr<function,f32>#1': d.ptrFn(d.f32),
  'ptr<function,f32>#2': d.ptrFn(d.f32),
  'ptr<function,u32>': d.ptrFn(d.u32),
  'ptr<private,f32>': d.ptrPrivate(d.f32),
  'ptr<function,vec3f>': d.ptrFn(d.vec3f),
  'ptr<storage,array<f32,4>>': d.ptrStorage(d.arrayOf(d.f32, 4), 'read-write'),
  'ptr<storage,buffer<16>>': d.ptrStorage(d.buffer(16)),
  'ptr<storage,buffer<32>>': d.ptrStorage(d.buffer(32)),
  'ptr<storage,buffer>': d.ptrStorage(d.buffer(0)),
};

const entries: Entry[] = [
  ...Object.entries({ ...scalars, ...vectors, ...matrices, ...composites }).map(
    ([label, schema]) => ({ label, schema, implicit: false }),
  ),
  { label: 'implicit ptr<function,f32>', schema: d.ptrFn(d.f32), implicit: true },
  { label: 'implicit ptr<function,vec3f>', schema: d.ptrFn(d.vec3f), implicit: true },
];

const numeric = entries.filter(
  (e) => e.label in scalars || e.label in vectors || e.label in matrices,
);

const node = (schema: BaseData) => {
  const n = wgsir.nodeOf(schema);
  if (n === undefined) throw new Error(`No node for ${String(schema)}`);
  return n;
};

describe('type nodes at schema boundaries', () => {
  it('categories match the schema guards', () => {
    for (const e of entries) {
      const n = node(e.schema);
      const s = e.schema as { type: string };
      expect(typing.isVector(n), e.label).toBe(s.type.startsWith('vec'));
      expect(typing.isMatrix(n), e.label).toBe(s.type.startsWith('mat'));
      expect(typing.isStruct(n), e.label).toBe(s.type === 'struct');
      expect(typing.isArray(n), e.label).toBe(s.type === 'array');
      expect(typing.isPtr(n), e.label).toBe(s.type === 'ptr');
      expect(typing.isAtomic(n), e.label).toBe(s.type === 'atomic');
      expect(typing.isNumericScalar(n), e.label).toBe(
        ['abstractInt', 'abstractFloat', 'f32', 'f16', 'i32', 'u32'].includes(s.type),
      );
      expect(typing.concretize(n), e.label).toBe(
        n === wgsir.abstractInt ? wgsir.i32 : n === wgsir.abstractFloat ? wgsir.f32 : n,
      );
    }
  });

  it('vector and matrix schemas use the shared nodes', () => {
    for (const e of [...Object.values(vectors), ...Object.values(matrices)]) {
      const n = node(e) as wgsir.VectorTypeNode;
      const canonical = typing.isVector(n)
        ? vecOf(typing.componentCount(n), n[1])
        : matOf(
            typing.matrixColumns(n as wgsir.MatrixTypeNode),
            typing.matrixRows(n as wgsir.MatrixTypeNode),
            wgsir.f32,
          );
      expect(canonical).toBe(n);
    }
    expect(node(d.location(0, d.vec2f))).toBe(node(d.vec2f));
    expect(node(d.unorm8x4)).toBe(node(d.vec4f));
  });

  it('type equality matches nominal schema equality, except for structural composites', () => {
    for (const a of entries) {
      for (const b of entries) {
        if (a.implicit || b.implicit) continue;
        const schemaEq = schemasEqualNominally(a.schema as d.AnyData, b.schema as d.AnyData);
        const nodeEq = typing.typesEqual(node(a.schema), node(b.schema));
        expect(nodeEq, `${a.label} == ${b.label}`).toBe(schemaEq);
      }
    }
  });

  it('distinguishes arrays, atomics and pointers with different parameters', () => {
    for (const a of entries) {
      const src = node(a.schema);
      if (!typing.isPtr(src) && !typing.isArray(src) && !typing.isAtomic(src)) continue;
      for (const b of entries) {
        const dest = node(b.schema);
        const target = typing.isArray(src) && typing.isPtr(dest) ? dest[2] : dest;
        if (
          typeof target === 'number' ||
          typeof src === 'number' ||
          src[0] !== target[0] ||
          typing.typesEqual(src, target)
        )
          continue;
        expect(
          typing.bestConversion([src], [dest], +a.implicit),
          `${a.label} -> ${b.label}`,
        ).toBeUndefined();
      }
    }
  });

  it('finds no common type for implicit pointers to a scalar and a vector', () => {
    const ptrs = entries.filter((e) => e.implicit).map((e) => node(e.schema));
    for (const pair of [ptrs, ptrs.toReversed()]) {
      for (const tail of [[], [wgsir.abstractInt], [wgsir.abstractFloat], [wgsir.f32]] as const) {
        expect(typing.bestConversion([...pair, ...tail], undefined, 3)).toBeUndefined();
      }
    }
  });

  it('converting to one target equals the best conversion with one candidate', () => {
    for (const a of entries) {
      for (const b of entries) {
        if (b.implicit) continue;
        for (const c of [undefined, ...numeric]) {
          const ins = c ? [a, c] : [a];
          const mask = a.implicit ? 1 : 0;
          const types = ins.map((e) => node(e.schema));
          expect(typing.convertTo(types, node(b.schema), mask)).toStrictEqual(
            typing.bestConversion(types, [node(b.schema)], mask),
          );
        }
      }
    }
  });

  it('checks both orders of every matrix and vector product', () => {
    for (const matrix of Object.values(matrices)) {
      const m = node(matrix) as wgsir.MatrixTypeNode;
      for (const vector of Object.values(vectors)) {
        const v = node(vector) as wgsir.VectorTypeNode;
        for (const [lhs, rhs] of [
          [m, v],
          [v, m],
        ] as const) {
          if (v === typing.matrixColumnType(m)) {
            expect(typing.mulSignature(lhs, rhs).returnType).toBe(v);
          } else {
            expect(() => typing.mulSignature(lhs, rhs)).toThrow(typing.SignatureError);
          }
        }
      }
    }
  });

  it('unifies float and integer families and preserves reduction precision', () => {
    const { f16, f32, u32, abstractInt, abstractFloat } = wgsir;
    expect(
      typing.unifyRestrictedSignature([abstractInt], typing.anyConcreteInteger).returnType,
    ).toBe(wgsir.i32);
    expect(typing.unifyStrict([f32], [u32])).toBeUndefined();
    expect(typing.unify([f32], [u32])).toEqual([u32]);
    expect(typing.variadicUnifySignature([abstractInt, abstractFloat, f32])).toEqual({
      argTypes: [f32, f32, f32],
      returnType: f32,
    });
    for (const type of typing.anyFloat) {
      // WGSL keeps `length` of an abstract float abstract
      expect(typing.floatReductionSignature([type, type]).returnType).toBe(
        typing.componentOf(type) === f16 ? f16 : type === abstractFloat ? abstractFloat : f32,
      );
    }
  });

  it('swizzles, member, index and column access', () => {
    for (const [label, schema] of Object.entries(vectors)) {
      for (const comps of ['x', 'xy', 'xyz', 'xyzw', 'rgba'.slice(0, 2)]) {
        const component = (node(schema) as wgsir.VectorTypeNode)[1];
        expect(
          typing.swizzleType(node(schema) as wgsir.VectorTypeNode, comps.length),
          `${label}.${comps}`,
        ).toBe(comps.length === 1 ? component : vecOf(comps.length as 2 | 3 | 4, component));
      }
      expect(typing.indexType(node(schema))).toBe(node((schema as d.Vec3f).primitive));
    }
    const columns = { mat2x2f: d.vec2f, mat3x3f: d.vec3f, mat4x4f: d.vec4f };
    for (const [label, schema] of Object.entries(matrices)) {
      const column = node(columns[label as keyof typeof columns]);
      expect(typing.matrixColumnType(node(schema) as wgsir.MatrixTypeNode)).toBe(column);
      expect(typing.indexType(node(schema))).toBe(column);
    }
    for (const struct of [StructA, StructC]) {
      for (const [key, prop] of Object.entries(struct.propTypes)) {
        const inner = (prop as { inner?: BaseData }).inner ?? prop;
        expect(typing.memberType(node(struct) as wgsir.StructTypeNode, key)).toBe(node(inner));
      }
      expect(typing.memberType(node(struct) as wgsir.StructTypeNode, 'missing')).toBeUndefined();
    }
    const arr = d.arrayOf(StructA, 3);
    expect(typing.indexType(node(arr))).toBe(node(StructA));
    expect(typing.indexType(node(d.ptrFn(arr) as Ptr))).toBe(node(StructA));
    expect(typing.arrayLengthType(node(arr) as wgsir.ArrayTypeNode)).toBe(wgsir.abstractInt);
    expect(typing.arrayLengthType(node(d.arrayOf(d.f32, 0)) as wgsir.ArrayTypeNode)).toBe(
      wgsir.u32,
    );
  });

  it('size and alignment', () => {
    const storable = [
      ...Object.values(scalars).filter((s) => !(s as { type: string }).type.startsWith('abstract')),
      ...Object.values(vectors),
      ...Object.values(matrices),
      StructA,
      StructC,
      d.arrayOf(StructC, 3),
      d.arrayOf(d.vec3f, 5),
      d.arrayOf(d.mat3x3f, 2),
      d.struct({ a: d.u32, b: d.mat3x3f, c: d.arrayOf(d.vec3h, 3), d: d.f16 }),
      d.struct({ inner: StructC, last: d.size(12, d.f32) }),
      d.atomic(d.u32),
    ];
    for (const schema of storable) {
      expect(sizeOf(node(schema)), String(schema)).toBe(schemaSizeOf(schema));
      expect(alignOf(node(schema)), String(schema)).toBe(schemaAlignmentOf(schema));
    }
  });
});

describe('rules beyond the schema rules', () => {
  const { arrayKind, ptrKind, bufferKind, abstractInt, abstractFloat, u32, f32, i32, f16, bool } =
    wgsir;
  const vec3f = vecOf(3, f32);
  const vec2f = vecOf(2, f32);

  it('arrays convert like their elements, with the same count', () => {
    const conv = typing.conversion([arrayKind, abstractInt, 4], [arrayKind, u32, 4], false);
    expect(typing.rankOf(conv)).toBe(4);
    expect(typing.actionOf(conv)).toBe(typing.ACTION_ABSTRACT_CAST);
    expect(typing.conversion([arrayKind, abstractInt, 4], [arrayKind, u32, 3], true)).toBe(
      typing.NO_CONVERSION,
    );
    expect(typing.conversion([arrayKind, i32, 2], [arrayKind, u32, 2], false)).toBe(
      typing.NO_CONVERSION,
    );
    // Structs only cast one into another at the top level, not as array elements. The cast is
    // TypeGPU's, WGSL has no struct conversions.
    const A = node(StructA);
    const B = node(StructB);
    expect(typing.conversion(A, B, false)).toBe(typing.NO_CONVERSION);
    expect(typing.actionOf(typing.conversion(A, B, true))).toBe(typing.ACTION_CAST);
    expect(typing.conversion([arrayKind, A, 2], [arrayKind, B, 2], false)).toBe(
      typing.NO_CONVERSION,
    );
  });

  it('override-sized arrays are one type exactly when they name the same override', () => {
    const n: wgsir.OverrideDecl = [wgsir.overrideKind, u32, 'n', undefined, []];
    const twice: wgsir.ExprNode = [wgsir.binaryKind, u32, '*', n, [wgsir.literalKind, u32, 2]];
    const sameTwice: wgsir.ExprNode = [wgsir.binaryKind, u32, '*', n, [wgsir.literalKind, u32, 2]];
    const array: wgsir.ArrayTypeNode = [arrayKind, f32, twice];
    expect(typing.typesEqual([arrayKind, f32, n], [arrayKind, f32, n])).toBe(true);
    // WGSL: an override-expression that isn't an identifier makes a new type at each occurrence,
    // even when two array nodes share the expression node. One array node is one occurrence.
    expect(typing.typesEqual([arrayKind, f32, twice], [arrayKind, f32, twice])).toBe(false);
    expect(typing.typesEqual(array, array)).toBe(true);
    expect(typing.typesEqual([arrayKind, f32, twice], [arrayKind, f32, sameTwice])).toBe(false);
    expect(typing.typesEqual([arrayKind, f32, n], [arrayKind, u32, n])).toBe(false);
    expect(typing.conversion([arrayKind, f32, n], [arrayKind, f32, n], false)).toBe(0);
    expect(typing.arrayLengthType([arrayKind, f32, n])).toBe(u32);
  });

  it('pointers, atomics and textures only convert to an equal type', () => {
    const fnF32 = typing.pointerTo(f32, 'function', 'read_write');
    expect(typing.conversion(fnF32, typing.pointerTo(f32, 'function', 'read_write'), true)).toBe(0);
    expect(typing.conversion(fnF32, typing.pointerTo(f32, 'storage', 'read_write'), true)).toBe(
      typing.NO_CONVERSION,
    );
    expect(typing.conversion(node(d.atomic(d.u32)), node(d.atomic(d.i32)), true)).toBe(
      typing.NO_CONVERSION,
    );
    const tex = [wgsir.texture2dKind, f32] as const;
    expect(typing.conversion(tex, [wgsir.texture2dKind, f32], false)).toBe(0);
    expect(typing.conversion(tex, [wgsir.texture2dKind, u32], false)).toBe(typing.NO_CONVERSION);
    // ...except under the old generator's rule, kept as a separate predicate
  });

  it('buffer views take any large enough memory in the same address space', () => {
    const view = (size: number) => typing.pointerTo([bufferKind, size], 'storage', 'read');
    const data = typing.pointerTo([arrayKind, f32, 4], 'storage', 'read');
    expect(bufferViewAccepts(data, view(16))).toBe(true);
    expect(bufferViewAccepts(data, view(0))).toBe(true);
    expect(bufferViewAccepts(data, view(32))).toBe(false);
    expect(bufferViewAccepts(view(32), view(16))).toBe(true);
    expect(
      bufferViewAccepts(typing.pointerTo([arrayKind, f32, 4], 'function', 'read'), view(16)),
    ).toBe(false);
  });

  it('abstract vectors and matrices', () => {
    const vec3ai = vecOf(3, abstractInt);
    const vec3af = vecOf(3, abstractFloat);
    expect(typing.isAbstract(vec3ai)).toBe(true);
    expect(typing.isAbstract(vec3f)).toBe(false);
    expect(typing.concretize(vec3ai)).toBe(vecOf(3, i32));
    expect(typing.concretize(vec3af)).toBe(vec3f);
    expect(typing.concretize(matOf(2, 3, abstractFloat))).toBe(matOf(2, 3, f32));
    expect(typing.concretize([arrayKind, vec3ai, 2])).toStrictEqual([arrayKind, vecOf(3, i32), 2]);
    expect(typing.rankOf(typing.conversion(vec3ai, vec3f, false))).toBe(6);
    expect(typing.rankOf(typing.conversion(vec3af, vec3f, false))).toBe(1);
    expect(typing.conversion(vec3af, vecOf(3, i32), false)).toBe(typing.NO_CONVERSION);
    expect(
      typing.rankOf(typing.conversion(matOf(2, 2, abstractFloat), matOf(2, 2, f32), false)),
    ).toBe(1);
    expect(typing.addSignature(vec3ai, vec3f)).toStrictEqual({
      argTypes: [vec3f, vec3f],
      returnType: vec3f,
    });
    expect(typing.addSignature(vec3ai, abstractFloat).returnType).toBe(vec3af);
    expect(typing.addSignature(vec3ai, f32).returnType).toBe(vec3f);
    expect(() => typing.addSignature(vecOf(3, i32), vec3f)).toThrow(typing.SignatureError);
    expect(typing.swizzleType(vec3ai, 2)).toBe(vecOf(2, abstractInt));
    expect(typing.bestConversion([vec3ai, vec3af])?.targetType).toBe(vec3af);
  });

  it('matrix products check dimensions', () => {
    const mat2x3 = matOf(2, 3, f32); // 2 columns of vec3f
    expect(typing.mulSignature(mat2x3, vec2f).returnType).toBe(vec3f);
    expect(typing.mulSignature(vec3f, mat2x3).returnType).toBe(vec2f);
    expect(() => typing.mulSignature(mat2x3, vec3f)).toThrow(/dimension/);
    expect(() => typing.mulSignature(vec2f, mat2x3)).toThrow(/dimension/);
    expect(() => typing.mulSignature(node(d.mat3x3f), node(d.vec3i))).toThrow(/component/);
    expect(() => typing.mulSignature(node(d.mat3x3f), node(d.vec3h))).toThrow(/component/);
    expect(typing.mulSignature(matOf(3, 2, f32), mat2x3).returnType).toBe(matOf(2, 2, f32));
    expect(() => typing.mulSignature(mat2x3, mat2x3)).toThrow(/dimension/);
    expect(typing.mulSignature(node(d.mat3x3f), vecOf(3, abstractFloat))).toStrictEqual({
      argTypes: [node(d.mat3x3f), vec3f],
      returnType: vec3f,
    });
  });

  it('WGSL operators', () => {
    const bin = typing.binarySignature;
    expect(bin('/', i32, i32).returnType).toBe(i32);
    expect(typing.divSignature(i32, i32).returnType).toBe(f32);
    expect(bin('%', vec3f, f32).returnType).toBe(vec3f);
    expect(() => bin('/', bool, bool)).toThrow(typing.SignatureError);
    expect(bin('<', vec3f, vec3f).returnType).toBe(vecOf(3, bool));
    expect(bin('<', abstractInt, f32)).toStrictEqual({ argTypes: [f32, f32], returnType: bool });
    expect(() => bin('<', vec3f, f32)).toThrow(/same type/);
    expect(() => bin('<', bool, bool)).toThrow(/equality/);
    expect(bin('==', bool, bool).returnType).toBe(bool);
    expect(bin('&', u32, abstractInt).returnType).toBe(u32);
    expect(() => bin('&', f32, f32)).toThrow(/integers/);
    expect(bin('<<', vecOf(2, i32), vecOf(2, u32)).returnType).toBe(vecOf(2, i32));
    // An abstract shift stays abstract in a const-expression (`const x = 1 << 40u;`), and
    // becomes i32 when an operand is only known at run time
    expect(bin('<<', abstractInt, abstractInt)).toStrictEqual({
      argTypes: [abstractInt, u32],
      returnType: abstractInt,
    });
    expect(bin('<<', abstractInt, u32, true)).toStrictEqual({
      argTypes: [i32, u32],
      returnType: i32,
    });
    expect(() => bin('<<', i32, i32)).toThrow(/unsigned/);
    expect(() => bin('&&', bool, i32)).toThrow(/bool/);
    const un = typing.unarySignature;
    expect(un('-', vec3f).returnType).toBe(vec3f);
    expect(() => un('-', u32)).toThrow(typing.SignatureError);
    expect(un('!', vecOf(2, bool)).returnType).toBe(vecOf(2, bool));
    expect(() => un('!', f32)).toThrow(typing.SignatureError);
    expect(un('~', vecOf(4, u32)).returnType).toBe(vecOf(4, u32));
    expect(un('*', typing.pointerTo(f32, 'private', 'read_write')).returnType).toBe(f32);
    expect(() => un('*', f32)).toThrow(/pointer/);
  });

  it('constructor signatures', () => {
    // TypeGPU casts every argument to the component, member or element type. The result is
    // checked by the WGSL rule, so `vec3f(vec2i, f32)` becomes `vec3f(vec2f(...), f32)`.
    const sig = typing.castConstructorSignature;
    const wgsl = typing.constructorSignature;
    expect(sig(u32, [abstractFloat]).argTypes).toStrictEqual([abstractFloat]);
    expect(wgsl(u32, [abstractFloat]).argTypes).toStrictEqual([abstractFloat]);
    expect(sig(vec3f, [abstractInt, node(d.vec2i)]).argTypes).toStrictEqual([f32, vec2f]);
    expect(() => wgsl(vec3f, [abstractInt, node(d.vec2i)])).toThrow(typing.SignatureError);
    expect(wgsl(vec3f, [abstractInt, vecOf(2, abstractInt)]).argTypes).toStrictEqual([f32, vec2f]);
    expect(sig(vec3f, [i32]).argTypes).toStrictEqual([f32]);
    expect(() => wgsl(vec3f, [i32])).toThrow(typing.SignatureError);
    expect(wgsl(vec3f, [node(d.vec3i)]).argTypes).toStrictEqual([node(d.vec3i)]);
    expect(sig(vec3f, []).argTypes).toStrictEqual([]);
    expect(() => sig(vec3f, [i32, i32])).toThrow(typing.SignatureError);
    expect(() => sig(u32, [i32, i32])).toThrow(typing.SignatureError);
    const mat2 = node(d.mat2x2f);
    expect(sig(mat2, [mat2]).argTypes).toStrictEqual([mat2]);
    expect(sig(mat2, [vec2f, vec2f]).argTypes).toStrictEqual([vec2f, vec2f]);
    expect(() => sig(mat2, [vec3f, f32])).toThrow(typing.SignatureError);
    expect(sig(node(StructC), [f32, i32, f16]).argTypes).toStrictEqual([vec3f, u32, vecOf(2, f16)]);
    expect(() => wgsl(node(StructC), [f32, i32, f16])).toThrow(typing.SignatureError);
    expect(() => sig(node(StructC), [f32])).toThrow(/3 arguments/);
    expect(sig([arrayKind, f32, 2], [abstractInt, i32]).argTypes).toStrictEqual([f32, f32]);
    expect(() => wgsl([arrayKind, f32, 2], [abstractInt, i32])).toThrow(typing.SignatureError);
    expect(() => sig([arrayKind, f32, 2], [f32])).toThrow(/element count/);
    expect(
      wgsl([arrayKind, abstractFloat, 2], [abstractInt, abstractFloat]).argTypes,
    ).toStrictEqual([abstractFloat, abstractFloat]);
    expect(() => wgsl([arrayKind, abstractFloat, 2], [abstractInt, abstractInt])).toThrow(
      /infer another/,
    );
    expect(wgsl(vecOf(2, abstractFloat), [abstractInt, abstractFloat]).returnType).toBe(
      vecOf(2, abstractFloat),
    );
    expect(() => wgsl(vecOf(2, abstractFloat), [abstractInt, abstractInt])).toThrow(
      /infer another/,
    );
    expect(
      wgsl(matOf(2, 2, abstractFloat), [abstractInt, abstractInt, abstractInt, abstractInt])
        .returnType,
    ).toBe(matOf(2, 2, abstractFloat));
  });

  it('the unknown type converts to nothing and never validates', () => {
    expect(typing.conversion(wgsir.unknownType, wgsir.unknownType, true)).toBe(
      typing.NO_CONVERSION,
    );
    expect(typing.bestConversion([wgsir.unknownType, f32])).toBeUndefined();
    expect(() => assertValidNode([wgsir.letKind, wgsir.unknownType, 'x', one])).toThrow(
      /not known yet/,
    );
  });

  it('open structs grow until closed, and only closed ones validate', () => {
    const io = openStruct('Inputs');
    expect(isOpenStruct(io)).toBe(true);
    const expr: wgsir.ExprNode = [wgsir.paramKind, io, 'in', []];
    addMember(io, ['pos', vec3f, [[wgsir.builtinKind, 'position']]]);
    expect(typing.memberType(io, 'pos')).toBe(vec3f);
    expect(() => assertValidNode(expr)).toThrow(/still open/);
    addMember(io, ['uv', vec2f, [[wgsir.locationKind, 0]]]);
    expect(closeStruct(io)).toBe(io);
    expect(() => addMember(io, ['late', f32, []])).toThrow(/closed/);
    expect(() => assertValidNode(expr)).not.toThrow();
    expect(typing.typesEqual(io, openStruct('Inputs'))).toBe(false);
    expect(() => assertValidNode([wgsir.structKind, 'Empty', []])).toThrow(/at least one member/);
  });
});

const one: wgsir.ExprNode = [wgsir.literalKind, wgsir.f32, 1];

it('keeps inferred private initializers stable when the printed type becomes explicit', () => {
  roundTrip('var<private> a = 2 / 3; var<private> b = vec2(1) + vec2(2.);');
});

describe('argumentConversion', () => {
  const ptr = (size: number, access: wgsir.AccessMode = 'read_write'): wgsir.PtrTypeNode => [
    wgsir.ptrKind,
    'storage',
    [wgsir.bufferKind, size],
    access,
  ];

  it('passes a pointer to a buffer for a smaller or runtime-sized one at rank 1', () => {
    expect(typing.rankOf(typing.argumentConversion(ptr(32), ptr(16)))).toBe(1);
    expect(typing.rankOf(typing.argumentConversion(ptr(32), ptr(0)))).toBe(1);
    expect(typing.argumentConversion(ptr(32), ptr(32))).toBe(0);
  });

  it('rejects a larger buffer, a runtime-sized source and a different access', () => {
    expect(typing.argumentConversion(ptr(16), ptr(32))).toBe(typing.NO_CONVERSION);
    expect(typing.argumentConversion(ptr(0), ptr(16))).toBe(typing.NO_CONVERSION);
    expect(typing.argumentConversion(ptr(32, 'read'), ptr(16))).toBe(typing.NO_CONVERSION);
  });
});
