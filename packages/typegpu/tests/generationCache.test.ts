import { expect, vi } from 'vitest';
import { it } from 'typegpu-testing-utility';
import { d, tgpu } from 'typegpu';
import { WgslGenerator } from 'typegpu/~internal';

const { namespace, resolveToIR } = tgpu['~unstable'];

it('shares shell-less identity independently of installation and naming', () => {
  const generation = {};
  const a = namespace({ generation });
  const b = namespace({ generation });
  const helper = () => {
    'use gpu';
    return 7;
  };
  const entry = () => {
    'use gpu';
    return helper();
  };
  const first = resolveToIR([entry], { names: a });
  expect(resolveToIR([entry], { names: b }).roots[0]).toBe(first.roots[0]);
  tgpu.resolve([tgpu.const(d.u32, 1).$name('helper')], { names: a });
  expect(tgpu.resolve([entry], { names: a })).toContain('fn helper_1(');
  const code = tgpu.resolve([entry, helper], { names: b });
  expect(code.match(/fn helper/g)).toHaveLength(1);
  expect(code).toContain('return helper();');
  expect(tgpu.resolve([entry], { names: b })).toBe('');
});

it('isolates a generator override even after the default generator warmed the cache', () => {
  const names = namespace();
  const add = tgpu.fn([d.f32], d.f32)((a) => a + 1);
  const original = resolveToIR([add], { names });
  const generator = new WgslGenerator();
  const calls = vi.spyOn(generator, 'functionDefinition');
  const custom = resolveToIR([add, add], { names, unstable_shaderGenerator: generator });
  expect(calls).toHaveBeenCalledTimes(1);
  expect(custom.roots[0]).not.toBe(original.roots[0]);
  expect(resolveToIR([add], { names }).roots[0]).toBe(original.roots[0]);
});

it('retains explicit roots but drops resources and log metadata of a folded helper', ({ root }) => {
  const names = namespace();
  const layout = tgpu.bindGroupLayout({ a: { uniform: d.u32 } });
  const immediate = tgpu['~unstable'].immediateVar(d.u32);
  const fixed = root.createUniform(d.u32);
  const decl = tgpu['~unstable'].declare('const KEEP = 3u;');
  const Pair = d.arrayOf(d.u32, 2);
  const pair = tgpu.fn(
    [],
    Pair,
  )(() => {
    'use gpu';
    decl.$;
    console.log('folded');
    return Pair([layout.$.a + immediate.$, fixed.$]);
  });
  const compute = tgpu.computeFn({ workgroupSize: [1] })(() => {
    'use gpu';
    const n = pair().length;
  });
  const p = root.createComputePipeline({ compute });
  resolveToIR([p], { names });
  const result = tgpu.resolveWithContext([p], { names });
  expect(result.code).toContain('const KEEP = 3u;');
  expect(result.code).not.toContain('fn pair(');
  expect(result.usedBindGroupLayouts).toEqual([]);
  expect(result.catchall).toBeUndefined();
  expect(result.usedImmediate).toBeUndefined();
  expect(result.logResources).toBeUndefined();
});

it('derives visibility for a cached helper reached by raw and structured stages', ({ root }) => {
  const names = namespace();
  const scale = root.createUniform(d.f32);
  const helper = tgpu.fn([], d.f32)(() => scale.$);
  const vertex = tgpu.vertexFn({ out: { pos: d.builtin.position } })(() => {
    'use gpu';
    return { pos: d.vec4f(helper()) };
  });
  const fragment = tgpu
    .fragmentFn({ out: d.vec4f })('() { return vec4f(helper()); }')
    .$uses({ helper });
  resolveToIR([helper], { names });
  const layout = tgpu.resolveWithContext([vertex, fragment], { names }).catchall?.[1].layout;
  expect(layout?.entries).toStrictEqual({
    0: { uniform: d.f32, visibility: ['vertex', 'fragment'] },
  });
  expect(tgpu.resolveWithContext([fragment], { names }).catchall?.[1].layout.entries).toStrictEqual(
    { 0: { uniform: d.f32, visibility: ['fragment'] } },
  );
});

it('tracks only reachable log sites across independent outputs of one session', ({
  root,
  device,
}) => {
  const generation = {};
  const shared = tgpu.fn([])(() => {
    'use gpu';
    console.log('shared', 42);
  });
  const compute = tgpu.computeFn({ workgroupSize: [1] })(() => {
    'use gpu';
    shared();
  });
  const first = root.createComputePipeline({
    compute: tgpu.computeFn({ workgroupSize: [1] })(() => {
      'use gpu';
      console.log('only first');
      shared();
    }),
  });
  const other = tgpu.initFromDevice({ device });
  const a = tgpu.resolveWithContext([first], { names: namespace({ generation }) });
  const b = tgpu.resolveWithContext([root.createComputePipeline({ compute })], {
    names: namespace({ generation }),
  });
  const c = tgpu.resolveWithContext([other.createComputePipeline({ compute })], {
    names: namespace({ generation }),
  });
  expect([...(a.logResources?.logIdToMeta.keys() ?? [])]).toEqual([1, 2]);
  expect([...(b.logResources?.logIdToMeta.keys() ?? [])]).toEqual([2]);
  expect([...(c.logResources?.logIdToMeta.keys() ?? [])]).toEqual([1]);
  expect(b.logResources?.dataBuffer).toBe(a.logResources?.dataBuffer);
  expect(c.logResources?.dataBuffer).not.toBe(a.logResources?.dataBuffer);
});
