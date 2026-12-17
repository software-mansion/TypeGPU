import { defineConfig } from 'vite';
import tsflavor from 'tsflavor/vite';
import typegpu from 'unplugin-typegpu/vite';

export default defineConfig({
  plugins: [tsflavor(), typegpu()],
  build: {
    lib: { entry: 'main.ts', formats: ['es'], fileName: 'demo' },
    minify: false,
    outDir: '../target/tsflavor',
    emptyOutDir: false,
    sourcemap: true,
  },
});
