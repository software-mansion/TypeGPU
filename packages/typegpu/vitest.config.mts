import { dirname, resolve, sep } from 'node:path';
import { createJiti } from 'jiti';
import type TypeGPUPlugin from 'unplugin-typegpu/vite';
import { configDefaults, defineConfig } from 'vitest/config';
import {
  isTestingBuiltTypegpu,
  typegpuBuiltAliases,
  validateModuleSetup,
} from 'typegpu-testing-utility/config';

const jiti = createJiti(import.meta.url);
const typegpu = await jiti.import<typeof TypeGPUPlugin>('unplugin-typegpu/vite', { default: true });
const testBuilt = isTestingBuiltTypegpu();
const src = resolve(import.meta.dirname, 'src') + sep;
const dist = resolve(import.meta.dirname, 'dist');

export default defineConfig({
  plugins: [
    typegpu({ forceTgpuAlias: 'tgpu', earlyPruning: false, unstable_sourceMaps: true }),
    // Tests and their helpers import private modules too. Share symbols and metadata
    // with the built package by resolving those imports to the same tsc output.
    testBuilt && {
      name: 'typegpu-built-internals',
      enforce: 'pre',
      resolveId(id, importer) {
        if (!importer || !id.includes('../src/')) return;
        const path = resolve(dirname(importer), id);
        if (!path.startsWith(src)) return;
        const output = path.slice(src.length).replace(/\.ts$/, '.js');
        return resolve(dist, output).replaceAll(sep, '/');
      },
    },
  ],
  resolve: {
    alias: typegpuBuiltAliases(),
  },
  test: {
    setupFiles: [validateModuleSetup, 'tests/setupErrorSource.ts'],
    exclude: testBuilt
      ? [...configDefaults.exclude, 'tests/internal/**/*.{test,spec}.?(c|m)[jt]s?(x)']
      : configDefaults.exclude,
    globalSetup: ['setupVitest.ts'],
  },
});
