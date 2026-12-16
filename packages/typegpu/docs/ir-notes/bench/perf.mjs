import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  run,
  repeats,
  here,
  bun,
  esbuild,
  esPlugin,
  alias,
  define,
  checkInput,
} from './common.mjs';

// Keep the app's generator and replace just its timing / file-writing driver.
const source = readFileSync('apps/resolution-time/procedural.ts', 'utf8');
const marker = source.indexOf('export interface BenchmarkResult');
if (marker < 0) throw Error('Check procedural.ts for a changed benchmark driver');
const tree = { mainBranching: 2, branching: 2, maxDepth: 7, recurseProb: 1, seed: 7 * 2 ** 24 };
const procedural =
  source.slice(0, marker) +
  `
Object.assign(config, ${JSON.stringify(tree)});
export function resolveShader() {
  rand = splitmix32(config.seed);
  return tgpu.resolve([main], { names:'strict' });
}
`;
const workloads = {
  particles: { warmup: 1000, samples: 3000 },
  procedural: { warmup: 100, samples: 250, tree },
};
function quantile(values, q) {
  const sorted = [...values].sort((a, b) => a - b);
  const x = (sorted.length - 1) * q;
  return sorted[Math.floor(x)] * (1 - (x % 1)) + sorted[Math.ceil(x)] * (x % 1);
}
function summary(ms) {
  return {
    medianMs: quantile(ms, 0.5),
    p10Ms: quantile(ms, 0.1),
    p90Ms: quantile(ms, 0.9),
    opsPerSec: (1000 * ms.length) / ms.reduce((a, b) => a + b, 0),
  };
}
await run('perf', async (dir) => {
  writeFileSync(join(dir, 'procedural.ts'), procedural);
  const results = [];
  for (const [name, { warmup, samples }] of Object.entries(workloads)) {
    const outfile = join(dir, name + '.mjs');
    const entry = name === 'particles' ? join(here, 'shaders.mjs') : join(dir, 'procedural.ts');
    const build = await esbuild.build({
      entryPoints: [entry],
      outfile,
      bundle: true,
      plugins: [esPlugin()],
      define,
      alias,
      platform: 'node',
      format: 'esm',
      metafile: true,
    });
    Object.keys(build.metafile.inputs).forEach(checkInput);
    let hash;
    for (const runtime of ['node', 'bun']) {
      const runs = [];
      for (let i = 0; i < repeats; i++) {
        const [bin, ...args] = runtime === 'node' ? [process.execPath, '--expose-gc'] : [bun];
        const raw = execFileSync(
          bin,
          [...args, join(here, 'worker.mjs'), outfile, name, String(warmup), String(samples)],
          { encoding: 'utf8' },
        );
        const data = JSON.parse(raw);
        hash ??= data.sha256;
        if (hash !== data.sha256) throw Error('WGSL changed across runs or engines');
        const stats = summary(data.ms);
        console.log(name, runtime, i + 1, stats, data.memory ?? '');
        runs.push({ ...data, ...stats });
      }
      const medians = runs.map((r) => r.medianMs);
      const stats = summary(runs.flatMap((r) => r.ms));
      stats.medianSpreadPct =
        (100 * (Math.max(...medians) - Math.min(...medians))) / quantile(medians, 0.5);
      results.push({ name, runtime, ...stats, runs });
    }
  }
  return { workloads, results };
});
