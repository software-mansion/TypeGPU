import { build } from 'esbuild';
import { gzipSync } from 'node:zlib';
import prune from '../src/plugin/esbuild.ts';
const verbose = process.env.V;
for (const entry of ['test/fixtures/initOnly.ts','test/fixtures/runtimeOnly.ts','test/fixtures/boids/index.ts']) for (const flag of [undefined, false]) {
  const r = await build({ entryPoints: [entry], bundle: true, format: 'esm', target: 'es2022', minify: true, write: false, outfile: 'out.mjs', metafile: true, logLevel: 'silent', define: flag === undefined ? {} : { __TGPU_CODEGEN__: 'false' }, plugins: [prune({ precompile: false })] });
  const code = r.outputFiles[0].text;
  console.log(`${entry.padEnd(32)} codegen=${String(flag ?? 'default').padEnd(8)} ${(code.length/1024).toFixed(1).padStart(6)} KiB min ${(gzipSync(code).length/1024).toFixed(1).padStart(5)} KiB gz  wgslGen=${code.includes('Resolution of the following tree failed')}`);
  if (verbose && entry.includes(verbose) && flag===false) {
    const inputs = Object.values(r.metafile.outputs)[0].inputs;
    for (const [p, v] of Object.entries(inputs).sort((a,b)=>b[1].bytesInOutput-a[1].bytesInOutput).slice(0,25)) console.log('   ', (v.bytesInOutput/1024).toFixed(1).padStart(6), p.replace(/.*typegpu\/src\//,''));
  }
}
