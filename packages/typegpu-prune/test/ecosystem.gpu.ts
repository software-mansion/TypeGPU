import 'typegpu-testing-utility/gpu';
import { describe, expect, it } from 'vitest';
import { buildFixture } from './utils/build.ts';

type Contents = Record<string, number[]>;
type Readable = Record<string, { read(): Promise<unknown[]> }>;

Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: { gpu: (globalThis as unknown as { __gpu: GPU }).__gpu },
});

/** Runs an app on a real device, and reads the buffers it leaves in `globalThis.buffers` */
async function run(name: string, precompile: boolean): Promise<Contents> {
  const { path } = await buildFixture(`runtime/${name}/index.ts`, { precompile });
  const globals = globalThis as { buffers?: Readable };
  globals.buffers = {};
  await import(path);
  const contents: Contents = {};
  for (const [key, buffer] of Object.entries(globals.buffers)) {
    contents[key] = (await buffer.read()).flatMap((item) =>
      typeof item === 'number' ? item : Array.from(item as ArrayLike<number>),
    );
  }
  return contents;
}

async function runBoth(name: string): Promise<Contents> {
  const pruned = await run(name, true);
  expect(Object.keys(pruned).length).toBeGreaterThan(0);
  expect(pruned).toStrictEqual(await run(name, false));
  return pruned;
}

const generate = (length: number, item: (i: number) => number) =>
  Array.from({ length }, (_, i) => item(i));

function scan(values: number[], times: number): number[] {
  let result = values;
  for (let i = 0; i < times; i++) {
    let sum = 0;
    result = result.map((value) => {
      const before = sum;
      sum = (sum + value) >>> 0;
      return before;
    });
  }
  return result;
}

const ascending = (a: number, b: number) => a - b;
const descending = (a: number, b: number) => b - a;

describe('precompiled modules on a real device', () => {
  it('scan', async () => {
    const { small, scanned, total } = await runBoth('scan');
    const input = (length: number) => generate(length, (i) => (i * 7) % 5);
    expect(small).toStrictEqual(scan(input(3), 2));
    // Twice by its plan, once directly, and once more on an encoder
    expect(scanned).toStrictEqual(scan(input(5000), 4));
    expect(total).toStrictEqual([4]);
  });

  it('scan of a buffer made at build time', async () => {
    const { scanned } = await runBoth('scanStatic');
    expect(scanned).toStrictEqual(
      scan(
        generate(5000, (i) => i % 3),
        2,
      ),
    );
  });

  it('sort', async () => {
    const contents = await runBoth('sort');
    for (const size of [3, 256, 2048, 5000]) {
      const input = generate(size, (i) => (i * 7919) % 251);
      for (const [name, order] of [
        ['radix', ascending],
        ['radixPairs', descending],
        ['bitonic', ascending],
        ['bitonicPairs', descending],
      ] as const) {
        const keys = contents[`${name}/${size}`] as number[];
        expect(keys, `${name}/${size}`).toStrictEqual(input.toSorted(order));
        // Values are [index, key] pairs, so each still has to be next to its key
        const values = contents[`${name}/${size}/values`];
        if (name.endsWith('Pairs')) {
          expect(keys.map((_, i) => values?.[i * 2 + 1])).toStrictEqual(keys);
          expect(new Set(keys.map((_, i) => values?.[i * 2])).size).toBe(size);
        }
      }
    }
    expect(contents.out).toStrictEqual(generate(3000, (i) => (i * 7919) % 251).toSorted(ascending));
  });

  it('sort of buffers made at build time', async () => {
    const { keys, values, other } = await runBoth('sortStatic');
    const input = generate(3000, (i) => (i * 7919) % 1001);
    expect(keys).toStrictEqual(input.toSorted(ascending));
    expect(values?.map((i) => input[i])).toStrictEqual(keys);
    expect(other).toStrictEqual(
      generate(1024, (i) => ((i * 7919) % 1021) - 500).toSorted(ascending),
    );
  });
});
