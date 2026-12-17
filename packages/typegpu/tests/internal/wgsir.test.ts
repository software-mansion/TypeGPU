import { describe, expect, it } from 'vitest';
import { d } from 'typegpu';
import * as wgsir from '../../src/wgsir/index.ts';
import { abstruct } from '../../src/data/struct.ts';
import { AutoStruct } from '../../src/data/autoStruct.ts';
import { FrexpResults, ModfResult } from '../../src/std/numeric.ts';
import { AtomicCompareExchangeResults } from '../../src/std/atomic.ts';

describe('abstruct IR nodes', () => {
  it('wraps abstructs in an intrinsic type node', () => {
    const FrexpResult = abstruct('__frexp_result_f32', { fract: d.f32, exp: d.i32 });
    const frexpNode = wgsir.nodeOf(FrexpResult);
    expect(frexpNode).toStrictEqual([
      wgsir.intrinsicTypeKind,
      [
        wgsir.structKind,
        '__frexp_result_f32',
        [
          ['fract', wgsir.f32, []],
          ['exp', wgsir.i32, []],
        ],
      ],
    ]);
    // Cached, and referenced directly from other schemas
    expect(wgsir.nodeOf(FrexpResult)).toBe(frexpNode);
    expect((wgsir.nodeOf(d.ptrFn(FrexpResult)) as wgsir.PtrTypeNode)[2]).toBe(frexpNode);
  });

  it('isnt renamed by $name', () => {
    const Result = abstruct('__modf_result_f32', { fract: d.f32, whole: d.f32 });
    Result.$name('Renamed');
    const [, structNode] = wgsir.nodeOf(Result) as wgsir.IntrinsicTypeNode;
    expect((structNode as wgsir.StructTypeNode)[1]).toBe('__modf_result_f32');
  });
});

/** The name hint of the struct wrapped by an intrinsic type node */
function intrinsicNameOf(schema: unknown) {
  const node = wgsir.nodeOf(schema) as wgsir.IntrinsicTypeNode;
  expect(node[0]).toBe(wgsir.intrinsicTypeKind);
  return (node[1] as wgsir.StructTypeNode)[1];
}

describe('intrinsic result structs', () => {
  // Names as spelled in the WGSL spec
  it('names the frexp results', () => {
    expect(
      Object.fromEntries(Object.entries(FrexpResults).map(([k, v]) => [k, intrinsicNameOf(v)])),
    ).toStrictEqual({
      f32: '__frexp_result_f32',
      f16: '__frexp_result_f16',
      abstractFloat: '__frexp_result_abstract',
      vec2f: '__frexp_result_vec2_f32',
      vec3f: '__frexp_result_vec3_f32',
      vec4f: '__frexp_result_vec4_f32',
      vec2h: '__frexp_result_vec2_f16',
      vec3h: '__frexp_result_vec3_f16',
      vec4h: '__frexp_result_vec4_f16',
    });
  });

  it('names the modf results', () => {
    expect(
      Object.fromEntries(Object.entries(ModfResult).map(([k, v]) => [k, intrinsicNameOf(v)])),
    ).toStrictEqual({
      f32: '__modf_result_f32',
      f16: '__modf_result_f16',
      abstractFloat: '__modf_result_abstract',
      vec2f: '__modf_result_vec2_f32',
      vec3f: '__modf_result_vec3_f32',
      vec4f: '__modf_result_vec4_f32',
      vec2h: '__modf_result_vec2_f16',
      vec3h: '__modf_result_vec3_f16',
      vec4h: '__modf_result_vec4_f16',
    });
  });

  it('names the atomicCompareExchangeWeak results', () => {
    expect(intrinsicNameOf(AtomicCompareExchangeResults.i32)).toBe(
      '__atomic_compare_exchange_result<i32>',
    );
    expect(intrinsicNameOf(AtomicCompareExchangeResults.u32)).toBe(
      '__atomic_compare_exchange_result<u32>',
    );
    expect(wgsir.nodeOf(AtomicCompareExchangeResults.u32)).toStrictEqual([
      wgsir.intrinsicTypeKind,
      [
        wgsir.structKind,
        '__atomic_compare_exchange_result<u32>',
        [
          ['old_value', wgsir.u32, []],
          ['exchanged', wgsir.bool, []],
        ],
      ],
    ]);
  });
});

describe('schemas without a node', () => {
  it('has no node for auto structs', () => {
    expect(wgsir.nodeOf(new AutoStruct({ a: d.f32 }, undefined))).toBeUndefined();
  });
});

describe('kinds', () => {
  const kinds = (Object.entries(wgsir) as [string, unknown][]).filter(
    (entry): entry is [string, number] =>
      typeof entry[1] === 'number' && !entry[0].startsWith('TAG_'),
  );

  it('are unique', () => {
    const seen = new Map<number, string>();
    for (const [name, kind] of kinds) {
      expect(seen.get(kind), `${name} reuses ${kind}`).toBeUndefined();
      seen.set(kind, name);
    }
  });

  it('live in the block of a tag', () => {
    const tags = [
      wgsir.TAG_TYPE,
      wgsir.TAG_ATTRIBUTE,
      wgsir.TAG_EXPR,
      wgsir.TAG_STMT,
      wgsir.TAG_DECL,
    ];
    for (const [name, kind] of kinds) {
      expect(tags, name).toContain(kind - (kind % 256));
    }
    expect(wgsir.alignKind & ~255).toBe(wgsir.TAG_ATTRIBUTE);
    expect(wgsir.groupKind & ~255).toBe(wgsir.TAG_ATTRIBUTE);
    expect(wgsir.structKind & ~255).toBe(wgsir.TAG_TYPE);
    expect(wgsir.binaryKind & ~255).toBe(wgsir.TAG_EXPR);
    expect(wgsir.returnKind & ~255).toBe(wgsir.TAG_STMT);
    expect(wgsir.fnKind & ~255).toBe(wgsir.TAG_DECL);
  });
});
