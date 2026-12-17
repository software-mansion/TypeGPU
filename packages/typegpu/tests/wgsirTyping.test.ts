import { writeFileSync } from 'node:fs';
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
import {
  getBestConversion,
  unify as schemaUnify,
  unifyStrict as schemaUnifyStrict,
} from '../src/tgsl/conversion.ts';
import { concretize as schemaConcretize } from '../src/tgsl/generationHelpers.ts';
import { Swizzle } from '../src/tgsl/swizzle.ts';
import { snip } from '../src/data/snippet.ts';
import { implicitFrom, ptrFn } from '../src/data/ptr.ts';
import { sizeOf as schemaSizeOf } from '../src/data/sizeOf.ts';
import { alignmentOf as schemaAlignmentOf } from '../src/data/alignmentOf.ts';
import { schemasEqualNominally } from '../src/data/schemasEqual.ts';
import {
  binaryArithmeticSignature,
  binaryDivSignature,
  binaryMulSignature,
  bitShiftSignature,
} from '../src/std/operators.ts';
import { unifyRestrictedSignature } from '../src/std/signatures.ts';
import { floatReduction, variadicUnifySignature } from '../src/std/numeric.ts';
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
  { label: 'implicit ptr<function,f32>', schema: implicitFrom(ptrFn(d.f32)), implicit: true },
  { label: 'implicit ptr<function,vec3f>', schema: implicitFrom(ptrFn(d.vec3f)), implicit: true },
];

const numeric = entries.filter(
  (e) => e.label in scalars || e.label in vectors || e.label in matrices,
);

const node = (schema: BaseData) => {
  const n = wgsir.nodeOf(schema);
  if (n === undefined) throw new Error(`No node for ${String(schema)}`);
  return n;
};

const actionNames = ['none', 'ref', 'deref', 'cast', 'abstract-cast'];

const disagreements: { area: string; input: string; schema: string; node: string }[] = [];

function show(x: unknown): string {
  return JSON.stringify(x);
}

/**
 * Known classes of disagreement, each a finding about the schema rules:
 * - the schema rules compare arrays, pointers and atomics by their type tag only, so
 *   `array<f32, 4>` converts to `array<u32, 8>` with rank 0,
 * - `mat * vec` and `vec * mat` don't check dimensions or component types in the schema rules,
 * - a pointer to a `d.buffer` accepts large enough memory, which `layout.ts` checks on its own,
 *   and only with the same access mode,
 * - the schema rules take a reference to an abstract value,
 * - the schema operator signatures include some that WGSL has no overload for (`mat + f32`,
 *   arithmetic on booleans), and the std shift reports a scalar amount its lowering splats,
 * - `length` of an abstract float is abstract in WGSL, and `max` with no common type passes its
 *   arguments through in the schema rule.
 */
