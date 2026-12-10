import { describe, expect, test } from 'vitest';
import { babelTransform, rollupTransform } from './transform.ts';

const gpuFn = (name: string) => `function ${name}() {\n  'use gpu';\n  return 1;\n}`;

/** The order in which the markers appear in the outputs of both plugins */
async function order(code: string, markers: string[]) {
  const outputs = { babel: babelTransform(code) ?? '', rollup: await rollupTransform(code) };
  return Object.fromEntries(
    Object.entries(outputs).map(([name, output]) => [
      name,
      markers
        .filter((marker) => output.includes(marker))
        .toSorted((a, b) => output.indexOf(a) - output.indexOf(b)),
    ]),
  );
}

describe('transformed function declarations', () => {
  test('stay in place when nothing accesses them before', async () => {
    const code = `
      console.log('before');
      ${gpuFn('g')}
      console.log(g());
    `;

    expect(await order(code, ["console.log('before')", 'let g', 'console.log(g'])).toStrictEqual({
      babel: ["console.log('before')", 'let g', 'console.log(g'],
      rollup: ["console.log('before')", 'let g', 'console.log(g'],
    });
  });

  test('move before the first statement that accesses them', async () => {
    const code = `
      console.log('before');
      console.log(g());
      ${gpuFn('g')}
    `;

    expect(await order(code, ["console.log('before')", 'let g', 'console.log(g'])).toStrictEqual({
      babel: ["console.log('before')", 'let g', 'console.log(g'],
      rollup: ["console.log('before')", 'let g', 'console.log(g'],
    });
  });

  test('move before the first call of a function declaration that accesses them', async () => {
    const code = `
      console.log('before');
      console.log(outer());
      function outer() { return inner(); }
      function inner() { return g(); }
      ${gpuFn('g')}
    `;

    expect(
      await order(code, ["console.log('before')", 'let g', 'console.log(outer']),
    ).toStrictEqual({
      babel: ["console.log('before')", 'let g', 'console.log(outer'],
      rollup: ["console.log('before')", 'let g', 'console.log(outer'],
    });
  });

  test('move before the first call of a function declaration that comes after them', async () => {
    // Nothing between the call and \`g\` mentions \`g\`, but calling \`h\` accesses it
    const code = `
      console.log('before');
      console.log(h());
      ${gpuFn('g')}
      function h() { return g(); }
    `;

    expect(await order(code, ["console.log('before')", 'let g', 'console.log(h'])).toStrictEqual({
      babel: ["console.log('before')", 'let g', 'console.log(h'],
      rollup: ["console.log('before')", 'let g', 'console.log(h'],
    });
  });

  test('handle function declarations that call each other', async () => {
    const code = `
      console.log('before');
      console.log(ping(3));
      function ping(n) { return n > 0 ? pong(n - 1) : g(); }
      function pong(n) { return n > 0 ? ping(n - 1) : g(); }
      ${gpuFn('g')}
    `;

    expect(await order(code, ["console.log('before')", 'let g', 'console.log(ping'])).toStrictEqual(
      {
        babel: ["console.log('before')", 'let g', 'console.log(ping'],
        rollup: ["console.log('before')", 'let g', 'console.log(ping'],
      },
    );
  });

  test('move before a statement with a function that may be called right away', async () => {
    const code = `
      console.log('before');
      console.log([1, 2].map(() => g()));
      ${gpuFn('g')}
    `;

    expect(await order(code, ["console.log('before')", 'let g', 'console.log([1'])).toStrictEqual({
      babel: ["console.log('before')", 'let g', 'console.log([1'],
      rollup: ["console.log('before')", 'let g', 'console.log([1'],
    });
  });

  test('stay in place when only exported by name before', async () => {
    const code = `
      export { g };
      ${gpuFn('g')}
    `;

    expect(await order(code, ['export { g }', 'let g'])).toStrictEqual({
      babel: ['export { g }', 'let g'],
      // Rollup moves exports to the end
      rollup: ['let g', 'export { g }'],
    });
  });
});
