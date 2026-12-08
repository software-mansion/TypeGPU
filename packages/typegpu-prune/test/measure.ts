import { build } from 'esbuild';
import { gzipSync } from 'node:zlib';
import prune from '../src/plugin/esbuild.ts';
const entry = process.argv[2] ?? 'test/fixtures/boids/index.ts';
for (const precompile of [false, true]) {
  const r = await build({ entryPoints: [entry], bundle: true, format: 'esm', target: 'es2022', minify: true, write: false, outfile: 'out.mjs', metafile: true, logLevel: 'silent', plugins: [prune({ precompile })] });
  const code = r.outputFiles[0].text;
  console.log(`\n== precompile=${precompile}: ${(code.length/1024).toFixed(1)} KiB min, ${(gzipSync(code).length/1024).toFixed(1)} KiB gz`);
  if (precompile) continue;
  const inputs = Object.values(r.metafile.outputs)[0].inputs;
  const groups: Record<string, number> = {};
  for (const [p, v] of Object.entries(inputs)) {
    const m = p.match(/typegpu\/src\/(.*)$/);
    let key = m ? m[1].split('/').slice(0, m[1].startsWith('core/') || m[1].startsWith('tgsl/') ? 2 : 1).join('/') : p.includes('tinyest') ? 'tinyest*' : p.includes('typed-binary') ? 'typed-binary' : p.includes('fixtures') ? 'APP' : 'other:' + p.split('node_modules/').pop();
    groups[key] = (groups[key] ?? 0) + v.bytesInOutput;
  }
  for (const [k, v] of Object.entries(groups).sort((a, b) => b[1] - a[1])) console.log(String((v/1024).toFixed(1)).padStart(6), k);
}
