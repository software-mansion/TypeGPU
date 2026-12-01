// oxlint-disable typescript/no-explicit-any, typescript/no-non-null-assertion -- exploratory measurement script
/**
 * Bundles (rolldown, minified, in memory) one tiny entry per export of tgpu/d/std/common,
 * and prints the size of each. Fast enough to run on every experiment.
 * Usage: node sweepExports.ts [out.json] [typegpuDistDir]
 */
import { rolldown } from '../../node_modules/.pnpm/rolldown@1.2.14/node_modules/rolldown/dist/index.mjs';
import { fileURLToPath } from 'node:url';
import * as fs from 'node:fs';
import * as path from 'node:path';

const out = process.argv[2];
const distDir = path.resolve(
  process.argv[3] ?? fileURLToPath(new URL('../../packages/typegpu/dist/', import.meta.url)),
);
const tinyest = path.resolve(distDir, '../../tinyest/dist/index.js');
const { tgpu, d, std, common } = await import(path.join(distDir, 'index.js'));

const entries: [string, string][] = [];
for (const [ns, obj] of [
  ['tgpu', tgpu],
  ['d', d],
  ['std', std],
  ['common', common],
] as const) {
  for (const key of Object.keys(obj)) {
    if (key === '~unstable') continue;
    entries.push([
      `${ns}.${key}`,
      `import { ${ns} } from 'typegpu'; console.log(${ns}[${JSON.stringify(key)}]);`,
    ]);
  }
}

const results: Record<string, number> = {};
for (const [name, code] of entries) {
  const bundle = await rolldown({
    input: 'entry',
    platform: 'neutral',
    plugins: [
      {
        name: 'virtual',
        resolveId(id: string) {
          if (id === 'entry') return id;
          if (id === 'typegpu') return path.join(distDir, 'index.js');
          if (id === 'tinyest') return tinyest;
        },
        load(id: string) {
          if (id === 'entry') return code;
        },
      },
    ],
    logLevel: 'silent',
  });
  const { output } = await bundle.generate({ minify: true, format: 'esm' });
  results[name] = (output[0] as any).code.length;
}
const sorted = Object.entries(results).sort((a, b) => b[1] - a[1]);
for (const [k, v] of sorted.slice(0, 40)) console.log(String(v).padStart(7), k);
const vals = Object.values(results).sort((a, b) => a - b);
console.log(
  `n=${vals.length} median=${vals[vals.length >> 1]} min=${vals[0]} max=${vals[vals.length - 1]}`,
);
if (out) fs.writeFileSync(out, JSON.stringify(results, null, 1));
