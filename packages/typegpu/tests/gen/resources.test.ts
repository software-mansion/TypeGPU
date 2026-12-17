import { returnedExpression } from '../utils/parseResolved.ts';
import { originOf } from '../../src/tgsl/gen/facts.ts';
import { structNamesOf } from '../../src/core/resolve/resolveData.ts';
import { createFlattenState } from '../../src/wgsir/flatten/shared.ts';
import { wgslTarget } from '../../src/wgsir/flatten/wgsl.ts';
import { expect } from 'vitest';
import { d, tgpu } from 'typegpu';
import { it } from 'typegpu-testing-utility';
import { addRoots, generate, GenerationMemo, ResolutionCtxImpl } from '../../src/resolutionCtx.ts';
import { bindingUseProbe } from '../../src/core/resolve/effects.ts';
import { vertexFormats } from '../../src/shared/vertexFormat.ts';
import { formatToWGSLType } from '../../src/data/vertexFormatData.ts';
import { moduleResources } from '../../src/tgsl/gen/moduleResources.ts';
import { catchallGroup } from '../../src/tgsl/gen/resources.ts';
import * as ir from '../../src/wgsir/index.ts';

it('numbers shared declarations independently in each module', ({ root }) => {
  const a = root.createUniform(d.f32);
  const b = root.createMutable(d.u32);
  const memo = new GenerationMemo();
  const ctx = new ResolutionCtxImpl(memo);
  const decl = ctx.resolve(a) as ir.GlobalVarDecl;
  ctx.resolve(b);
  const [first, second] = ctx.rootEffects.get(bindingUseProbe);
  if (!first || !second) throw new Error('Expected two binding uses');
  const reordered = new ResolutionCtxImpl(memo);
  reordered.resolve(b);
  expect(reordered.resolve(a)).toBe(decl);
  const original = moduleResources(ctx.rootEffects, undefined);
  const later = moduleResources(reordered.rootEffects, undefined);
  expect(ctx.resolve(a)).toBe(decl);
  expect(decl[4][0]).toBe(catchallGroup);
  expect(decl[4][1]).toBe(first.binding.attribute);
  expect(first.binding.attribute).toEqual([ir.bindingKind, undefined]);
  expect(original.bindings.get(first.binding.attribute)).toBe(0);
  expect(later.bindings.get(first.binding.attribute)).toBe(1);
});

it('replays the binding of a lazy in every stage where it is used', ({ root }) => {
  const a = root.createUniform(d.u32);
  const ctx = new ResolutionCtxImpl();
  let runs = 0;
  const read = tgpu.lazy(() => {
    runs++;
    ctx.resolve(a);
    return 1;
  });
  ctx.withShaderStage('vertex', () => ctx.unwrap(read));
  ctx.withShaderStage('fragment', () => ctx.unwrap(read));
  expect(runs).toBe(1);
  const { catchall } = moduleResources(ctx.rootEffects, undefined);
  expect(catchall?.[1].layout.entries['0']?.visibility).toEqual(['vertex', 'fragment']);
});

it('registers a cached immediate in the receiving frame', () => {
  const memo = new GenerationMemo();
  const first = new ResolutionCtxImpl(memo);
  const next = new ResolutionCtxImpl(memo);
  const a = tgpu['~unstable'].immediateVar(d.f32);
  const b = tgpu['~unstable'].immediateVar(d.f32);
  const read = tgpu.lazy(() => first.resolve(a));
  const decl = first.unwrap(read);
  expect(next.unwrap(read)).toBe(decl);
  next.resolve(b);
  expect(() => moduleResources(next.rootEffects, undefined)).toThrow(
    /Cannot use both immediate variables/,
  );
});

it('assigns the first unpinned group to the catch-all and keeps layout binding gaps', ({
  root,
}) => {
  const fixed = root.createUniform(d.u32);
  const layout = tgpu.bindGroupLayout({ unused: null, value: { uniform: d.u32 } }).$idx(0);
  const read = tgpu.fn([], d.u32)(() => fixed.$ + layout.$.value);
  const result = tgpu.resolveWithContext([read]);
  expect(result.code).toContain('@group(1) @binding(0) var<uniform> fixed');
  expect(result.code).toContain('@group(0) @binding(1) var<uniform> value');
  expect(result.usedBindGroupLayouts).toEqual([layout, result.catchall?.[1].layout]);
});

