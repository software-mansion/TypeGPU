import { describe, expect, it } from 'vitest';
import { fileURLToPath } from 'node:url';
import { transformPrecompile } from '../src/compiler/transform.ts';
import { runBoth } from './utils/runBoth.ts';

describe('a module that is a single function', async () => {
  const { dev, pruned } = await runBoth('runtime/blur/index.ts');

  it('drops TypeGPU from the bundle', () => {
    expect(pruned.code).not.toContain('typegpu/src');
  });

  it('gives the same result, and does the same work', () => {
    expect(pruned.result).toStrictEqual({
      stats: { warm: true, sizes: [100, 1000] },
      radius: 8,
      results: [1, 2, 3],
    });
    expect(pruned.result).toStrictEqual(dev.result);
    expect(pruned.work).toStrictEqual(dev.work);
    expect(pruned.writes).toStrictEqual(dev.writes);
  });
});

describe('closures', async () => {
  const { dev, pruned } = await runBoth('runtime/semantics/index.ts');

  it('behave as they do without precompiling', () => {
    expect(pruned.code).not.toContain('typegpu/src');
    expect(pruned.result).toStrictEqual(dev.result);
  });

  it('keep variables of each scope apart, and shared ones shared', () => {
    expect(pruned.result).toMatchObject({
      counters: [12, 21],
      log: ['a', 'b'],
      swizzled: [[9, 2], [3, 2, 9], 9, 9, 'vec3f', 'vec2f', [2, 50]],
      destroyed: [false, true, true],
    });
  });
});

describe('a runtime function called at build time and at runtime', async () => {
  const { dev, pruned } = await runBoth('runtime/plan/index.ts');

  it('gives the same result, and does the same work', () => {
    expect(pruned.code).not.toContain('typegpu/src');
    expect(pruned.result).toStrictEqual([
      { count: 4, warm: ['warm'], runs: 2, scale: 3 },
      { count: 8, warm: ['warm'], runs: 2, scale: 3 },
    ]);
    expect(pruned.result).toStrictEqual(dev.result);
    expect(pruned.work).toStrictEqual(dev.work);
    expect(pruned.writes).toStrictEqual(dev.writes);
  });

  it('keeps one GPU pipeline for all the ones derived from it', () => {
    const pipelines = (run: typeof dev) =>
      run.log.filter(({ kind }) => kind === 'computePipeline').length;
    expect(pipelines(dev)).toBe(1);
    expect(pipelines(pruned)).toBe(1);
  });
});

describe('module-level state', async () => {
  const { dev, pruned } = await runBoth('runtime/moduleState/index.ts');

  it('is shared by everything on full TypeGPU', () => {
    expect(dev.result).toStrictEqual({ ids: [1, 2, 3], hits: [1, 2, 3], calls: [1, 2, 3] });
  });

  // Each precompile() is evaluated on its own, so there is nothing to share between them
  it('is shared only within one precompile() once pruned', () => {
    expect(pruned.result).toStrictEqual({ ids: [1, 2, 1], hits: [1, 2, 1], calls: [1, 2, 1] });
  });
});

describe('diagnostics', () => {
  const filename = fileURLToPath(new URL('./fixtures/inline.ts', import.meta.url));
  const transform = (body: string) =>
    transformPrecompile(
      `import { d, std, tgpu, runtime } from 'typegpu';
import { precompile } from '@typegpu/prune';
export const gpu = precompile((root) => {
${body}
});`,
      filename,
    );

  it("doesn't take what a marked function is given for a shader", async () => {
    const result = await transform(
      'return { run: runtime(() => runtime((fn: () => number) => fn() + 1)(() => 42)) };',
    );
    expect(result?.code).toContain('const __f0 = () => (((fn) => (fn() + (1)))(() => (42)));');
  });

  it('names what a function captures that has no place at runtime', async () => {
    await expect(
      transform('const f = tgpu.fn([], d.f32)(() => 1); return { run: runtime(() => f()) };'),
    ).rejects.toThrow(/'f': this function can't be used at runtime/);
    await expect(transform('return { run: runtime(() => std.max(1, 2)) };')).rejects.toThrow(
      /'std\.max': this function can't be used at runtime/,
    );
  });

  it('rejects creating pipelines at runtime', async () => {
    await expect(
      transform('return { run: runtime(() => root.createComputePipeline({} as never)) };'),
    ).rejects.toThrow(/root\.createComputePipeline isn't available at runtime/);
  });

  it("rejects 'this' of the function around, which isn't there at runtime", async () => {
    await expect(
      transform(`function make(this: { x: number }) { return runtime(() => this.x); }
        return { run: make.call({ x: 1 }) };`),
    ).rejects.toThrow(/'this' of the function around it can't be used in runtime functions/);
    const own = 'return { run: runtime(() => ({ a: 1, b() { return (() => this.a)(); } })) };';
    await expect(transform(own)).resolves.toBeDefined();
  });

  it('lets runtime functions be called at build time too', async () => {
    const result = await transform(`
      const double = (n: number) => ({ get: () => n * 2 });
      return { double: runtime(double), four: runtime(double)(4) };`);
    expect(result?.code).toContain('() => (4 * (2))');
  });

  it('rejects objects with getters, which would be read once', async () => {
    await expect(
      transform(
        'const clock = { get now() { return 1; } }; return { run: runtime(() => clock.now) };',
      ),
    ).rejects.toThrow(/now: getters and setters of objects used at runtime are not supported/);
  });

  it('rejects syntax without an IR, pointing at it', async () => {
    await expect(transform('return { run: runtime(function* () { yield 1; }) };')).rejects.toThrow(
      /Generators can't be used in runtime functions/,
    );
  });

  it('rejects returning functions that are not marked', async () => {
    await expect(transform('runtime(() => {}); return { run: () => 1 };')).rejects.toThrow(
      /result\.run: functions can't be returned from precompile\(\) unless they are marked/,
    );
  });

  it('evaluates schemas at build time, but for lengths known at runtime', async () => {
    const result = await transform(`
      const T = d.struct({ a: d.vec3f });
      return { make: runtime((n: number) => [d.arrayOf(T, 4), d.arrayOf(T, n), d.sizeOf(T)]) };`);
    expect(result?.code).toMatch(/\[__s0, __r0\(n\), 16\]/);
  });
});

describe('a module with its instance in the same function', async () => {
  const { dev, pruned } = await runBoth('runtime/module/index.ts');
  const split = await runBoth('module/index.ts');

  it('does the same work as a definition with an instance does', () => {
    expect(pruned.code).not.toContain('typegpu/src');
    expect(pruned.work).toStrictEqual(dev.work);
    expect(pruned.writes).toStrictEqual(dev.writes);
    expect(pruned.work).toStrictEqual(split.pruned.work);
    expect(pruned.writes).toStrictEqual(split.pruned.writes);
  });
});
