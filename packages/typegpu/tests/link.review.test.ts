import { expect } from 'vitest';
import { d, std, tgpu, unstable_link, unstable_linker } from 'typegpu';
import { it } from 'typegpu-testing-utility';

it('keeps the immediate reached only through a template', () => {
  const a = tgpu['~unstable'].immediateVar(d.f32);
  const b = tgpu['~unstable'].immediateVar(d.f32);
  const linker = unstable_linker();
  const { roots } = linker.describe([], {
    template: 'fn read() -> f32 { return a; }',
    externals: { a },
  });
  expect(linker.output(roots).code).toContain('var<immediate>');
  linker.describe([b]);
  expect.soft(() => linker.output([...roots, b])).toThrow(/immediate/);
  expect(linker.output(roots).usedImmediate).toBe(a);
});

it('keeps the log metadata reached only through a template', ({ root }) => {
  const anchor = root.createUniform(d.u32);
  const log = tgpu.fn([])(() => {
    console.log(d.u32(1));
  });
  const linker = unstable_linker();
  linker.describe([anchor]);
  const { roots } = linker.describe([], { template: 'fn caller() { log(); }', externals: { log } });
  const output = linker.output(roots);
  expect(output.code).toContain('dataBuffer');
  expect(output.logResources).toBeDefined();
});

it('keeps every log ID when mixing items with records', ({ root }) => {
  const a = root.createComputePipeline({
    compute: tgpu.computeFn({ workgroupSize: [1] })(() => {
      console.log(d.u32(1));
    }),
  });
  const b = root.createComputePipeline({
    compute: tgpu.computeFn({ workgroupSize: [1] })(() => {
      console.log(d.u32(2));
    }),
  });
  const linked = unstable_link([a, b]);
  const mixed = linked.output([a, ...linked.rootsOf(b)]);
  expect(mixed.code).toBe(linked.code);
  expect(linked.logResources?.logIdToMeta.size).toBe(2);
  expect(mixed.logResources?.logIdToMeta).toEqual(linked.logResources?.logIdToMeta);
});

it('reports the bindings of a helper named by a nested request', ({ root }) => {
  const layout = tgpu.bindGroupLayout({ x: { uniform: d.f32 } });
  const u = root.createUniform(d.f32);
  const helper = tgpu.fn([], d.f32)(() => layout.$.x + u.$);
  const linker = unstable_linker();
  const pasted = {
    get $() {
      const name = linker.describe([helper]).entry?.name;
      return tgpu['~unstable'].rawCodeSnippet(`${name}()`, d.f32, 'runtime').$;
    },
  };
  const caller = tgpu.fn([], d.f32)(() => pasted.$);
  const desc = linker.describe([caller]);
  const byItem = linker.output([caller]);
  const byRecord = linker.output(desc.roots);
  expect(byItem.code).toBe(byRecord.code);
  expect(byRecord.usedBindGroupLayouts[1]).toBe(layout);
  expect(byRecord.catchall).toBeDefined();
  expect.soft(byItem.usedBindGroupLayouts).toHaveLength(2);
  expect(byItem.catchall).toBeDefined();
});

it('rejects a conflicting pin added to a previously numbered layout', () => {
  const layout = tgpu.bindGroupLayout({ x: { uniform: d.f32 } });
  const other = tgpu.bindGroupLayout({ y: { uniform: d.f32 } });
  const linker = unstable_linker();
  linker.describe([layout, other]);
  layout.$idx(1);
  expect(() => linker.describe([layout])).toThrow(/group/);
});

it('rejects a second root committed during generation', ({ root, device }) => {
  const other = tgpu.initFromDevice({ device });
  const a = root.createUniform(d.f32);
  const b = other.createUniform(d.f32);
  const linker = unstable_linker();
  const nested = tgpu.comptime(() => {
    linker.describe([b]);
    return 1;
  });
  const caller = tgpu.fn([], d.f32)(() => nested());
  expect(() => linker.describe([a, caller])).toThrow(/root/);
  expect(linker.records).toHaveLength(1);
});

it('uses the original extension settings even if the caller reuses the options array', () => {
  const enableExtensions: 'f16'[] = [];
  const linker = unstable_linker({ enableExtensions });
  enableExtensions.push('f16');
  const pick = tgpu.fn(
    [d.f32],
    d.f32,
  )((x) => {
    if (std.extensionEnabled('f16')) return d.f32(d.f16(x));
    return 2;
  });
  linker.describe([pick]);
  expect(linker.header).toBe('');
  expect(linker.output([pick]).code).toContain('return 2f');
});

