import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTypegpuTransform } from 'unplugin-typegpu';
import { describe, expect, it } from 'vitest';
import { transformPrecompile } from '../src/compiler/transform.ts';
import { type Run, runBoth } from './utils/runBoth.ts';

const SHARED = ['shaderModule', 'computePipeline', 'renderPipeline', 'sampler'];

/**
 * Everything an app did and got has to be the same. Except for what calls of staged functions share,
 * of which there may be less: pipelines and samplers can't be changed, so one does for all calls
 */
function expectSame({ dev, pruned }: { dev: Run; pruned: Run }) {
  expect(pruned.code).not.toContain('typegpu/src');
  expect(pruned.result).toStrictEqual(dev.result);
  expect(pruned.work).toStrictEqual(dev.work);
  expect(pruned.writes).toStrictEqual(dev.writes);
  expect(pruned.textures).toStrictEqual(dev.textures);
  for (const kind of new Set([...Object.keys(dev.created), ...Object.keys(pruned.created)])) {
    const [inDev, inPruned] = [dev.created[kind] ?? 0, pruned.created[kind] ?? 0];
    if (SHARED.includes(kind)) {
      expect(inPruned, kind).toBeLessThanOrEqual(inDev);
    } else {
      expect(inPruned, kind).toBe(inDev);
    }
  }
}

describe('createJumpFlood of @typegpu/sdf, staged as it is', async () => {
  const runs = await runBoth('runtime/jumpFloodStaged/index.ts');

  it('works the same precompiled', () => {
    expect(runs.dev.work.length).toBeGreaterThan(0);
    expectSame(runs);
  });

  it('makes pipelines once for every size', () => {
    // Three for the thumbnail made at build time, and three for all of the sizes
    expect(runs.pruned.created.computePipeline).toBe(6);
  });
});

describe('create of @typegpu/radiance-cascades, staged as it is', async () => {
  const runs = await runBoth('runtime/radianceCascadesStaged/index.ts');

  it('works the same precompiled', () => {
    expect(runs.dev.work.length).toBeGreaterThan(0);
    expectSame(runs);
  });

  it('makes pipelines once for every size', () => {
    expect(runs.pruned.created.computePipeline).toBe(3);
  });
});

describe('semantics of staged functions', async () => {
  const { dev, pruned } = await runBoth('runtime/stagedSemantics/index.ts');
  const results = pruned.result as Record<string, unknown>;

  it.each(Object.entries(dev.result as Record<string, unknown>))('%s', (name, expected) => {
    expect(results[name]).toStrictEqual(expected);
  });
});

describe('resources of staged functions', async () => {
  const runs = await runBoth('runtime/stagedGpu/index.ts');

  it('works the same precompiled', () => {
    expect(runs.dev.work.length).toBeGreaterThan(0);
    expectSame(runs);
  });
});

describe('buffers of any length', async () => {
  const runs = await runBoth('runtime/stagedBuffer/index.ts');

  it('works the same precompiled', () => {
    expect(runs.dev.work.length).toBeGreaterThan(0);
    expectSame(runs);
  });

  it('makes a pipeline once for all of them', () => {
    expect(runs.pruned.created.computePipeline).toBe(2);
  });
});

describe('published packages', () => {
  it('can be staged, though unplugin-typegpu went through them already', async () => {
    const source = `import { d, tgpu } from 'typegpu';
export function create({ root, factor, count }) {
  const total = root.createMutable(d.f32);
  const add = tgpu.computeFn({ workgroupSize: [1] })(() => { 'use gpu'; total.$ += factor; });
  const pipeline = root.createComputePipeline({ compute: add });
  return () => pipeline.dispatchWorkgroups(count);
}`;
    // Next to the fixtures, for it to resolve TypeGPU
    const dir = await mkdtemp(join(import.meta.dirname, 'fixtures/published-'));
    try {
      const published = createTypegpuTransform({})(source, join(dir, 'lib.js'));
      const code = published?.code;
      expect(code).toContain('__TYPEGPU_META__');
      expect(code).toContain('__TYPEGPU_AUTONAME__');
      await writeFile(join(dir, 'lib.js'), code as string);
      const result = await transformPrecompile(
        `import { runtime } from 'typegpu';
import { precompile } from '@typegpu/prune';
import { create } from './lib.js';
export const app = precompile((root) => runtime.staged((count) => create({ root, factor: 3, count })));`,
        join(dir, 'app.ts'),
      );
      expect(result?.code).toMatch(/fn add\(\)\{total\+?=[^}]*3f;\}/);
    } finally {
      await rm(dir, { recursive: true });
    }
  });
});

