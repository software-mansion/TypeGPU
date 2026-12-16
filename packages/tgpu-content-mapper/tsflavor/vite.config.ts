import { defineConfig } from 'vite';
import tsflavor from 'tsflavor/vite';
import typegpu from 'unplugin-typegpu/vite';
import config from './tsconfig.json';

const mapper = config.contentMappers.find((entry) => entry.package === 'tsflavor');
if (!mapper) throw new Error('Missing tsflavor configuration');

export default defineConfig({
  plugins: [tsflavor(mapper.options), typegpu()],
  build: {
    lib: { entry: 'main.ts', formats: ['es'], fileName: 'demo' },
    minify: false,
    outDir: '../target/tsflavor',
    emptyOutDir: false,
    sourcemap: true,
  },
});
