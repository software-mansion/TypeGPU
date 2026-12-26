/**
 * Runs `cases.ts` on full TypeGPU and precompiled, and compares the GPU work of both.
 *
 *   node packages/typegpu-prune/exploration/kit/run.ts [filter] [--shard 1/2] [--full]
 */

import { build, transform } from 'esbuild';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual, inspect } from 'node:util';
import prune from '../../src/plugin/esbuild.ts';
import { describeGpuWork } from '../../test/utils/compare.ts';
import { installMockGpu } from '../../test/utils/mockGpu.ts';
import { type Case, cases, entryOf } from './cases.ts';

const here = dirname(fileURLToPath(import.meta.url));
const filter = process.argv[2]?.startsWith('--') ? undefined : process.argv[2];
const full = process.argv.includes('--full');
const shardAt = process.argv.indexOf('--shard');
const [shard = 1, shards = 1] =
  shardAt > 0 ? (process.argv[shardAt + 1] as string).split('/').map(Number) : [];
const selected = cases.filter(
  ({ name }, idx) => (!filter || name.includes(filter)) && idx % shards === shard - 1,
);

type Built = { path: string; code: string; warnings: string[] } | { error: string };
const short = (error: unknown) =>
  (error instanceof Error ? error.message : String(error))
    .replace(/^Build failed.*\n/, '')
    .replace(/\/\S*\/@typegpu\/kit\/dist\//g, 'kit:')
    .replace(/\/\S*\/packages\//g, '')
    .split('\n')
    .filter(Boolean)
    .slice(0, full ? 40 : 3)
    .join(' | ');

async function buildCase(item: Case, precompile: boolean, dir: string): Promise<Built> {
  const outfile = join(dir, precompile ? 'pruned.mjs' : 'dev.mjs');
  try {
    const result = await build({
      entryPoints: [join(dir, 'index.ts')],
      bundle: true,
      format: 'esm',
      target: 'es2022',
      write: false,
      outfile,
      logLevel: 'silent',
      metafile: true,
      plugins: [prune({ precompile })],
    });
    const code = result.outputFiles[0]?.text ?? '';
    await writeFile(outfile, code);
    return { path: outfile, code, warnings: result.warnings.map(({ text }) => text) };
  } catch (error) {
    return { error: short(error) };
  }
}

type Outcome = { value: unknown; work: string[]; writes: unknown[]; textures: unknown[] };
async function run(built: Built): Promise<Outcome | { error: string }> {
  if ('error' in built) {
    return built;
  }
  const log = installMockGpu();
  try {
    await import(pathToFileURL(built.path).href);
    const value = await (globalThis as { result?: unknown }).result;
    return {
      value,
      // Pruned views leave out the sample type, which says something just to TypeGPU
      work: describeGpuWork(log).map((call) =>
        call.replaceAll(/,?\\+"sampleType\\+":\\+"unfilterable-float\\+"(?=,\\+"texture)/g, ''),
      ),
      writes: log
        .filter(({ kind }) => kind === 'queue.writeBuffer' || kind === 'buffer.initialData')
        .map(({ desc }) => desc),
      textures: log
        .filter(({ kind }) => kind === 'texture' || kind === 'texture.destroy')
        .map(({ kind, desc }) => [kind, desc && { ...desc, label: undefined }]),
    };
  } catch (error) {
    return { error: full ? String((error as Error).stack) : short(error) };
  }
}

// The docs have the kit already, and it isn't a dependency of this package
const link = join(here, '../../node_modules/@typegpu/kit');
if (!existsSync(link)) {
  await symlink('../../../../apps/typegpu-docs/node_modules/@typegpu/kit', link).catch(() => {});
}
const base = await mkdtemp(join(here, '.run-'));
const all: { item: Case; dev: Built; pruned: Built; ms: number }[] = [];
/** Minified and gzipped */
const kb = async (code: string) => {
  const { code: minified } = await transform(code, { minify: true });
  return `${(gzipSync(minified).length / 1000).toFixed(1)} kB`;
};
try {
  const queue = [...selected.entries()];
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        const [idx, item] = next;
        const dir = join(base, String(idx));
        await mkdir(dir);
        const imports = item.kit
          .map((name) => `import * as ${name} from '@typegpu/kit/${entryOf(name)}';`)
          .join('\n');
        const header = `// @ts-nocheck\nimport { d, std, tgpu, runtime } from 'typegpu';\n${imports}\n`;
        // Functions and definitions of the app, in a module of their own as `precompile()` asks for
        await writeFile(
          join(dir, 'lib.ts'),
          `${header}${item.module ?? ''}
export const make = (root: any) => runtime.staged((${item.params ?? ''}) => {
  ${item.make}
});`,
        );
        await writeFile(
          join(dir, 'index.ts'),
          `// @ts-nocheck
import { d } from 'typegpu';
import { init, precompile } from '@typegpu/prune';
import { make } from './lib.ts';
const app = precompile((root) => ({ make: make(root), d: { vec2f: d.vec2f, vec3f: d.vec3f } }));
const root = await init();
const made = app(root);
const surface = { width: 800, height: 600, pixelRatio: 1, format: 'bgra8unorm', view: () => document.querySelector('canvas').getContext('webgpu').getCurrentTexture().createView() };
const record = (fn) => { const encoder = root.createCommandEncoder(); fn(encoder); encoder.submit(); };
globalThis.result = (async () => { const gpu = made.make(${item.args ?? ''}); { const d = made.d; ${item.use} } })();
await globalThis.result;`,
        );
        const dev = await buildCase(item, false, dir);
        const start = performance.now();
        const pruned = await buildCase(item, true, dir);
        all.push({ item, dev, pruned, ms: performance.now() - start });
      }
    }),
  );
  const { warn } = console;
  console.warn = () => {};
  const counts: Record<string, number> = {};
  for (const { item, dev, pruned } of all.toSorted(
    (a, b) => cases.indexOf(a.item) - cases.indexOf(b.item),
  )) {
    const expected = await run(dev);
    const actual = await run(pruned);
    let outcome = 'same';
    let detail = '';
    if ('error' in expected) {
      outcome = 'BROKEN CASE';
      detail = expected.error;
    } else if ('error' in actual) {
      outcome = 'error' in pruned ? 'build error' : 'runtime error';
      detail = actual.error;
    } else {
      const differs = (['value', 'work', 'writes', 'textures'] as const).filter(
        (key) => !isDeepStrictEqual(expected[key], actual[key]),
      );
      if (differs.length > 0) {
        outcome = 'DIFFERS';
        detail = differs
          .map((key) => {
            const [a, b] = [expected[key], actual[key]];
            const at = Array.isArray(a)
              ? a.findIndex((x, i) => !isDeepStrictEqual(x, (b as unknown[])[i]))
              : -1;
            const show = (value: unknown) =>
              inspect(Array.isArray(value) && at >= 0 ? value[at] : value, {
                breakLength: Infinity,
              }).slice(0, full ? 3000 : 150);
            return `${key}[${at}] of ${(a as unknown[])?.length}/${(b as unknown[])?.length}: ${show(a)} became ${show(b)}`;
          })
          .join('; ');
      } else {
        detail = `${expected.work.length} calls`;
      }
    }
    if ('code' in pruned && 'code' in dev) {
      const unpruned = /typegpu\/src\/(?!shared\/|runtimeMarker)/.test(pruned.code);
      detail += ` [${await kb(dev.code)} -> ${await kb(pruned.code)}${unpruned ? ', TypeGPU IN THE BUNDLE' : ''}]`;
      const real = pruned.warnings.filter((text) => !text.includes('root.device.limits'));
      if (real.length > 0) {
        detail += ` warned: ${short(real.join(' / ')).slice(0, full ? 5000 : 200)}`;
      }
    }
    counts[outcome] = (counts[outcome] ?? 0) + 1;
    console.log(`${outcome.padEnd(14)} ${item.name}\n${' '.repeat(15)}${detail}`);
  }
  console.warn = warn;
  console.log(counts);
} finally {
  if (!process.argv.includes('--keep')) {
    await rm(base, { recursive: true, force: true });
  } else {
    console.log(base);
  }
}
process.exit(0);
