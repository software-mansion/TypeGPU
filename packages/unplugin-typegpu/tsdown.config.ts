import { defineConfig } from 'tsdown';

// `$built$` is a workspace-only marker; prepack replaces it with the public export map.
export default defineConfig({
  entry: [
    'src/index.ts',
    'src/rollup.ts',
    'src/babel.ts',
    'src/bun.ts',
    'src/deno.ts',
    'src/node.ts',
    'src/esbuild.ts',
    'src/farm.ts',
    'src/rolldown.ts',
    'src/rolldown-browser.ts',
    'src/rspack.ts',
    'src/vite.ts',
    'src/webpack.ts',
  ],
  outputOptions: {
    exports: 'named',
  },
  deps: {
    onlyBundle: false,
    // tsdown inlines devDependencies by default. With only packages/* installed, TS 7
    // follows webpack into tapable and fast-uri, whose declarations fail to bundle.
    neverBundle: ['rollup', 'webpack'],
  },
  outDir: 'dist',
  format: ['cjs', 'esm'],
  // The export map points at `.js` and `.cjs` files
  fixedExtension: false,
  tsconfig: './tsconfig.json',
  target: 'es2017',
  platform: 'node',
  sourcemap: false,
  dts: true,
});
