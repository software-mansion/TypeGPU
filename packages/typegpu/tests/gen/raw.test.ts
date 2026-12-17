import { expect, it } from 'vitest';
import { d, tgpu, unstable_linker } from 'typegpu';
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

it('preserves storage access when a raw reference binds a parameter and is aliased', () => {
  const position = rawCodeSnippet('positions[i]', d.vec3f, 'mutable');
  const write = tgpu.fn([d.u32])((i) => {
    'use gpu';
    const alias = position.$;
    alias.x = 1;
  });
  const { module } = generateModule([write], {});
  assertValidModule(module);
  const fn = module.roots[0] as ir.FnDecl;
  const alias = fn[4][1][0] as ir.LetDecl;
  expect(alias[1]).toEqual([ir.ptrKind, 'storage', [ir.vec3Kind, ir.f32], 'read_write']);
});

it('reserves the names spelled by a template and its prelude separately in a linker', () => {
  const alias = declare('alias F = f32;');
  const helper = declare('base alias G = F;').$uses({ base: alias });
  const linker = unstable_linker();
  const request = linker.describe([], {
    template: 'helper fn test() -> G { return 1; }',
    externals: { helper },
  });
  expect(request.tail).toContain('fn test()');
  expect(linker.records).toHaveLength(2);
  expect(linker.records[1]?.deps).toContain(linker.records[0]);
});

it('does not read unused getters or inject strings in templates', () => {
  const externals = {
    get N(): never {
      throw new Error('not used');
    },
  };
  expect(tgpu.resolve({ template: 'const N=1;', externals })).toBe('const N=1;');
  expect(() => tgpu.resolve({ template: 'N', externals: { N: tgpu.slot('call()') } })).toThrow();
});

it('rejects recursive header expansion before visiting the body', () => {
  const alias = rawCodeSnippet('alias', d.f32);
  alias.$uses({ alias });
  const f = tgpu.fn([d.f32])('(x:alias){}').$uses({ alias });
  expect(() => tgpu.resolve([f])).toThrow('Recursive raw header snippet');
});

it('lowers generated entry attributes and their input type holes', () => {
  const entry = tgpu.computeFn({
    in: { idx: d.builtin.localInvocationIndex },
    workgroupSize: [4],
  })('{_=idx;}');
  const { module } = generateModule([entry], {});
  assertValidModule(module);
  const lowered = lowerRaw(module);
  assertValidModule(lowered);
  expect(lowered.roots[0]?.[0]).toBe(ir.fnKind);
});

it('keeps comments when configured extensions duplicate a raw directive', () => {
  const dep = declare('// half\nenable f16, /* feature */ clip_distances;');
  const code = tgpu.resolve([dep], { enableExtensions: ['f16'] });
  expect(code.match(/enable f16;/g)).toHaveLength(1);
  expect(code).toContain('// half\n');
  expect(code).toContain('/* feature */');
});

it('terminates line comments before pasting a snippet into its caller', () => {
  const x = rawCodeSnippet('1u // one', d.u32);
  const y = rawCodeSnippet('2u /* // */', d.u32);
  const f = tgpu.fn([], d.u32)('(){return x+y;}').$uses({ x, y });
  expect(tgpu.resolve([f])).toContain('return 1u // one\n+2u /* // */;');
  assertValidModule(lowerRaw(generateModule([f], {}).module));
});
