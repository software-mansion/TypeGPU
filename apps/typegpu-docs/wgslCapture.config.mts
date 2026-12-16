const capture = {
  name:'capture', enforce:'pre' as const,
  transform(src:string,id:string){
    const pre = `import { appendFileSync as _append } from 'node:fs'; import {serialize as _serialize} from 'node:v8';
const captureWGSL = (data) => {
 const site = (new Error().stack??'').split('\\n').filter(x=>x.includes('.test.ts')||x.includes('examples/'))[0]??'';
 _append('/private/tmp/claude-502/-Users-iwo--t3-worktrees-wigsill-0ec59958-6e7340dc08233f12/5d18c1a3-73c3-4dd7-90ff-abf3c6f3d2e9/scratchpad/wgslbench/corpus/'+process.cwd().split('/').pop()+'-'+process.pid+'.txt',_serialize([site,...data]).toString('base64')+'\\n');
};
`;
    if (id.endsWith('/typegpu/src/resolutionCtx.ts')) return pre + src.replace('module: moduleOf(snippet.value, options.enableExtensions ?? []),','module: ((m)=>{captureWGSL(["module",m]); return m})(moduleOf(snippet.value, options.enableExtensions ?? [])),');
    if (id.endsWith('/typegpu/src/core/resolve/externals.ts')) return pre + src.replace('const keys = Object.keys(externalMap);','const keys = Object.keys(externalMap); captureWGSL(["externals",wgsl,keys]);');
  }
};
import { createJiti } from 'jiti';
import type TypeGPUPlugin from 'unplugin-typegpu/vite';
import { imagetools } from 'vite-imagetools';
import { defineConfig, type Plugin } from 'vitest/config';
import { typegpuBuiltAliases } from 'typegpu-testing-utility/config';

const jiti = createJiti(import.meta.url);
const typegpu = await jiti.import<typeof TypeGPUPlugin>('unplugin-typegpu/vite', { default: true });

export default defineConfig({
  plugins: [capture, typegpu({ include: [/\.m?[jt]sx?/] }), imagetools()] as Plugin[],
  resolve: {
    alias: typegpuBuiltAliases(),
  },
  server: {
    proxy: {
      '/TypeGPU': {
        // Usually where the TypeGPU dev server is
        // hosted.
        target: 'http://localhost:4321',
        changeOrigin: true,
      },
    },
  },
  test: {
include:['tests/individual-example-tests/*.test.ts'],
},});
