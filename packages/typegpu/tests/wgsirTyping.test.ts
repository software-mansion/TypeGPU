import { writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { d } from 'typegpu';
import * as wgsir from '../src/wgsir/index.ts';
import * as typing from '../src/wgsir/typing.ts';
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
import { unifyRestrictedSignature } from '../src/std/numeric.ts';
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
 * - casting one struct into another is allowed between any two struct schemas, intrinsic
 *   result structs included, while nodes keep intrinsic structs apart.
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

  it('vector and matrix nodes are structurally the canonical ones', () => {
    for (const e of [...Object.values(vectors), ...Object.values(matrices)]) {
      const n = node(e) as wgsir.VectorTypeNode;
      const canonical = typing.isVector(n)
        ? typing.vecOf(typing.componentCount(n), n[1] as wgsir.ScalarTypeNode)
        : typing.matOf(
            typing.matrixColumns(n as wgsir.MatrixTypeNode),
            typing.matrixRows(n as wgsir.MatrixTypeNode),
            wgsir.f32,
          );
      expect(canonical).toStrictEqual(n);
      expect(typing.typesEqual(canonical, n)).toBe(true);
    }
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
          const why = explain([src.label, dest.label]);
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
              const why = explain(ins.map((e) => e.label));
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

  it('the conversion table equals the uncached rules', () => {
    const all = entries.map((e) => node(e.schema));
    for (const a of all) {
      for (const b of all) {
        for (const implicit of [false, true]) {
          expect(typing.conversion(a, b, implicit)).toBe(typing.conversionUncached(a, b, implicit));
        }
      }
    }
  });

  it('binary operator signatures', () => {
    const sigs = [
      ['add', binaryArithmeticSignature, typing.addSignature],
      ['mul', binaryMulSignature, typing.mulSignature],
      ['div', binaryDivSignature, typing.divSignature],
      ['bitShift', bitShiftSignature, typing.bitShiftSignature],
    ] as const;
    for (const [name, schemaSig, nodeSig] of sigs) {
      for (const a of numeric) {
        for (const b of numeric) {
          let s: string;
          let n: string;
          try {
            const r = schemaSig(a.schema, b.schema);
            s = show([r.argTypes.map((t) => node(t as BaseData)), node(r.returnType)]);
          } catch {
            s = 'throws';
          }
          try {
            const r = nodeSig(node(a.schema), node(b.schema));
            n = show([r.argTypes, r.returnType]);
          } catch {
            n = 'throws';
          }
          expect(n, `${name}(${a.label}, ${b.label})`).toBe(s);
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
            s = show([r.argTypes.map((t) => node(t as BaseData)), node(r.returnType)]);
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
  });

  it('swizzles, member, index and column access', () => {
    for (const [label, schema] of Object.entries(vectors)) {
      for (const comps of ['x', 'xy', 'xyz', 'xyzw', 'rgba'.slice(0, 2)]) {
        const sw = new Swizzle(snip('v', schema, 'runtime', false), comps);
        // Structurally equal, but not identical: schemas don't take their nodes from `vecOf`
        expect(
          typing.swizzleType(node(schema) as wgsir.VectorTypeNode, comps.length),
          `${label}.${comps}`,
        ).toStrictEqual(node(sw.dataType));
      }
      expect(typing.indexType(node(schema))).toBe(node((schema as d.Vec3f).primitive));
    }
    const columns = { mat2x2f: d.vec2f, mat3x3f: d.vec3f, mat4x4f: d.vec4f };
    for (const [label, schema] of Object.entries(matrices)) {
      expect(typing.matrixColumnType(node(schema) as wgsir.MatrixTypeNode)).toStrictEqual(
        node(columns[label as keyof typeof columns]),
      );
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
      expect(typing.sizeOf(node(schema)), String(schema)).toBe(schemaSizeOf(schema));
      expect(typing.alignOf(node(schema)), String(schema)).toBe(schemaAlignmentOf(schema));
    }
  });

  it('rules that go beyond the schema rules', () => {
    const { arrayKind, ptrKind, bufferKind, abstractInt, u32, f32, i32 } = wgsir;
    // array<S, N> converts to array<T, N> like S converts to T
    const conv = typing.conversion([arrayKind, abstractInt, 4], [arrayKind, u32, 4], false);
    expect(typing.rankOf(conv)).toBe(4);
    expect(typing.actionOf(conv)).toBe(typing.ACTION_ABSTRACT_CAST);
    expect(typing.conversion([arrayKind, abstractInt, 4], [arrayKind, u32, 3], true)).toBe(
      typing.NO_CONVERSION,
    );
    expect(typing.conversion([arrayKind, i32, 2], [arrayKind, u32, 2], false)).toBe(
      typing.NO_CONVERSION,
    );
    // Buffer views take any large enough memory in the same address space
    const view = (size: number) => [ptrKind, 'storage', [bufferKind, size], 'read'] as const;
    const data = [ptrKind, 'storage', [arrayKind, f32, 4], 'read'] as const;
    expect(typing.conversion(data, view(16), false)).toBe(0);
    expect(typing.conversion(data, view(0), false)).toBe(0);
    expect(typing.conversion(data, view(32), false)).toBe(typing.NO_CONVERSION);
    expect(
      typing.conversion([ptrKind, 'function', [arrayKind, f32, 4], 'read_write'], view(16), false),
    ).toBe(typing.NO_CONVERSION);
    // Pointers don't convert into each other otherwise
    expect(
      typing.conversion(
        [ptrKind, 'function', f32, 'read_write'],
        [ptrKind, 'storage', f32, 'read_write'],
        true,
      ),
    ).toBe(typing.NO_CONVERSION);
  });

  it('constructor argument types', () => {
    const { abstractInt, abstractFloat, f32, u32, i32 } = wgsir;
    expect(typing.constructorArgTypes(u32, [abstractFloat])).toStrictEqual([abstractFloat]);
    expect(typing.constructorArgTypes(node(d.vec3f), [abstractInt, node(d.vec2i)])).toStrictEqual([
      f32,
      node(d.vec2i),
    ]);
    expect(typing.constructorArgTypes(node(d.mat2x2f), [node(d.mat2x2f)])).toStrictEqual([
      node(d.mat2x2f),
    ]);
    expect(typing.constructorArityValid(node(d.vec3f), [i32, node(d.vec2f)])).toBe(true);
    expect(typing.constructorArityValid(node(d.vec3f), [i32, i32])).toBe(false);
    expect(typing.constructorArityValid(node(d.mat2x2f), [node(d.vec2f), node(d.vec2f)])).toBe(
      true,
    );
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
        "common type (type tag comparison)": 8,
        "conversion (type tag comparison)": 111,
      }
    `);
  });
});
