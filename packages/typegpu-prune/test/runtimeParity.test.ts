import { describe, expect, it } from 'vitest';
import { fileURLToPath } from 'node:url';
import { transformPrecompile } from '../src/compiler/transform.ts';
import { runBoth } from './utils/runBoth.ts';

describe('values and state of runtime functions', async () => {
  const { dev, pruned } = await runBoth('runtime/parity/index.ts');

  it.each(['values', 'state', 'names', 'schemas', 'order'])('are the same: %s', (part) => {
    const of = (run: typeof dev) => (run.result as Record<string, unknown>)[part];
    expect(of(dev)).toBeDefined();
    expect(of(pruned)).toStrictEqual(of(dev));
  });

  it('do not need TypeGPU', () => {
    expect(pruned.code).not.toContain('typegpu/src');
  });
});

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

describe('what is only known at runtime', () => {
  it.concurrent.each([
    ['navigator.language', /navigator\.language was read at build time/],
    ['navigator.maxTouchPoints > 0', /navigator\.maxTouchPoints was read at build time/],
    ['devicePixelRatio', /'devicePixelRatio' was read at build time/],
    ['globalThis.devicePixelRatio ?? 1', /'devicePixelRatio' was read at build time/],
    ["typeof window !== 'undefined'", /'window' was read at build time/],
  ])('rejects %s in the arrow', async (code, message) => {
    await expect(transform(`const x = ${code}; return { x };`)).rejects.toThrow(message);
  });

  it.concurrent.each([
    ['Math.random()', 'Math.random()'],
    ['Date.now()', 'Date.now()'],
    ['+new Date()', 'new Date()'],
    ['performance.now()', 'performance.now()'],
    ['crypto.getRandomValues(new Uint8Array(1))[0]', 'crypto.getRandomValues()'],
    ['root.device.limits.maxBufferSize', 'root.device.limits.maxBufferSize'],
  ])('warns about %s in the arrow', async (code, what) => {
    const result = await transform(`const x = ${code}; return { x };`);
    expect(result?.warnings).toStrictEqual([
      expect.stringMatching(`${what.replace(/[().]/g, '\\$&')} was (?:called|read) at build time`),
    ]);
  });

  it('allows all of it in runtime functions, and what does not depend on it in the arrow', async () => {
    const result = await transform(`
      root.createBuffer(d.f32);
      const epoch = new Date(0).getTime();
      return { x: runtime(() => [Math.random(), Date.now(), devicePixelRatio, navigator.language, epoch]) };`);
    expect(result?.warnings).toStrictEqual([]);
  });
});

describe('what can not be kept', () => {
  it.concurrent.each([
    ['getters', 'let n = 0; return { get n() { return n; } };', /getters and setters, such as 'n'/],
    ['symbol keys', "return { [Symbol('a')]: 1 };", /properties with a symbol as the key/],
    [
      'hidden properties',
      "return Object.defineProperty({}, 'a', { value: 1 });",
      /properties that aren't enumerable, such as 'a'/,
    ],
    ['arrays with properties', 'return Object.assign([1], { a: 1 });', /arrays with properties/],
    ['sealed objects', 'return Object.seal({ a: 1 });', /objects that are sealed/],
    ['subclasses', 'return new (class List extends Array {})();', /an instance of List/],
    ['instances', 'return { a: new (class Foo {})() };', /result\.a: an instance of Foo/],
    [
      'shared memory',
      'const a = new Float32Array(1); return [a, new Uint32Array(a.buffer)];',
      /arrays that share their memory/,
    ],
    [
      'functions with properties',
      'return Object.assign(runtime(() => 1), { version: 1 });',
      /functions with properties, such as 'version'/,
    ],
    [
      'outer this',
      'return (function () { return runtime(() => this); })();',
      /'this' of a function/,
    ],
    [
      'members that are gone',
      'const T = d.arrayOf(d.f32, 2); return runtime(() => T.elementCount);',
      /T\.elementCount isn't available at runtime/,
    ],
    [
      'functions without a source',
      'return runtime(Math.max);',
      /runtime\(\) needs a function written in a module that imports runtime\(\)/,
    ],
  ])('rejects %s', async (_, body, message) => {
    await expect(transform(body)).rejects.toThrow(message);
  });
});

describe('state of a module', () => {
  it('warns when runtime functions change it, as it is not shared', async () => {
    const result = await transformPrecompile(
      `import { precompile } from '@typegpu/prune';
import { createIds } from './runtime/moduleState.ts';
export const gpu = precompile(() => createIds());`,
      filename,
    );
    expect(result?.warnings).toStrictEqual([
      expect.stringMatching(/Math\.random is called when the module loads/),
      expect.stringMatching(/'names' belongs to the module/),
      expect.stringMatching(/'next' belongs to the module, and is changed by a runtime function/),
    ]);
    // For builds that watch files to run again
    expect(result?.dependencies).toContainEqual(expect.stringMatching(/runtime\/moduleState\.ts$/));
  });
});

describe('builds at the same time', () => {
  it('do not mix up what they evaluate', async () => {
    const dateBefore = Date;
    const wait = (ms: number) => `await new Promise((resolve) => setTimeout(resolve, ${ms}));`;
    const app = (name: string, ms: number) =>
      transformPrecompile(
        `import { runtime } from 'typegpu';
import { precompile } from '@typegpu/prune';
export const gpu = precompile(async () => {
  const log: string[] = [];
  ${wait(ms)}
  runtime.init(() => { log.push('${name}'); });
  ${wait(ms)}
  return { get: runtime(() => log) };
});`,
        filename,
      );
    const results = await Promise.all([app('first', 100), app('second', 200), app('third', 50)]);
    for (const [idx, name] of ['first', 'second', 'third'].entries()) {
      expect(results[idx]?.code.match(/first|second|third/g)).toStrictEqual([name]);
    }
    expect(Date).toBe(dateBefore);
    expect(globalThis).not.toHaveProperty('__TYPEGPU_PRUNE_INIT__', expect.anything());
  });
});