it('refreshes nested struct hints on a memo hit without mutating earlier modules', () => {
  const Child = d.struct({ value: d.u32 }).$name('Old');
  const Outer = d.struct({ items: d.arrayOf(Child, 2) });
  const memo = new GenerationMemo();
  const first = new ResolutionCtxImpl(memo);
  const next = new ResolutionCtxImpl(memo);
  const read = tgpu.lazy(() => first.resolveType(Outer));
  const root = first.unwrap(read) as ir.StructTypeNode;
  const before = structNamesOf(first.rootEffects);
  Child.$name('New');
  expect(next.unwrap(read)).toBe(root);
  const after = structNamesOf(next.rootEffects);
  const print = (structNames: ir.Module['structNames']) =>
    wgslTarget.flatten({ roots: [root], directives: [], structNames }, createFlattenState()).code;
  expect(print(after)).toContain('struct New');
  expect(print(before)).toContain('struct Old');
});

it('gives every vertex attribute its shader format node', () => {
  for (const format of vertexFormats) {
    const schema = d[format.replaceAll('-', '_') as keyof typeof d] as d.AnyData;
    const layout = tgpu.vertexLayout(d.disarrayOf(schema));
    expect(ir.nodeOf(layout.attrib)).toBe(ir.nodeOf(formatToWGSLType[format]));
  }
});

it('resolves constants and explicit zero or false initializers with their declared types', () => {
  const count = tgpu.const(d.u32, 2);
  const x = tgpu.privateVar(d.f32, 0);
  const enabled = tgpu.privateVar(d.bool, false);
  const ctx = new ResolutionCtxImpl();
  expect((ctx.resolve(count) as ir.GlobalConstDecl)[3]).toEqual([ir.literalKind, ir.u32, 2]);
  expect((ctx.resolve(x) as ir.GlobalVarDecl)[3]).toEqual([ir.literalKind, ir.f32, 0]);
  expect((ctx.resolve(enabled) as ir.GlobalVarDecl)[3]).toEqual([ir.literalKind, ir.bool, false]);
});

it('preserves an accessor’s provided declaration and validates mutable access', ({ root }) => {
  const value = root.createMutable(d.f32);
  const counter = tgpu.mutableAccessor(d.f32, value);
  const read = tgpu.fn([], d.f32)(() => counter.$);
  expect(tgpu.resolve([read])).toContain('return value;');
  const uniform = root.createUniform(d.f32);
  expect(() => tgpu.resolve([read.with(counter, uniform)])).toThrow(/must be mutable/);
});

it('uses the declared accessor type for numbers returned by comptime', () => {
  const speed = tgpu.accessor(
    d.f32,
    tgpu.comptime(() => 1),
  );
  const read = tgpu.fn([], d.f32)(() => speed.$);
  expect(tgpu.resolve([read])).toContain('return 1f;');
});

it('rejects duplicate pinned layouts even without entry functions', () => {
  const a = tgpu.bindGroupLayout({ x: { uniform: d.u32 } }).$idx(2);
  const b = tgpu.bindGroupLayout({ y: { uniform: d.u32 } }).$idx(2);
  expect(() => tgpu.resolve([a, b])).toThrow(/both have the group index 2/);
});

it('reserves an explicit template declaration even when a nested type has the same hint', () => {
  const Child = d.struct({ value: d.f32 }).$name('Nested');
  const Holder = d.struct({ sub: Child });
  const shader = tgpu.resolve({
    externals: { Holder },
    template: 'alias Nested = f32; fn read(h: Holder) -> Nested { return h.sub.value; }',
  });
  expect(shader).toContain('struct Nested_1');
  expect(shader).toContain('sub: Nested_1');
  expect(shader).toContain('alias Nested = f32;');
});

function assemble(memo: GenerationMemo, ...items: object[]) {
  const ctx = new ResolutionCtxImpl(memo);
  const module = generate(ctx, {}, (roots) => {
    for (const item of items) addRoots(roots, ctx.resolve(item));
  });
  const resources = moduleResources(ctx.rootEffects, undefined);
  const code = wgslTarget.flatten(
    { ...module, bindings: resources.bindings },
    createFlattenState(),
  ).code;
  return { ...module, ...resources, code };
}

