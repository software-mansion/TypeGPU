import { defineConfig } from 'tsdown';
import typegpu from 'unplugin-typegpu/rolldown';

export default defineConfig({
  entry: ['src/index.ts'],
  plugins: [typegpu({ exclude: /\.d\.ts$/ })],
  outDir: 'dist',
  format: 'esm',
  dts: true,
  tsconfig: './tsconfig.build.json',
  platform: 'neutral',
  unbundle: true,
  sourcemap: false,
  target: false,
});