describe('what staging can not do is reported', () => {
  const stage = (body: string, before = '') =>
    transformPrecompile(
      `import { d, tgpu, runtime } from 'typegpu';
import { precompile } from '@typegpu/prune';
export const app = precompile((root) => {
  const u = root.createMutable(d.f32);
  const pipeline = (fn: () => void) =>
    root.createComputePipeline({ compute: tgpu.computeFn({ workgroupSize: [1] })(fn) });
  const others: Record<string, unknown> = {};
  ${before}
  const f = runtime.staged((x: any) => { ${body} });
  return { f, others };
});`,
      new URL('./fixtures/inline.ts', import.meta.url).pathname,
    );

  it.each<[string, RegExp, string, string?]>([
    [
      'a GPU function that uses a value from runtime',
      /a GPU function uses 'x', known only at runtime\. Pass it through a uniform/,
      `pipeline(() => { 'use gpu'; u.$ = x; }).dispatchWorkgroups(1);`,
    ],
    [
      'a pipeline that depends on one',
      /createComputePipeline\(\) has to run at build time, but it's given 'x', known only/,
      `root.createComputePipeline({ compute: x });`,
    ],
    [
      'a GPU function that uses a variable that changes',
      /a GPU function uses 'k'/,
      `let k = 1; const fn = () => { 'use gpu'; u.$ = k; }; k = 2; pipeline(fn).dispatchWorkgroups(1);`,
    ],
    [
      'baking in an object that runtime could change',
      /'scale \(it can change at runtime, Object\.freeze\(\)/,
      `const s = options.scale; pipeline(() => { 'use gpu'; u.$ = s; }).dispatchWorkgroups(x);`,
      `const options = { scale: 1 }; others.set = runtime((v: number) => { options.scale = v; });`,
    ],
    [
      'getters of objects from outside',
      /getters and setters of objects used at runtime are not supported/,
      'return source.now + x;',
      'const source = { get now() { return Date.now(); } };',
    ],
    ['making getters', /getters and setters can't be staged/, 'return { get x() { return x; } };'],
    [
      'leaving a loop known at build time, at runtime',
      /'break' depends on a value known only at runtime/,
      'for (let i = 0; i < 3; i++) { if (i === x) break; }',
    ],
    [
      'going over a list that runtime could change meanwhile',
      /a list is used by code that runs at runtime, inside of a loop over it/,
      'const list = [1, 2]; for (const item of list) x(list, item);',
    ],
    [
      'variables shared by cases of a switch',
      /'q' is declared in one case of a switch and used in another/,
      'switch (x) { case 1: let q; default: q = 2; return q; }',
    ],
  ])('%s', async (_, message, body, before) => {
    await expect(stage(body, before)).rejects.toThrow(message);
  });

  it('allows baking in frozen objects', async () => {
    const result = await stage(
      `const s = options.scale; pipeline(() => { 'use gpu'; u.$ = s; }).dispatchWorkgroups(x);`,
      `const options = Object.freeze({ scale: 7 }); others.get = runtime(() => options);`,
    );
    expect(result?.code).toContain('u=7f');
  });

  it('throws at runtime when data TypeGPU was given is changed', async () => {
    // It would be a silent difference: the buffer is created later, by then with other contents
    const result = await stage(
      `const data = [1, 2]; const b = root.createBuffer(d.arrayOf(d.f32, 2), data); if (x) data[0] = 9; return b;`,
    );
    expect(result?.code).toContain('Object.freeze(');
  });
});
