/**
 * Review C2 of the generator on the IR: resources, numbering and effects. Every test here fails
 * on purpose: each one states a defect found by the review (see the v2 review-c2 report).
 */
import { expect } from 'vitest';
import { d, std, tgpu, unstable_link } from 'typegpu';
import { it } from 'typegpu-testing-utility';

it('R03 a layout used only by folded code takes no group in a pipeline (std.arrayLength)', ({
  root,
}) => {
  const folded = tgpu.bindGroupLayout({ arr: { storage: d.arrayOf(d.f32, 8) } });
  const used = tgpu.bindGroupLayout({ x: { uniform: d.f32 } });
  const main = tgpu.computeFn({ workgroupSize: [1] })(() => {
    'use gpu';
    const n = d.f32(std.arrayLength(folded.$.arr)) + used.$.x;
  });
  const group = root.createBindGroup(used, { x: root.createBuffer(d.f32).$usage('uniform') });
  // The shader declares only `x`. Base and `unstable_link` give `used` group 0 and need nothing
  // else. The standalone module numbers every reported layout use, so the pipeline also demands
  // a bind group for `folded`: MissingBindGroupsError.
  expect(() =>
    root.createComputePipeline({ compute: main }).with(group).dispatchWorkgroups(1),
  ).not.toThrow();
});

it('R03 a layout used only by folded code takes no group in a resolve (std.isKnownAtComptime)', () => {
  const folded = tgpu.bindGroupLayout({ a: { uniform: d.f32 } });
  const used = tgpu.bindGroupLayout({ b: { uniform: d.f32 } });
  const read = tgpu.fn(
    [],
    d.f32,
  )(() => {
    'use gpu';
    return std.isKnownAtComptime(folded.$.a) ? 1 : used.$.b;
  });
  const main = tgpu.computeFn({ workgroupSize: [1] })(() => {
    'use gpu';
    read();
  });
  const linked = unstable_link([main]);
  const standalone = tgpu.resolveWithContext({ template: 'main', externals: { main } });
  // Compared by identity: a deep comparison reads the layouts' GPU-only accessors
  expect(linked.usedBindGroupLayouts.length).toBe(1);
  expect(linked.usedBindGroupLayouts[0] === used).toBe(true);
  // Got [folded, used] and `@group(1)` for `b`
  expect(standalone.usedBindGroupLayouts.includes(folded)).toBe(false);
  expect(standalone.code).toContain('@group(0) @binding(0) var<uniform> b: f32;');
});

it('R04 an immediate only inspected with std.typeOf does not conflict with the one used', () => {
  const inspected = tgpu['~unstable'].immediateVar(d.f32).$name('inspected');
  const used = tgpu['~unstable'].immediateVar(d.u32).$name('used');
  const f = tgpu.fn(
    [],
    d.u32,
  )(() => {
    'use gpu';
    // A schema can't be stored in a `const` (std/typeOf.test.ts), compare it instead
    const inspectedIsF32 = std.typeOf(inspected.$) === d.f32;
    return used.$;
  });
  // `unstable_link([f])` declares only `used` and succeeds. The standalone resolve throws
  // 'Cannot use both immediate variables ...' because it counts every reported use.
  expect(unstable_link([f]).code).toContain('var<immediate> used: u32;');
  expect(() => tgpu.resolve([f])).not.toThrow();
});

it('R04 a fixed buffer only inspected with std.typeOf takes no automatic binding', ({ root }) => {
  const inspected = root.createUniform(d.f32).$name('inspected');
  const used = root.createUniform(d.f32).$name('used');
  const f = tgpu.fn(
    [],
    d.f32,
  )(() => {
    'use gpu';
    // A schema can't be stored in a `const` (std/typeOf.test.ts), compare it instead
    const inspectedIsF32 = std.typeOf(inspected.$) === d.f32;
    return used.$;
  });
  const linked = unstable_link([f]);
  const standalone = tgpu.resolveWithContext({ template: 'f', externals: { f } });
  expect(linked.code).toContain('@group(0) @binding(0) var<uniform> used: f32;');
  // Got `@binding(1)`, and a catch-all group that also binds the undeclared `inspected`
  expect(standalone.code).toContain('@group(0) @binding(0) var<uniform> used: f32;');
  expect(Object.keys(standalone.catchall?.[1].layout.entries ?? {})).toStrictEqual(['0']);
});
