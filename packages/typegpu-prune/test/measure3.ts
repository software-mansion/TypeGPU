import { build } from 'esbuild';
import { gzipSync } from 'node:zlib';
const [entry, top] = [process.argv[2], Number(process.argv[3] ?? 0)];
for (const flag of [undefined, false]) {
  const r = await build({ entryPoints: [entry], bundle: true, format: 'esm', target: 'es2022', minify: true, write: false, outfile: 'out.mjs', metafile: true, logLevel: 'silent', define: flag === undefined ? {} : { __TGPU_CODEGEN__: 'false' } });
  const code = r.outputFiles[0].text;
  console.log(`${entry} codegen=${flag ?? 'default'}: ${(code.length/1024).toFixed(1)} KiB min ${(gzipSync(code).length/1024).toFixed(1)} KiB gz wgslGen=${code.includes('Resolution of the following tree failed')}`);
  if (top && flag === false) for (const [p, v] of Object.entries(Object.values(r.metafile.outputs)[0].inputs).sort((a,b)=>b[1].bytesInOutput-a[1].bytesInOutput).slice(0,top)) console.log('   ', (v.bytesInOutput/1024).toFixed(1).padStart(6), p.replace(/.*typegpu\/src\//,''));
}
