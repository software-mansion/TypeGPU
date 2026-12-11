import virtual from '@rollup/plugin-virtual';
import { rollup } from 'rollup';
import { describe, expect, test } from 'vitest';
import rollupPlugin from '../src/rollup.ts';

async function bundle(modules: Record<string, string>) {
  const build = await rollup({
    input: 'entry',
    plugins: [virtual(modules), rollupPlugin({ include: [/virtual:/], autoNamingEnabled: false })],
  });
  const generated = await build.generate({ format: 'iife' });
  return generated.output[0].code;
}

/**
 * Runs the bundle, and returns whatever it assigned to `globalThis.result`
 */
function run(code: string): unknown {
  const scope: { result?: unknown } = {};
  // The plugin replaces operators with calls to functions that typegpu provides at runtime
  const mul = (a: number, b: number) => a * b;
  // oxlint-disable-next-line typescript/no-implied-eval
  new Function('globalThis', '__tsover_mul', code)(scope, mul);
  return scope.result;
}

describe('tree-shaking of "use gpu" functions', () => {
  const lib = `\
    export const metaOf = (fn) => globalThis.__TYPEGPU_META__?.get(fn)?.name;
    export const early = metaOf(used);

    export function used(a) {
      'use gpu';
      return a * 2;
    }

    export function unused(a) {
      'use gpu';
      return a * 3333;
    }

    export const unusedArrow = (a) => {
      'use gpu';
      return a * 4444;
    };
  `;

  test('unused function statements are dropped, along with their metadata', async () => {
    const code = await bundle({
      lib,
      entry: `import { used } from 'lib'; globalThis.result = used(2);`,
    });

    expect(code).toContain('name: "used"');
    expect(code).not.toContain('3333');
    expect(code).not.toContain('name: "unused"');
    expect(code).not.toContain('4444');
    expect(code).not.toContain('name: "unusedArrow"');
  });

  test('used function statements keep their metadata, even before they are declared', async () => {
    const code = await bundle({
      lib,
      entry: `\
        import { used, early, metaOf } from 'lib';
        globalThis.result = { early, late: metaOf(used), value: used(2) };
      `,
    });

    expect(run(code)).toStrictEqual({ early: 'used', late: 'used', value: 4 });
  });
});
