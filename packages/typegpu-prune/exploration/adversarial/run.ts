/**
 * Runs `cases.ts` on full TypeGPU and precompiled, and tells how the two differ.
 *
 *   node packages/typegpu-prune/exploration/adversarial/run.ts [filter] [--staged] [--shard 1/2] [--json file]
 */

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, inspect } from 'node:util';
import { writeFileSync } from 'node:fs';
import { buildFixture, type BuiltFixture } from '../../test/utils/build.ts';
import { installMockGpu } from '../../test/utils/mockGpu.ts';
import { type Case, cases } from './cases.ts';

const fixtures = join(dirname(fileURLToPath(import.meta.url)), '../../test/fixtures');
const jsonAt = process.argv.indexOf('--json');
const filter = process.argv[2]?.startsWith('--') ? undefined : process.argv[2];
const shardAt = process.argv.indexOf('--shard');
const [shard = 1, shards = 1] =
  shardAt > 0 ? (process.argv[shardAt + 1] as string).split('/').map(Number) : [];
/** Has functions marked with `runtime()` go through the staging of `runtime.staged()` instead */
const staged = process.argv.includes('--staged');
const markedAs = (code: string) =>
  staged ? code.replace(/\bruntime\((?!\s*\w+\))/g, 'runtime.staged(') : code;
const selected = cases.filter(
  ({ name }, idx) => (!filter || name.includes(filter)) && idx % shards === shard - 1,
);

type Built = BuiltFixture | { error: string };
const firstLines = (error: unknown) =>
  (error as Error).message
    .replace(/^Build failed.*\n/, '')
    .split('\n')
    .filter(Boolean)
    .slice(0, 3)
    .join(' ');

async function buildCase(item: Case, precompile: boolean, dir: string): Promise<Built> {
  await mkdir(dir, { recursive: true });
  const header = `// @ts-nocheck\nimport { d, std, tgpu } from 'typegpu';\n`;
  await writeFile(
    join(dir, 'lib.ts'),
    `${header}import { runtime } from '@typegpu/prune';\n${markedAs(item.lib)}`,
  );
  await writeFile(
    join(dir, 'app.ts'),
    `import { precompile } from '@typegpu/prune';\n${
      item.app ??
      `import { create } from './lib.ts';\nexport const app = precompile((root) => create(root));`
    }`,
  );
  const usesLib = /\blib\./.test(item.use);
  await writeFile(
    join(dir, 'index.ts'),
    `import { init } from '@typegpu/prune';
import { app } from './app.ts';
${usesLib ? `import * as lib from './lib.ts';` : ''}
const root = await init();
globalThis.result = (async () => { const gpu = await app(root); ${item.use} })();
await globalThis.result;`,
  );
  for (const [name, code] of Object.entries(item.files ?? {})) {
    await writeFile(join(dir, name), code);
  }
  try {
    return await buildFixture(`${basename(dirname(dir))}/${basename(dir)}/index.ts`, {
      precompile,
    });
  } catch (error) {
    return { error: firstLines(error) };
  }
}

/** What only the browser knows, and Node doesn't have or answers differently */
function installBrowser() {
  installMockGpu();
  const { gpu } = navigator as unknown as { gpu: { requestAdapter(): Promise<GPUAdapter> } };
  const { requestAdapter } = gpu;
  gpu.requestAdapter = async () => {
    const adapter = await requestAdapter();
    const requestDevice = adapter.requestDevice.bind(adapter);
    adapter.requestDevice = async () => {
      const device = await requestDevice();
      Object.assign(device, {
        features: new Set(['shader-f16']),
        limits: { ...device.limits, maxBufferSize: 2 ** 32 },
      });
      return device;
    };
    return adapter;
  };
  Object.assign(navigator, { language: 'xx', maxTouchPoints: 5 });
  Object.assign(globalThis, { devicePixelRatio: 3, window: globalThis });
  Math.random = () => 0.125;
  Date.now = () => 42;
  globalThis.Date = class extends Date {
    constructor(value?: number) {
      super(value ?? 42);
    }
  } as DateConstructor;
  Date.now = () => 42;
  performance.now = () => 42;
  crypto.getRandomValues = ((array: Uint32Array) => array.fill(7)) as typeof crypto.getRandomValues;
}

type Outcome = { value: unknown } | { error: string };
async function runCase(built: Built): Promise<Outcome> {
  if ('error' in built) {
    return built;
  }
  try {
    await import(built.path);
    return { value: await (globalThis as { result?: unknown }).result };
  } catch (error) {
    return { error: firstLines(error) };
  }
}

const base = await mkdtemp(join(fixtures, '.adversarial-'));
const built: { item: Case; dev: Built; pruned: Built }[] = [];
try {
  // Everything is built before the globals of a browser are there for builds to see
  const queue = [...selected.entries()];
  await Promise.all(
    Array.from({ length: 6 }, async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        const [idx, item] = next;
        const dir = join(base, String(idx));
        const dev = await buildCase(item, false, dir);
        built[idx] = { item, dev, pruned: await buildCase(item, true, dir) };
      }
    }),
  );
} finally {
  await rm(base, { recursive: true, force: true });
}
const real = { warn: console.warn };
console.warn = () => {};
installBrowser();
const rows: { name: string; outcome: string; detail: string }[] = [];
for (const { item, dev, pruned } of built) {
  const expected = await runCase(dev);
  const actual = await runCase(pruned);
  const show = (value: unknown) => inspect(value, { breakLength: Infinity, depth: 4 });
  const warning = 'warnings' in pruned ? pruned.warnings.join(' ') : '';
  let outcome: string;
  let detail = '';
  if ('error' in expected) {
    outcome = 'BROKEN CASE';
    detail = expected.error;
  } else if ('error' in actual) {
    outcome = 'error' in pruned ? 'build error' : 'runtime error';
    detail = actual.error;
  } else if (isDeepStrictEqual(expected.value, actual.value)) {
    outcome = 'same';
    detail = warning;
  } else {
    outcome = warning ? 'differs, warned' : 'SILENT';
    detail = `${show(expected.value)} became ${show(actual.value)} ${warning}`;
  }
  if ('code' in pruned && pruned.code.includes('typegpu/src') && !/\blib\./.test(item.use)) {
    outcome += ' (TypeGPU in the bundle)';
  }
  rows.push({ name: item.name, outcome, detail });
}
console.warn = real.warn;
for (const { name, outcome, detail } of rows) {
  console.log(
    `${outcome.padEnd(16)} ${name}${detail ? `\n${' '.repeat(19)}${detail.replace(/\/\S*\/fixtures\//g, '').slice(0, 330)}` : ''}`,
  );
}
console.log(
  Object.entries(Object.groupBy(rows, ({ outcome }) => outcome))
    .map(([k, v]) => `${k}: ${v?.length}`)
    .join(', '),
);
if (jsonAt > 0) {
  writeFileSync(process.argv[jsonAt + 1] as string, JSON.stringify(rows, null, 2));
}
process.exit(0);
