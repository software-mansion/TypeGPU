import { build as esbuild } from 'esbuild';
import { rolldown } from 'rolldown';
import { fileURLToPath } from 'node:url';
import { isTestingBuiltTypegpu } from 'typegpu-testing-utility/config';
import { describe, expect, it } from 'vitest';

const packageRoot = fileURLToPath(new URL('..', import.meta.url));
const testBuilt = isTestingBuiltTypegpu();

const entries = {
  typegpu: testBuilt ? 'dist/index.js' : 'src/index.js',
  // Used by other packages, like @typegpu/gl
  'typegpu/~internal': testBuilt ? 'dist/internal.js' : 'src/internal.ts',
};

type Env = 'production' | 'development';

async function bundleWithRolldown(entry: string, env: Env): Promise<string> {
  const bundle = await rolldown({
    input: `${packageRoot}/${entry}`,
    platform: 'browser',
    logLevel: 'silent',
    transform: { define: { 'process.env.NODE_ENV': JSON.stringify(env) } },
  });
  const { output } = await bundle.generate({ format: 'esm' });
  await bundle.close();
  return output[0].code;
}

async function bundleWithEsbuild(entry: string, env: Env): Promise<string> {
  const result = await esbuild({
    entryPoints: [`${packageRoot}/${entry}`],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'browser',
    logLevel: 'silent',
    define: { 'process.env.NODE_ENV': JSON.stringify(env) },
    // esbuild only drops dead branches when minifying syntax.
    // Identifiers are kept, so that we can look for them.
    minifySyntax: true,
  });
  return result.outputFiles[0]?.text ?? '';
}

const bundlers = {
  rolldown: bundleWithRolldown,
  esbuild: bundleWithEsbuild,
};

/**
 * Names of functions that only exist in tseynit (src/shared/tseynit.ts).
 */
const tseynitMarkers = ['stringifyStatement', 'stringifyExpression', 'wrapIfComplex'];

function findTseynitMarkers(code: string): string[] {
  return tseynitMarkers.filter((marker) => code.includes(marker));
}

describe('production bundle', () => {
  describe.each(Object.entries(bundlers))('bundled with %s', (_, bundle) => {
    it.each(Object.entries(entries))(
      `does not include tseynit when importing '%s'`,
      async (_, entry) => {
        const [production, development] = await Promise.all([
          bundle(entry, 'production'),
          bundle(entry, 'development'),
        ]);

        // Making sure that the markers would be found if tseynit was included
        expect(findTseynitMarkers(development)).toStrictEqual(tseynitMarkers);
        expect(findTseynitMarkers(production)).toStrictEqual([]);
      },
      30_000,
    );
  });
});
