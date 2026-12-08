import { gzipSync } from 'node:zlib'; import fs from 'node:fs'; import { createRequire } from 'node:module';
const P = new URL('../../node_modules/.pnpm/', import.meta.url).pathname;
const esbuild = await import(createRequire(import.meta.url).resolve('esbuild', { paths: [P + fs.readdirSync(P).find(d => d.startsWith('esbuild@0.25')) + '/node_modules'] }));
for (const e of process.argv.slice(2)) { const r = await esbuild.build({ entryPoints: [e], bundle: true, format: 'esm', minify: true, write: false, logLevel: 'silent', define: { __TGPU_CODEGEN__: 'false' } }); const c = r.outputFiles[0].text; console.log(e, (gzipSync(c).length/1024).toFixed(1), 'KiB gz codegen=', c.includes('Resolution of the following tree failed')); }
