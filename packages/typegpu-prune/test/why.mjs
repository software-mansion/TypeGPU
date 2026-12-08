import { build } from 'esbuild';
const r = await build({ entryPoints: [process.argv[2]], bundle: true, format: 'esm', minify: true, write: false, outfile: 'o.mjs', metafile: true, logLevel: 'silent', define: { __TGPU_CODEGEN__: 'false' } });
const code = r.outputFiles[0].text;
console.log('flag string present:', code.includes('codegen disabled'));
// import chain to wgslGenerator
const inputs = r.metafile.inputs;
const target = Object.keys(inputs).find(k => k.endsWith(process.argv[3]));
const parent = {}; const q=[process.argv[2].replace(/^\.\//,'')]; parent[q[0]]=null;
const key = Object.keys(inputs).find(k=>k.endsWith(q[0])); q[0]=key; parent[key]=null;
while (q.length) { const c=q.shift(); for (const im of inputs[c]?.imports??[]) { if (im.kind==='import-statement' && !(im.path in parent)) { parent[im.path]=c; q.push(im.path);} } }
let c=target; const chain=[]; while(c){chain.push(c.replace(/.*typegpu\/src\//,''));c=parent[c];} console.log(chain.reverse().join('\n  -> '));