it('includes a nested name lookup when projecting by entry record', () => {
  const linker = unstable_linker();
  const helper = tgpu
    .fn(
      [],
      d.f32,
    )(() => 1)
    .$name('helper');
  const pasted = {
    get $() {
      const name = linker.describe([helper]).entry?.name;
      return tgpu['~unstable'].rawCodeSnippet(`${name}()`, d.f32, 'runtime').$;
    },
  };
  const entry = tgpu.computeFn({ workgroupSize: [1] })(() => {
    const x = pasted.$;
  });
  const result = linker.describe([entry]);
  if (!result.entry) throw new Error('Missing entry');
  expect(linker.output([entry]).code).toContain('fn helper(');
  expect(linker.output([result.entry]).code).toBe(linker.output([entry]).code);
});

it('does not duplicate an item when a nested request names it first', () => {
  const linker = unstable_linker();
  let active = false;
  const nest = tgpu.comptime((): number => {
    if (!active) {
      active = true;
      linker.describe([f]);
    }
    return 1;
  });
  const f = tgpu.fn([], d.f32)(() => nest());
  const first = linker.describe([f]);
  expect.soft(first.entry).toBe(linker.describe([f]).entry);
  expect(linker.records).toHaveLength(1);
});

it('does not reserve a group for a layout reached only by folded code', () => {
  const layout = tgpu.bindGroupLayout({ x: { uniform: d.f32 } });
  const Pair = d.arrayOf(d.f32, 2);
  const pair = tgpu.fn([], Pair)(() => Pair([layout.$.x, 0]));
  const length = tgpu.fn([], d.u32)(() => d.u32(pair().length));
  const linker = unstable_linker();
  linker.describe([length]);
  expect(linker.output([length]).code).not.toContain('@group');
  const pinned = tgpu.bindGroupLayout({ y: { uniform: d.u32 } }).$idx(0);
  expect(() => linker.describe([pinned])).not.toThrow();
});

it('reserves fixed names declared by a raw declaration', () => {
  const fixed = tgpu['~unstable'].declare('const answer = 42u;');
  const generated = tgpu
    .fn(
      [],
      d.u32,
    )(() => 1)
    .$name('answer');
  const linker = unstable_linker();
  linker.describe([fixed]);
  linker.describe([generated]);
  expect(linker.output([fixed, generated]).code).not.toContain('fn answer(');
});

it('replays a nested name lookup from a cached lazy', () => {
  const linker = unstable_linker();
  const helper = tgpu
    .fn(
      [],
      d.f32,
    )(() => 1)
    .$name('helper');
  const x = tgpu.lazy(() => {
    const name = linker.describe([helper]).entry?.name;
    return tgpu['~unstable'].rawCodeSnippet(`${name}()`, d.f32, 'runtime');
  });
  const a = tgpu.fn([], d.f32)(() => x.$);
  const b = tgpu.fn([], d.f32)(() => x.$ + 1);
  linker.describe([a]);
  expect(linker.output([a]).code).toContain('fn helper(');
  linker.describe([b]);
  expect(linker.output([b]).code).toContain('helper()');
  expect(linker.output([b]).code).toContain('fn helper(');
});

it('lists a compute entry with a raw WGSL body', () => {
  const raw = tgpu.computeFn({ workgroupSize: [1] })`{ let value = 42u; }`;
  const linked = unstable_link([raw]);
  expect(linked.code).toContain('@compute @workgroup_size(1) fn');
  expect(linked.entryPoints.map((e) => e.stage)).toEqual(['compute']);
});

it('rejects resources of different roots captured by functions', ({ root, device }) => {
  const other = tgpu.initFromDevice({ device });
  const a = root.createUniform(d.f32);
  const b = other.createUniform(d.f32);
  const f = tgpu.fn([], d.f32)(() => a.$ + b.$);
  expect(() => unstable_link([f])).toThrow(/root/);
});

it('keeps the same catch-all when an unrelated layout is added', ({ root }) => {
  const u = root.createUniform(d.u32);
  const layout = tgpu.bindGroupLayout({ x: { uniform: d.u32 } });
  const linker = unstable_linker();
  linker.describe([u]);
  const before = linker.output([u]).catchall;
  expect(before).toBeDefined();
  linker.describe([layout]);
  expect(linker.output([u]).catchall?.[1] === before?.[1]).toBe(true);
});

it('keeps distinct log sites out of a record-only projection', ({ root }) => {
  const a = root.createComputePipeline({
    compute: tgpu.computeFn({ workgroupSize: [1] })(() => {
      console.log(d.u32(1));
    }),
  });
  const b = root.createComputePipeline({
    compute: tgpu.computeFn({ workgroupSize: [1] })(() => {
      console.log(d.u32(2));
    }),
  });
  const linked = unstable_link([a, b]);
  const byRecord = linked.output(linked.rootsOf(a));
  expect(byRecord.code).toBe(linked.output([a]).code);
  expect(byRecord.logResources?.logIdToMeta.size).toBe(1);
});

it('snapshots the input list before returning a one-shot link', () => {
  const f = tgpu.fn([], d.f32)(() => 1);
  const items = [f];
  const linked = unstable_link(items);
  items.length = 0;
  expect(linked.records).toHaveLength(1);
  expect(linked.code).toBe(linked.output([f]).code);
});
