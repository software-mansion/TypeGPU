// Bundles `entry.ts` against three variants of typegpu's source:
// - `str`: as-is, the IR node lives under `'~wgsir'`
// - `sym`: under a `Symbol`, bundled by esbuild (which turns the top-level `const` into a `var`)
// - `symconst`: same as `sym`, but with the symbol kept as a `const` (like Rolldown does)
import * as esbuild from 'esbuild';
import typegpu from 'unplugin-typegpu/esbuild';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const here = import.meta.dirname;
const typegpuSrc = resolve(here, '../../../../packages/typegpu/src') + '/';

function variantPlugin(variant: 'str' | 'sym'): esbuild.Plugin {
  return {
    name: 'wgsir-key-variant',
    setup(build) {
      build.onLoad({ filter: /packages\/typegpu\/src\/.*\.ts$/ }, (args) => {
        let code = readFileSync(args.path, 'utf8');
        const rel = args.path.slice(typegpuSrc.length);

        if (rel === 'data/snippet.ts') {
          // The same in every variant: asks for the IR node of every snippet's data type
          code = `import * as __wgsir from '#wgsir';\n${code}`;
          code = code.replace(
            /(possibleSideEffects: boolean = true,\n\): Snippet \| ResolvedSnippet \{\n)/,
            '$1  __snipHook.sink = __wgsir.nodeOf(dataType); __snipHook.count++; if (__snipHook.trace !== null) __snipHook.trace.push(dataType);\n',
          );
          code +=
            '\nexport const __snipHook = { sink: undefined as unknown, count: 0, trace: null as unknown[] | null };\n';
          if (!code.includes('__snipHook.sink =')) {
            throw new Error('Could not inject the snip() hook');
          }
        }

        if (variant === 'sym' && code.includes("'~wgsir'")) {
          if (rel === 'wgsir/index.ts') {
            code = code
              .replace("?.['~wgsir']", '?.[$wgsir]')
              .replace("{ '~wgsir'?: TypeNode }", '{ [$wgsir]?: TypeNode }');
            code = `export const $wgsir: unique symbol = Symbol('typegpu:wgsir');\n${code}`;
          } else {
            code = code
              .replace(/'~wgsir':/g, '[wgsir.$wgsir]:')
              .replace(/defineProperty\((\w+), '~wgsir'/g, 'defineProperty($1, wgsir.$wgsir');
          }
          const leftover = code
            .split('\n')
            .filter((line) => line.includes("'~wgsir'") && !/^\s*(\/\/|\*)/.test(line));
          if (leftover.length > 0) {
            throw new Error(`Unhandled '~wgsir' in ${rel}:\n${leftover.join('\n')}`);
          }
        }

        return { contents: code, loader: 'ts' };
      });
    },
  };
}

for (const variant of ['str', 'sym'] as const) {
  await esbuild.build({
    entryPoints: [join(here, 'entry.ts')],
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    mainFields: ['module', 'main'],
    define: { 'process.env.NODE_ENV': '"production"' },
    outfile: join(here, 'out', `${variant}.mjs`),
    plugins: [variantPlugin(variant), typegpu({})],
    logLevel: 'warning',
  });
}

const sym = readFileSync(join(here, 'out/sym.mjs'), 'utf8');
const symconst = sym.replace(/^var \$wgsir = Symbol/m, 'const $wgsir = Symbol');
if (symconst === sym) {
  throw new Error('Could not find the `$wgsir` declaration');
}
writeFileSync(join(here, 'out/symconst.mjs'), symconst);