function explain(labels: string[]): string | undefined {
  const kinds = labels.map((l) => l.replace(/^implicit /, '').split(/[<#]/)[0]);
  if (kinds.some((k) => k === 'array' || k === 'ptr' || k === 'atomic')) {
    return 'type tag comparison';
  }
  return undefined;
}

describe('node typing agrees with the schema rules', () => {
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
      expect(typing.concretize(n), e.label).toBe(node(schemaConcretize(e.schema)));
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
        if (schemaEq !== nodeEq) {
          disagreements.push({
            area: 'equality',
            input: `${a.label} == ${b.label}`,
            schema: String(schemaEq),
            node: String(nodeEq),
          });
        }
      }
    }
  });

  it('single conversions (all pairs)', () => {
    for (const src of entries) {
      for (const dest of entries) {
        if (dest.implicit) continue;
        const schemaResult = getBestConversion([src.schema], [dest.schema]);
        const nodeResult = typing.bestConversion(
          [node(src.schema)],
          [node(dest.schema)],
          src.implicit ? 1 : 0,
        );
        const s = schemaResult
          ? `${actionNames.indexOf(schemaResult.actions[0]?.action ?? '')} ${show(node(schemaResult.targetType))}`
          : 'none';
        const n = nodeResult
          ? `${typing.actionOf(nodeResult.conversions[0] as number)} ${show(nodeResult.targetType)}`
          : 'none';
        if (s !== n) {
          const input = `${src.label} -> ${dest.label}`;
          const srcNode = node(src.schema);
          const destNode = node(dest.schema);
          const why =
            typing.isPtr(srcNode) && typing.isPtr(destNode) && bufferViewAccepts(srcNode, destNode)
              ? 'buffer view rule, now in layout.ts'
              : typing.isPtr(srcNode) &&
                  typing.isPtr(destNode) &&
                  bufferViewAccepts(srcNode, [destNode[0], destNode[1], destNode[2], srcNode[3]])
                ? 'buffer view of memory with another access mode'
                : typing.isAbstract(srcNode) && typing.isPtr(destNode)
                  ? 'reference to an abstract value'
                  : explain([src.label, dest.label]);
          disagreements.push({
            area: `conversion${why ? ` (${why})` : ''}`,
            input,
            schema: s,
            node: n,
          });
          expect(why, `${input}: schema ${s}, node ${n}`).toBeDefined();
        }
      }
    }
  });

  it('best common type of pairs and triples, with and without candidate sets', () => {
    const restricts: [string, BaseData[] | undefined][] = [
      ['none', undefined],
      [
        'anyFloat',
        [d.f32, d.f16, d.abstractFloat, d.vec2f, d.vec3f, d.vec4f, d.vec2h, d.vec3h, d.vec4h],
      ],
      ['anyConcreteInteger', [d.i32, d.u32, d.vec2i, d.vec3i, d.vec4i, d.vec2u, d.vec3u, d.vec4u]],
      ['index', [d.u32, d.i32]],
      ['f32 first', [d.f32, d.i32, d.u32]],
      ['u32 first', [d.u32, d.f32]],
    ];
    const pool = [...numeric, ...entries.filter((e) => e.implicit)];
    let checked = 0;
    for (const [restrictLabel, restrict] of restricts) {
      for (const a of pool) {
        for (const b of pool) {
          for (const c of [undefined, ...numeric.filter((e) => e.label in scalars)]) {
            const ins = c ? [a, b, c] : [a, b];
            const mask = ins.reduce((m, e, i) => m | ((e.implicit ? 1 : 0) << i), 0);
            const schemaResult = getBestConversion(
              ins.map((e) => e.schema),
              restrict,
            );
            const nodeResult = typing.bestConversion(
              ins.map((e) => node(e.schema)),
              restrict?.map(node),
              mask,
            );
            checked++;
            const s = schemaResult
              ? `${show(node(schemaResult.targetType))} ${schemaResult.actions.map((x) => actionNames.indexOf(x.action)).join(',')} ${Boolean(schemaResult.hasImplicitConversions)}`
              : 'none';
            const n = nodeResult
              ? `${show(nodeResult.targetType)} ${nodeResult.conversions.map(typing.actionOf).join(',')} ${nodeResult.hasImplicitConversions}`
              : 'none';
            if (n !== s) {
              const input = `${ins.map((e) => e.label).join(', ')} in ${restrictLabel}`;
              // The schema rules take a reference to an abstract value (`&1`), which needs a
              // conversion to a variable first
              const refToAbstract = schemaResult?.actions.some(
                (x, i) => x.action === 'ref' && typing.isAbstract(node((ins[i] as Entry).schema)),
              );
              const why = refToAbstract
                ? 'reference to an abstract value'
                : explain(ins.map((e) => e.label));
              disagreements.push({
                area: `common type${why ? ` (${why})` : ''}`,
                input,
                schema: s,
                node: n,
              });
              expect(why, `${input}: schema ${s}, node ${n}`).toBeDefined();
            }

            if (!ins.some((e) => e.implicit)) {
              const su = schemaUnify(
                ins.map((e) => e.schema),
                restrict,
              );
              const nu = typing.unify(
                ins.map((e) => node(e.schema)),
                restrict?.map(node),
              );
              expect(show(nu), 'unify').toBe(show(su?.map(node)));
              const ss = schemaUnifyStrict(
                ins.map((e) => e.schema),
                restrict,
              );
              const ns = typing.unifyStrict(
                ins.map((e) => node(e.schema)),
                restrict?.map(node),
              );
              expect(show(ns), 'unifyStrict').toBe(show(ss?.map(node)));
            }
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(30000);
  });

  it('converting to one target equals the best conversion with one candidate', () => {
    for (const a of entries) {
      for (const b of entries) {
        if (b.implicit) continue;
        for (const c of [undefined, ...numeric]) {
          const ins = c ? [a, c] : [a];
          const mask = a.implicit ? 1 : 0;
          const types = ins.map((e) => node(e.schema));
          expect(show(typing.convertTo(types, node(b.schema), mask))).toBe(
            show(typing.bestConversion(types, [node(b.schema)], mask)),
          );
        }
      }
    }
  });

  it('binary operator signatures', () => {
    const sigs = [
      ['add', '+', binaryArithmeticSignature, typing.addSignature],
      ['mul', '*', binaryMulSignature, typing.mulSignature],
      ['div', '/', binaryDivSignature, typing.divSignature],
      ['bitShift', '<<', bitShiftSignature, typing.bitShiftSignature],
    ] as const;
    for (const [name, op, schemaSig, nodeSig] of sigs) {
      for (const a of numeric) {
        for (const b of numeric) {
          let s: string;
          let n: string;
          try {
            const r = schemaSig(a.schema, b.schema);
            s = show([r.argTypes.map((t) => node(t)), node(r.returnType)]);
          } catch {
            s = 'throws';
          }
          try {
            const r = nodeSig(node(a.schema), node(b.schema));
            n = show([r.argTypes, r.returnType]);
          } catch {
            n = 'throws';
          }
          if (n === s) continue;
          const product =
            name === 'mul' &&
            (a.label.startsWith('mat') || b.label.startsWith('mat')) &&
            a.label.slice(0, 3) !== b.label.slice(0, 3);
          // The node signatures end in the WGSL rule, the schema ones can return a signature
          // that WGSL has no overload for
          let noOverload = false;
          if (n === 'throws') {
            const r = schemaSig(a.schema, b.schema);
            try {
              typing.binarySignature(
                op,
                node(r.argTypes[0] as BaseData),
                node(r.argTypes[1] as BaseData),
              );
            } catch {
              noOverload = true;
            }
          }
          // WGSL shifts a vector by a vector, the std lowering splats a scalar amount
          const splat =
            name === 'bitShift' &&
            typing.isVector(node(a.schema)) &&
            !typing.isVector(node(b.schema));
          const why = product
            ? 'matrix product checks'
            : noOverload
              ? 'no WGSL overload for the schema signature'
              : splat
                ? 'splatted shift amount'
                : undefined;
          disagreements.push({
            area: `signature${why ? ` (${why})` : ''}`,
            input: `${name}(${a.label}, ${b.label})`,
            schema: s,
            node: n,
          });
          expect(why, `${name}(${a.label}, ${b.label}): schema ${s}, node ${n}`).toBeDefined();
        }
      }
    }
  });

  it('restricted std signatures', () => {
    const sets = [
      [
        'anyFloat',
        [d.f32, d.f16, d.abstractFloat, d.vec2f, d.vec3f, d.vec4f, d.vec2h, d.vec3h, d.vec4h],
        typing.anyFloat,
      ],
      [
        'anyConcreteInteger',
        [d.i32, d.u32, d.vec2i, d.vec3i, d.vec4i, d.vec2u, d.vec3u, d.vec4u],
        typing.anyConcreteInteger,
      ],
    ] as const;
    for (const [label, schemaSet, nodeSet] of sets) {
      expect(nodeSet).toStrictEqual(schemaSet.map(node));
      const schemaSig = unifyRestrictedSignature(schemaSet as unknown as BaseData[]);
      for (const a of numeric) {
        for (const b of [undefined, ...numeric]) {
          const args = b ? [a, b] : [a];
          let s: string;
          let n: string;
          try {
            const r = schemaSig(...args.map((e) => e.schema));
            s = show([r.argTypes.map((t: BaseData) => node(t)), node(r.returnType)]);
          } catch {
            s = 'throws';
          }
          try {
            const r = typing.unifyRestrictedSignature(
              args.map((e) => node(e.schema)),
              nodeSet,
            );
            n = show([r.argTypes, r.returnType]);
          } catch {
            n = 'throws';
          }
          expect(n, `${label}(${args.map((e) => e.label).join(', ')})`).toBe(s);
        }
      }
    }
    const families = [
      ['floatReduction', floatReduction, typing.floatReductionSignature],
      ['variadicUnify', variadicUnifySignature, typing.variadicUnifySignature],
    ] as const;
    for (const [label, schemaSig, nodeSig] of families) {
      for (const a of numeric) {
        for (const b of [undefined, ...numeric]) {
          const args = b ? [a, b] : [a];
          let s: string;
          let n: string;
          try {
            const r = schemaSig(...args.map((e) => e.schema));
            s = show([r.argTypes.map((t: BaseData) => node(t)), node(r.returnType)]);
          } catch {
            s = 'throws';
          }
          let abstractResult = false;
          try {
            const r = nodeSig(args.map((e) => node(e.schema)));
            n = show([r.argTypes, r.returnType]);
            abstractResult = typing.isAbstract(r.returnType);
          } catch {
            n = 'throws';
          }
          if (n === s) continue;
          // WGSL keeps `length` and `distance` of abstract floats abstract, the schema rule
          // returns f32. And with no common type, the schema rule passes the arguments through
          // unchanged (WGSL rejects the call), the node rule throws.
          const why =
            label === 'floatReduction' && abstractResult
              ? 'abstract float result'
              : label === 'variadicUnify' && n === 'throws'
                ? 'no common type'
                : undefined;
          disagreements.push({
            area: `std family${why ? ` (${why})` : ''}`,
            input: `${label}(${args.map((e) => e.label).join(', ')})`,
            schema: s,
            node: n,
          });
          expect(
            why,
            `${label}(${args.map((e) => e.label).join(', ')}): schema ${s}, node ${n}`,
          ).toBeDefined();
        }
      }
    }
  });

  it('swizzles, member, index and column access', () => {
    for (const [label, schema] of Object.entries(vectors)) {
      for (const comps of ['x', 'xy', 'xyz', 'xyzw', 'rgba'.slice(0, 2)]) {
        const sw = new Swizzle(snip('v', schema, 'runtime', false), comps);
        // The same node, not just an equal one, so the identity check settles it
        expect(
          typing.swizzleType(node(schema) as wgsir.VectorTypeNode, comps.length),
          `${label}.${comps}`,
        ).toBe(node(sw.dataType));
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

  it('writes the disagreements', () => {
    const out = process.env.TYPING_DISAGREEMENTS;
    if (out) {
      writeFileSync(out, JSON.stringify(disagreements, null, 2));
    }
    const areas: Record<string, number> = {};
    for (const x of disagreements) areas[x.area] = (areas[x.area] ?? 0) + 1;
    expect(areas).toMatchInlineSnapshot(`
      {
        "common type (reference to an abstract value)": 22,
        "common type (type tag comparison)": 4,
        "conversion (buffer view of memory with another access mode)": 2,
        "conversion (buffer view rule, now in layout.ts)": 3,
        "conversion (reference to an abstract value)": 7,
        "conversion (type tag comparison)": 111,
        "signature (matrix product checks)": 84,
        "signature (no WGSL overload for the schema signature)": 143,
        "signature (splatted shift amount)": 42,
        "std family (abstract float result)": 6,
        "std family (no common type)": 562,
      }
    `);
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
    expect(typing.legacyTagCompatible(fnF32, typing.pointerTo(vec3f, 'storage', 'read'))).toBe(
      true,
    );
    expect(typing.legacyTagCompatible(tex, [wgsir.texture2dKind, u32])).toBe(true);
    expect(typing.legacyTagCompatible(vec3f, vec2f)).toBe(false);
    expect(typing.legacyTagCompatible(node(StructA), node(StructB))).toBe(false);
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
