import fs from 'node:fs'; import { createRequire } from 'node:module';
const P = new URL('../../node_modules/.pnpm/', import.meta.url).pathname; const req = createRequire(import.meta.url);
const load = (p, n) => import(req.resolve(n, { paths: [P + fs.readdirSync(P).find(d => d.startsWith(p)) + '/node_modules'] }));
const { rollup } = await load('rollup@4', 'rollup'); const esbuild = await load('esbuild@0.25', 'esbuild');
const nodeResolve = (await load('@rollup+plugin-node-resolve', '@rollup/plugin-node-resolve')).default;
const replace = (await load('@rollup+plugin-replace', '@rollup/plugin-replace')).default;
const b = await rollup({ input: process.argv[2], plugins: [nodeResolve({ extensions: ['.js','.ts'] }), { name: 'ts', transform(code, id) { if (id.endsWith('.ts')) return esbuild.transformSync(code, { loader: 'ts', format: 'esm' }).code; } }, replace({ preventAssignment: true, values: { __TGPU_CODEGEN__: 'false' } })], onwarn() {} });
const { output } = await b.generate({ format: 'esm' });
const groups = {}; let total = 0;
for (const [id, m] of Object.entries(output[0].modules)) { const k = id.replace(/.*typegpu\/dist\//, '').replace(/^(core|tgsl)\/([^/]+).*$/, '$1/$2').replace(/^(std|shared)\/.*$/, "$1/*").replace(/.*\/(tinyest|typed-binary|tsover-runtime)\/.*/, '$1'); groups[k] = (groups[k] ?? 0) + m.renderedLength; total += m.renderedLength; }
console.log('total unminified', (total/1024).toFixed(0), 'KiB');
for (const [k, v] of Object.entries(groups).sort((a, b) => b[1] - a[1]).slice(0, 22)) console.log(((v/total)*100).toFixed(1).padStart(5) + '%', k);
