import { createRequire } from 'node:module';
import { gzipSync } from 'node:zlib';
import { readFileSync, rmSync, mkdirSync } from 'node:fs';
const P = new URL('../../node_modules/.pnpm/', import.meta.url).pathname;
const req = createRequire(import.meta.url);
const load = (dir, name) => import(req.resolve(name, { paths: [P + dir + '/node_modules'] }));
const entry = process.argv[2] ?? './entry.js';
const marker = 'Resolution of the following tree failed';
const report = (name, flag, code) => console.log(`${name.padEnd(22)} flag=${String(flag).padEnd(9)} ${(code.length/1024).toFixed(1).padStart(6)} KiB min ${(gzipSync(code).length/1024).toFixed(1).padStart(5)} KiB gz  codegen-in-bundle=${code.includes(marker)}`);
const fs = (await import('node:fs'));
const esbuildDir = fs.readdirSync(P).find(d => d.startsWith('esbuild@0.25'));
const rolldownDir = fs.readdirSync(P).find(d => d.startsWith('rolldown@1.2'));
const rollupDir = fs.readdirSync(P).find(d => d.startsWith('rollup@4'));
const replaceDir = fs.readdirSync(P).find(d => d.startsWith('@rollup+plugin-replace'));
const resolveDir = fs.readdirSync(P).find(d => d.startsWith('@rollup+plugin-node-resolve'));
const terserDir = fs.readdirSync(P).find(d => d.startsWith('terser@5'));
const webpackDir = fs.readdirSync(P).find(d => d.startsWith('webpack@5'));
const esbuild = await load(esbuildDir, 'esbuild');
const { rolldown } = await load(rolldownDir, 'rolldown');
const { rollup } = await load(rollupDir, 'rollup');
const replace = (await load(replaceDir, '@rollup/plugin-replace')).default;
const nodeResolve = (await load(resolveDir, '@rollup/plugin-node-resolve')).default;
const { minify } = await load(terserDir, 'terser');
const webpack = (await load(webpackDir, 'webpack')).default;

for (const flag of [undefined, false]) {
  const defs = flag === undefined ? {} : { __TGPU_CODEGEN__: 'false' };
  { const r = await esbuild.build({ entryPoints: [entry], bundle: true, format: 'esm', minify: true, write: false, logLevel: 'silent', define: defs });
    report('esbuild 0.25', flag, r.outputFiles[0].text); }
  { const b = await rolldown({ input: entry, transform: { define: defs }, logLevel: 'silent' });
    const { output } = await b.generate({ format: 'esm', minify: true }); report('rolldown 1.2 (vite 8)', flag, output[0].code); }
  { const b = await rollup({ input: entry, plugins: [nodeResolve({ extensions: ['.js','.ts'] }), { name: 'ts', transform(code, id) { if (id.endsWith('.ts')) return esbuild.transformSync(code, { loader: 'ts', format: 'esm', target: 'es2022' }).code; } }, replace({ preventAssignment: true, values: defs })], onwarn() {} });
    const { output } = await b.generate({ format: 'esm' }); const m = await minify(output[0].code, { module: true, compress: { passes: 2 } }); report('rollup 4 + terser', flag, m.code); }
  { mkdirSync('wp-out', { recursive: true });
    await new Promise((res, rej) => webpack({ mode: 'production', entry, experiments: { topLevelAwait: true, outputModule: true }, output: { path: new URL('./wp-out', import.meta.url).pathname, filename: 'out.js', module: true }, plugins: [new webpack.DefinePlugin(defs)], module: { rules: [{ test: /\.ts$/, loader: new URL('./tsloader.cjs', import.meta.url).pathname }] }, resolve: { extensions: ['.js', '.ts'], extensionAlias: { '.js': ['.js', '.ts'] } } }, (e, s) => e || s.hasErrors() ? rej(e ?? s.toString()) : res()));
    report('webpack 5 (prod)', flag, readFileSync('wp-out/out.js', 'utf8')); }
}
