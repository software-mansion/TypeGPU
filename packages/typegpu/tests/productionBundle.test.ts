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

// Neither bundler minifies here, so both annotate the output with
// the path of each module that contributed code to it.

async function bundleWithRolldown(entry: string, env: Env): Promise<string> {
  const bundle = await rolldown({
    input: `${packageRoot}/${entry}`,
    platform: 'browser',
    logLevel: 'silent',
    transform: { define: { 'process.env.NODE_ENV': JSON.stringify(env) } },
  });
  const { output } = await bundle.generate({ format: 'esm' });
  await bundle.close();
  return output.map((chunk) => (chunk.type === 'chunk' ? chunk.code : '')).join('\n');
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
  });
  return result.outputFiles.map((file) => file.text).join('\n');
}

const bundlers = {
  rolldown: bundleWithRolldown,
  esbuild: bundleWithEsbuild,
};

const tseynitModule = /\bshared\/tseynit\.[jt]s\b/;

describe('production bundle', () => {
  describe.each(Object.entries(bundlers))('bundled with %s', (_, bundle) => {
    it.each(Object.entries(entries))(
      `does not include tseynit when importing '%s'`,
      async (_, entry) => {
        const [production, development] = await Promise.all([
          bundle(entry, 'production'),
          bundle(entry, 'development'),
        ]);

        // Making sure that we would notice if tseynit was included
        expect(development).toMatch(tseynitModule);
        expect(production).not.toMatch(tseynitModule);
      },
      30_000,
    );
  });
});
