/**
 * Runs the cases of `../adversarial` on `host.py`, as far as they can be apps that are all runtime
 * functions, and compares with full TypeGPU in JS. Tells what the host gets right, what it
 * refuses, and what it gets wrong without knowing.
 *
 *   node packages/typegpu-prune/exploration/host/adversarial.ts [filter] [--shard 1/2]
 */

import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, promisify } from 'node:util';
import { buildFixture } from '../../test/utils/build.ts';
import { captureFixture } from '../../test/utils/capture.ts';
import { installMockGpu } from '../../test/utils/mockGpu.ts';
import { type Case, cases } from '../adversarial/cases.ts';
import { asJson, tagged } from './tagged.ts';

const run = promisify(execFile);
const here = dirname(fileURLToPath(import.meta.url));
const fixtures = join(here, '../../test/fixtures');
const filter = process.argv[2]?.startsWith('--') ? undefined : process.argv[2];
const shardAt = process.argv.indexOf('--shard');
const [shard = 1, shards = 1] =
  shardAt > 0 ? (process.argv[shardAt + 1] as string).split('/').map(Number) : [];

/** What uses the app is JS in these cases, which has to fit in a runtime function */
const fits = ({ app, use, files }: Case) => !app && !files && !/\b(lib\.|app\b)/.test(use);
const selected = cases.filter(
  (item, idx) =>
    fits(item) && (!filter || item.name.includes(filter)) && idx % shards === shard - 1,
);

type Outcome = { value: unknown } | { stage: string; error: string };
const message = (error: unknown) => String((error as Error).message ?? error);

async function prepare(item: Case, dir: string) {
  await mkdir(dir, { recursive: true });
  const files = {
    'lib.ts': `// @ts-nocheck
import { d, std, tgpu } from 'typegpu';
import { runtime } from '@typegpu/prune';
${item.lib}`,
    'arrow.ts': `// @ts-nocheck
import { runtime } from '@typegpu/prune';
import { create } from './lib.ts';
export default (root) => {
  const gpu = create(root);
  return { main: runtime(async () => { ${item.use} }) };
};`,
    'index.ts': `// @ts-nocheck
import { init, precompile } from '@typegpu/prune';
import arrow from './arrow.ts';
const app = precompile((root) => arrow(root));
globalThis.result = (async () => (await app(await init())).main())();`,
  };
  for (const [name, code] of Object.entries(files)) {
    await writeFile(join(dir, name), code);
  }
  const entry = `${basename(dirname(dir))}/${basename(dir)}`;
  const dev = await buildFixture(`${entry}/index.ts`, { precompile: false });

  let host: Outcome;
  try {
    const { artifact } = await captureFixture(`${entry}/arrow.ts`);
    const file = join(dir, 'artifact.json');
    await writeFile(file, JSON.stringify(artifact));
    const { stdout } = await run('python3', [join(here, 'host.py'), file], { maxBuffer: 1e8 });
    host = { value: JSON.parse(stdout).result };
  } catch (error) {
    const stderr = (error as { stderr?: string }).stderr;
    host = {
      stage:
        stderr === undefined
          ? 'not captured'
          : stderr.startsWith("This host doesn't support")
            ? 'refused'
            : 'FAILED',
      error: (stderr ?? message(error)).trim().split('\n').slice(-2).join(' '),
    };
  }
  return { item, dev, host };
}

const base = await mkdtemp(join(fixtures, '.host-'));
const built: Awaited<ReturnType<typeof prepare>>[] = [];
try {
  const queue = [...selected.entries()];
  await Promise.all(
    Array.from({ length: 5 }, async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        built[next[0]] = await prepare(next[1], join(base, String(next[0])));
      }
    }),
  );
} finally {
  await rm(base, { recursive: true, force: true });
}

console.warn = () => {};
installMockGpu();
const outcomes: string[] = [];
for (const { item, dev, host } of built) {
  let expected: Outcome;
  try {
    await import(dev.path);
    const value = await (globalThis as { result?: unknown }).result;
    expected = { value: asJson(tagged(value)) };
  } catch (error) {
    expected = { stage: 'JS', error: message(error) };
  }
  let outcome: string;
  let detail = '';
  if ('error' in host) {
    outcome = host.stage;
    detail = host.error;
  } else if ('error' in expected) {
    outcome = 'BROKEN CASE';
    detail = expected.error;
  } else if (isDeepStrictEqual(expected.value, host.value)) {
    outcome = 'same';
  } else {
    outcome = 'DIFFERS';
    detail = `${JSON.stringify(expected.value)} became ${JSON.stringify(host.value)}`;
  }
  outcomes.push(outcome);
  console.log(
    `${outcome.padEnd(13)} ${item.name}${detail ? `\n${' '.repeat(16)}${detail.replace(/\/\S*\/fixtures\//g, '').slice(0, 330)}` : ''}`,
  );
}
console.log(
  Object.entries(Object.groupBy(outcomes, (outcome) => outcome))
    .map(([outcome, found]) => `${outcome}: ${found?.length}`)
    .join(', '),
);
process.exit(0);
