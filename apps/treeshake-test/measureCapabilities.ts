/**
 * Measures how much of TypeGPU each capability flag lets bundlers prune.
 *
 * Every entry in `capabilities/` is bundled with tsdown once with all capabilities enabled,
 * and then once per capability, with only that capability disabled.
 *
 * Usage: pnpm test:capabilities [entry names...]
 *
 * Keep in mind that the results depend on the bundler. The rolldown version used by this
 * app's tsdown can't prune unreachable functions that reference each other, which newer
 * versions of rolldown (and webpack's terser) can, so real-world savings tend to be higher.
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { gzipSync } from 'node:zlib';
import type { Capabilities } from 'unplugin-typegpu';
import { bundleWithTsdown } from './bundleWith.ts';

const ENTRIES_DIR = new URL('./capabilities/', import.meta.url);
const DIST_DIR = new URL('./dist/capabilities/', import.meta.url);
const TYPEGPU_CAPABILITIES = new URL(
  '../../packages/typegpu/dist/shared/capabilities.js',
  import.meta.url,
);

type Variant = { name: string; capabilities: Capabilities };
type Measurement = { variant: string; size: number; gzip: number };

/**
 * Reading the capabilities straight from the built TypeGPU, so that new
 * capabilities get measured without having to update this script.
 */
async function readCapabilityKeys(): Promise<string[]> {
  const code = await fs.readFile(TYPEGPU_CAPABILITIES, 'utf-8');
  const keys = [...code.matchAll(/const __TYPEGPU_CAPABILITY_(\w+)__\b/g)].map(
    (m) => m[1] as string,
  );
  if (keys.length === 0) {
    throw new Error(`No capabilities found in ${TYPEGPU_CAPABILITIES.pathname}`);
  }
  return keys;
}

async function measure(entry: string, variant: Variant): Promise<Measurement> {
  const entryName = path.basename(entry, path.extname(entry));
  const outUrl = await bundleWithTsdown(new URL(entry, ENTRIES_DIR), DIST_DIR, {
    pluginOptions: { capabilities: variant.capabilities },
    outName: `${entryName}.${variant.name}`,
    silent: true,
  });
  const code = await fs.readFile(outUrl);
  return { variant: variant.name, size: code.byteLength, gzip: gzipSync(code).byteLength };
}

function formatBytes(bytes: number): string {
  return `${(bytes / 1024).toFixed(2)} kB`;
}

function formatDelta(bytes: number, baseline: number): string {
  if (bytes === baseline) {
    return '-';
  }
  const percent = ((bytes - baseline) / baseline) * 100;
  return `${bytes < baseline ? '-' : '+'}${formatBytes(Math.abs(bytes - baseline))} (${percent.toFixed(1)}%)`;
}

function toTable(entry: string, measurements: Measurement[]): string {
  // oxlint-disable-next-line typescript/no-non-null-assertion -- the baseline is always measured first
  const baseline = measurements[0]!;
  const rows = measurements.map(
    (m) =>
      `| ${m.variant} | ${formatBytes(m.size)} | ${formatDelta(m.size, baseline.size)} | ${formatBytes(m.gzip)} | ${formatDelta(m.gzip, baseline.gzip)} |`,
  );
  return [
    `### ${entry}`,
    '',
    '| Variant | Size | Δ Size | Gzip | Δ Gzip |',
    '| --- | ---: | ---: | ---: | ---: |',
    ...rows,
  ].join('\n');
}

async function main() {
  const keys = await readCapabilityKeys();
  const variants: Variant[] = [
    { name: 'all-on', capabilities: {} },
    ...keys.map((key) => ({ name: `no-${key}`, capabilities: { [key]: false } })),
  ];

  const filter = process.argv.slice(2);
  const entries = (await fs.readdir(ENTRIES_DIR))
    .filter((file) => /\.[jt]s$/.test(file))
    .filter(
      (file) => filter.length === 0 || filter.includes(path.basename(file, path.extname(file))),
    );

  console.log(`Capabilities: ${keys.join(', ')}`);
  console.log(`Entries: ${entries.join(', ')}\n`);

  await fs.rm(DIST_DIR, { recursive: true, force: true });
  await fs.mkdir(DIST_DIR, { recursive: true });

  const tables: string[] = [];
  for (const entry of entries) {
    const measurements = await Promise.all(variants.map((variant) => measure(entry, variant)));
    tables.push(toTable(entry, measurements));
  }

  const report = tables.join('\n\n');
  console.log(report);
  await fs.writeFile('results_capabilities.md', `${report}\n`);
  console.log(`\nBundles saved to ${DIST_DIR.pathname}, report saved to results_capabilities.md`);
}

await main();
