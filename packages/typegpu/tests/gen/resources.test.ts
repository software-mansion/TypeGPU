import { structNamesOf } from '../../src/core/resolve/resolveData.ts';
import { createFlattenState } from '../../src/wgsir/flatten/shared.ts';
import { wgslTarget } from '../../src/wgsir/flatten/wgsl.ts';
import { expect } from 'vitest';
import { d, tgpu } from 'typegpu';
import { it } from 'typegpu-testing-utility';
import { ResolutionCtxImpl } from '../../src/resolutionCtx.ts';
import {
  bindingUseProbe,
  immediateUseProbe,
  schemaReadProbe,
} from '../../src/core/resolve/effects.ts';
import { ProbeFrame } from '../../src/core/resolve/probe.ts';
import { moduleResources } from '../../src/tgsl/gen/moduleResources.ts';
import { catchallGroup } from '../../src/tgsl/gen/resources.ts';
import * as ir from '../../src/wgsir/index.ts';

it('numbers shared declarations independently in each module', ({ root }) => {
  const a = root.createUniform(d.f32);
  const b = root.createMutable(d.u32);
  const ctx = new ResolutionCtxImpl();
  const decl = ctx.resolve(a) as ir.GlobalVarDecl;
  ctx.resolve(b);
  const [first, second] = ctx.rootEffects.get(bindingUseProbe);
  if (!first || !second) throw new Error('Expected two binding uses');
  const reordered = new ProbeFrame();
  reordered.report(bindingUseProbe, second);
  reordered.report(bindingUseProbe, first);
  const original = moduleResources(ctx.rootEffects, undefined);
  const later = moduleResources(reordered, undefined);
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
  const ctx = new ResolutionCtxImpl();
  const a = tgpu['~unstable'].immediateVar(d.f32);
  const b = tgpu['~unstable'].immediateVar(d.f32);
  const read = tgpu.lazy(() => ctx.resolve(a));
  ctx.unwrap(read);
  const frame = new ProbeFrame();
  ctx.withProbeTransform(
    immediateUseProbe,
    (immediate) => {
      frame.report(immediateUseProbe, immediate);
      return immediate;
    },
    () => {
      ctx.unwrap(read);
      ctx.resolve(b);
    },
  );
  expect(() => moduleResources(frame, undefined)).toThrow(/Cannot use both immediate variables/);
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
  const ctx = new ResolutionCtxImpl();
  const read = tgpu.lazy(() => ctx.resolveType(Outer));
  const root = ctx.unwrap(read) as ir.StructTypeNode;
  const before = structNamesOf(ctx.rootEffects);
  Child.$name('New');
  const replay = new ProbeFrame();
  ctx.withProbeTransform(
    schemaReadProbe,
    (schema) => {
      replay.report(schemaReadProbe, schema);
      return schema;
    },
    () => expect(ctx.unwrap(read)).toBe(root),
  );
  const after = structNamesOf(replay);
  const print = (structNames: ir.Module['structNames']) =>
    wgslTarget.flatten({ roots: [root], directives: [], structNames }, createFlattenState()).code;
  expect(print(after)).toContain('struct New');
  expect(print(before)).toContain('struct Old');
});
