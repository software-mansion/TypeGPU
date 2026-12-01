/**
 * Bundles every entry in `scenarios/` (realistic, small apps) with tsdown and webpack,
 * and records the minified + gzipped size of each.
 *
 * Usage:
 *   node measureScenarios.ts <label>            # writes results_scenarios.<label>.json
 *   node measureScenarios.ts --compare <a> <b>  # prints a markdown table comparing two runs
 *
 * Assumes `typegpu` and `tinyest` are already built (`pnpm test` builds them).
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { gzipSync } from 'node:zlib';
import { bundleWithTsdown, bundleWithWebpack } from './bundleWith.ts';

const ENTRIES_DIR = new URL('./scenarios/', import.meta.url);
const DIST_DIR = new URL('./dist/scenarios/', import.meta.url);

type Result = Record<string, Record<string, { size: number; gzip: number }>>;

async function measureAll(): Promise<Result> {
  await fs.rm(DIST_DIR, { recursive: true, force: true });
  await fs.mkdir(DIST_DIR, { recursive: true });
  const entries = (await fs.readdir(ENTRIES_DIR)).filter((f) => f.endsWith('.ts')).sort();
  const result: Result = {};
  for (const entry of entries) {
    const name = path.basename(entry, '.ts');
    const url = new URL(entry, ENTRIES_DIR);
    result[name] = {};
    for (const [bundler, bundle] of [
      ['tsdown', bundleWithTsdown],
      ['webpack', bundleWithWebpack],
    ] as const) {
      const out = await bundle(url, DIST_DIR);
      const code = await fs.readFile(out);
      result[name][bundler] = { size: code.byteLength, gzip: gzipSync(code).byteLength };
    }
  }
  return result;
}

const kb = (n: number) => `${(n / 1024).toFixed(1)}`;
const delta = (a: number, b: number) =>
  a === b ? '±0' : `${b < a ? '' : '+'}${kb(b - a)} (${(((b - a) / a) * 100).toFixed(1)}%)`;

async function compare(a: string, b: string) {
  const A: Result = JSON.parse(await fs.readFile(`results_scenarios.${a}.json`, 'utf8'));
  const B: Result = JSON.parse(await fs.readFile(`results_scenarios.${b}.json`, 'utf8'));
  const rows = [
    `| scenario | bundler | ${a} (kB) | ${b} (kB) | Δ min | ${a} gz | ${b} gz | Δ gz |`,
    '| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |',
  ];
  for (const name of Object.keys(B)) {
    for (const bundler of Object.keys(B[name] ?? {})) {
      const x = A[name]?.[bundler];
      const y = B[name]?.[bundler];
      if (!x || !y) continue;
      rows.push(
        `| ${name} | ${bundler} | ${kb(x.size)} | ${kb(y.size)} | ${delta(x.size, y.size)} | ${kb(x.gzip)} | ${kb(y.gzip)} | ${delta(x.gzip, y.gzip)} |`,
      );
    }
  }
  console.log(rows.join('\n'));
}

if (process.argv[2] === '--compare') {
  await compare(process.argv[3] ?? 'baseline', process.argv[4] ?? 'current');
} else {
  const label = process.argv[2] ?? 'current';
  const result = await measureAll();
  await fs.writeFile(`results_scenarios.${label}.json`, JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result, null, 2));
}
