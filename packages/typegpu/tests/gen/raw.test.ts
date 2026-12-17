import { expect, it } from 'vitest';
import { d, tgpu } from 'typegpu';
import { generateModule } from '../../src/resolutionCtx.ts';
import * as ir from '../../src/wgsir/index.ts';
import { assertValidModule } from '../../src/wgsir/meta.ts';
import { lowerRaw } from '../../src/wgsir/lowerRaw.ts';

const { declare, rawCodeSnippet } = tgpu['~unstable'];

it('keeps shell types and references by identity, including dependencies in the prefix', () => {
  const Pair = d.struct({ x: d.u32 });
  const prelude = declare('enable f16; const N=2u;');
  const make = tgpu.fn([], Pair)('prelude ()->T{return T(N);}').$uses({ prelude });
  const call = tgpu.fn([], Pair)('(){return make();}').$uses({ make });
  const { module } = generateModule([call, make, prelude], {});
  assertValidModule(module);
  const [caller, fn, dep] = module.roots as ir.RawDecl[];
  expect(module.directives).toEqual([[ir.enableKind, 'f16']]);
  expect(module.roots).toHaveLength(3);
  expect(caller?.[4].some((p) => p === fn)).toBe(true);
  expect(fn?.[4]).toContain(ir.rawSelf);
  expect(fn?.[4].filter((p) => p === ir.nodeOf(Pair))).toHaveLength(2);
  expect(fn?.[4]).toContainEqual([ir.useKind, dep]);
  const lowered = lowerRaw(module);
  assertValidModule(lowered);
  expect(lowered.roots.some((r) => r[0] === ir.rawDeclKind)).toBe(false);
});

it('compares expanded type syntax structurally and never matches a struct by hint', () => {
  const read = tgpu.fn([d.arrayOf(d.vec2f, 2)])('(a:array<vec2<f32>,2>){}');
  expect(() => tgpu.resolve([read])).not.toThrow();
  const T = d.struct({ x: d.u32 }).$name('T');
  const U = d.struct({ x: d.u32 }).$name('T');
  const wrong = tgpu
    .fn([T])('(a:ns.T){}')
    .$uses({ ns: { T: U } });
  expect(() => tgpu.resolve([wrong])).toThrow(/Type mismatch/);
});

it('binds a cached snippet separately per signature and leaves its raw expression untouched', () => {
  const A = d.struct({ x: d.u32 });
  const B = d.struct({ x: d.u32 });
  const s = rawCodeSnippet('T(1u)', A);
  const a = tgpu.fn([], A)('()->T{return s;}').$uses({ s });
  const b = tgpu.fn([], B)('()->T{return s;}').$uses({ s });
  const { module } = generateModule([a, b], {});
  assertValidModule(module);
  const [first, second] = module.roots as ir.RawDecl[];
  expect(first?.[4].filter((p) => p === ir.nodeOf(A))).toHaveLength(2);
  expect(second?.[4].filter((p) => p === ir.nodeOf(B))).toHaveLength(2);
  assertValidModule(lowerRaw(module));
});
