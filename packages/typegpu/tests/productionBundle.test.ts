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

type BundleOptions = {
  nodeEnv: 'production' | 'development';
  /**
   * Whether the bundler resolves `#env` through the `development`/`production` condition
   * matching `nodeEnv`, or falls back to the `NODE_ENV` check.
   */
  useCondition: boolean;
};

// Neither bundler mangles names or strips comments here, so both annotate
// the output with the path of each module that contributed code to it.

async function bundleWithRolldown(entry: string, options: BundleOptions): Promise<string> {
  const bundle = await rolldown({
    input: `${packageRoot}/${entry}`,
    platform: 'browser',
    logLevel: 'silent',
    transform: { define: { 'process.env.NODE_ENV': JSON.stringify(options.nodeEnv) } },
    ...(options.useCondition
      ? { resolve: { conditionNames: [options.nodeEnv, 'browser', 'import', 'default'] } }
      : {}),
  });
  const { output } = await bundle.generate({ format: 'esm' });
  await bundle.close();
  return output.map((chunk) => (chunk.type === 'chunk' ? chunk.code : '')).join('\n');
}

async function bundleWithEsbuild(entry: string, options: BundleOptions): Promise<string> {
  const result = await esbuild({
    entryPoints: [`${packageRoot}/${entry}`],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'browser',
    logLevel: 'silent',
    define: { 'process.env.NODE_ENV': JSON.stringify(options.nodeEnv) },
    conditions: options.useCondition ? [options.nodeEnv] : [],
    // esbuild only inlines constants from other modules, like `DEV`, when minifying syntax
    minifySyntax: true,
  });
  return result.outputFiles.map((file) => file.text).join('\n');
}

const bundlers = {
  rolldown: bundleWithRolldown,
  esbuild: bundleWithEsbuild,
};

const resolutions = {
  'with the production condition': true,
  'with the NODE_ENV fallback': false,
};

const tseynitModule = /\bshared\/tseynit\.[jt]s\b/;

function withoutComments(code: string): string {
  return code.replaceAll(/\/\*[\s\S]*?\*\//g, '').replaceAll(/^\s*\/\/.*$/gm, '');
}

describe('production bundle', () => {
  describe.each(Object.entries(bundlers))('bundled with %s', (_, bundle) => {
    describe.each(Object.entries(resolutions))('%s', (_, useCondition) => {
      it.each(Object.entries(entries))(
        `does not include tseynit when importing '%s'`,
        async (_, entry) => {
          const [production, development] = await Promise.all([
            bundle(entry, { nodeEnv: 'production', useCondition }),
            bundle(entry, { nodeEnv: 'development', useCondition }),
          ]);

          // Making sure that we would notice if tseynit was included
          expect(development).toMatch(tseynitModule);
          expect(production).not.toMatch(tseynitModule);
        },
        30_000,
      );

      it('replaces every use of `DEV` with its value', async () => {
        // Otherwise, the branches it guards stay in the bundle
        const production = await bundle(entries.typegpu, { nodeEnv: 'production', useCondition });
        expect(withoutComments(production)).not.toMatch(/\bDEV\b/);
      }, 30_000);
    });
  });
});