it('renumbers both kinds of bindings reached through a cached function', ({ root }) => {
  const memo = new GenerationMemo();
  const a = tgpu.bindGroupLayout({ x: { uniform: d.u32 } });
  const b = tgpu.bindGroupLayout({ y: { uniform: d.u32 } });
  const fixedA = root.createUniform(d.u32);
  const fixedB = root.createUniform(d.u32);
  const readA = tgpu.fn([], d.u32)(() => fixedA.$ + a.$.x);
  const readB = tgpu.fn([], d.u32)(() => fixedB.$ + b.$.y);
  const before = assemble(memo, readA, readB);
  const after = assemble(memo, readB, readA);
  expect(after.roots[1]).toBe(before.roots[0]);
  expect(before.usedBindGroupLayouts.slice(1)).toEqual([a, b]);
  expect(after.usedBindGroupLayouts.slice(1)).toEqual([b, a]);
  expect(before.code).toContain('@group(1) @binding(0) var<uniform> x');
  expect(after.code).toContain('@group(2) @binding(0) var<uniform> x');
  expect(before.code).toContain('@group(0) @binding(0) var<uniform> fixedA');
  expect(after.code).toContain('@group(0) @binding(1) var<uniform> fixedA');
});

it('refreshes parameter names and registers immediates reached through cached code', () => {
  const memo = new GenerationMemo();
  const Params = d.struct({ x: d.u32 }).$name('Before');
  const a = tgpu['~unstable'].immediateVar(d.u32);
  const b = tgpu['~unstable'].immediateVar(d.u32);
  const read = tgpu.fn([Params], d.u32)((p) => p.x + a.$);
  const before = assemble(memo, read);
  Params.$name('After');
  const after = assemble(memo, read);
  expect(after.roots[0]).toBe(before.roots[0]);
  expect(before.code).toContain('struct Before');
  expect(after.code).toContain('struct After');
  expect(after.usedImmediate).toBe(a);
  expect(() => assemble(memo, read, b)).toThrow(/At most one immediate/);
});

it('specializes a lazy only on slots it reads and caches falsy values', () => {
  const enabled = tgpu.slot(true);
  const unused = tgpu.slot(0);
  let count = 0;
  const flag = tgpu.lazy(() => {
    count++;
    return enabled.$;
  });
  const read = tgpu.fn([], d.bool)(() => flag.$);
  const memo = new GenerationMemo();
  expect(assemble(memo, read.with(enabled, false)).code).toContain('return false;');
  expect(assemble(memo, read.with(unused, 1)).code).toContain('return true;');
  expect(assemble(memo, read.with(unused, 2).with(enabled, false)).code).toContain('return false;');
  expect(count).toBe(2);
});

it('keeps the bindings of a lazy reached through a slot or another lazy', () => {
  const size = tgpu.slot(5);
  const read = tgpu.lazy(() => size.$);
  const small = read.with(size, 0);
  const wrapped = tgpu.slot(small);
  const nested = tgpu.lazy(() => small);
  const fromSlot = tgpu.fn([], d.u32)(() => wrapped.$);
  const fromLazy = tgpu.fn([], d.u32)(() => nested.$);
  const code = tgpu.resolve([fromSlot, fromLazy]);
  expect(code.match(/return 0u;/g)).toHaveLength(2);
});

it('folds a known accessor component with the vector component type', () => {
  const scale = tgpu.accessor(d.vec3f, d.vec3f(2, 4, 6));
  const read = tgpu.fn([], d.f32)(() => scale.$.y * 2);
  expect(tgpu.resolve([read])).toContain('return 8f;');
});

it('keeps the binding produced by an accessor’s comptime callback', ({ root }) => {
  const scale = root.createUniform(d.f32);
  const input = tgpu.accessor(
    d.f32,
    tgpu.comptime(() => scale),
  );
  const read = tgpu.fn([], d.f32)(() => input.$);
  const result = tgpu.resolveWithContext([read]);
  expect(result.code).toContain('@group(0) @binding(0) var<uniform> scale');
  expect(result.code).toContain('return scale;');
});

it('keeps an indexed constant immutable when its index is a runtime parameter', () => {
  const values = tgpu.const(d.arrayOf(d.f32), [1, 2]);
  const read = tgpu.fn([d.u32], d.f32)((i) => values.$[i]!);
  expect(originOf(undefined, returnedExpression(read))).toBe('runtime-immutable-def');
});

it('binds a runtime-indexed constant by value', () => {
  const values = tgpu.const(d.arrayOf(d.vec3f), [d.vec3f(1), d.vec3f(2)]);
  const read = tgpu.fn(
    [d.u32],
    d.f32,
  )((i) => {
    const p = values.$[i]!;
    return p.x;
  });
  expect(tgpu.resolve([read])).toContain('let p = values[i];');
});
