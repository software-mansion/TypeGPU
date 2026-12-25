// oxlint-disable-next-line import/no-unassigned-import -- puts WebGPU on `globalThis`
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

  it('static perlin caches', async () => {
    const { samples } = await runBoth('perlinStatic');
    expect(samples?.every((value) => Math.abs(value) <= 1)).toBe(true);
    expect(new Set(samples).size).toBeGreaterThan(1000);
  });

  it('dynamic perlin caches', async () => {
    const contents = await runBoth('perlinDynamic');
    const of = (name: string, dimension: number) =>
      contents[name]?.filter((_, i) => i % 2 === dimension);
    // Resizing the 2d cache changed where it wraps around, and left the 3d one alone
    expect(new Set(of('before', 0)).size).toBeGreaterThan(500);
    expect(of('after', 0)).not.toStrictEqual(of('before', 0));
    expect(of('after', 1)).toStrictEqual(of('before', 1));
    expect(of('small', 0)).toStrictEqual(of('after', 0));
    expect(of('small', 1)).not.toStrictEqual(of('after', 1));
  });

  it('distance fields and radiance cascades, of sizes known at build time and staged', async () => {
    const contents = await runBoth('pixels');
    expect(contents['flood/96x64']).toStrictEqual(contents['flood/constant']);
    expect(contents['cascades/64x64']).toStrictEqual(contents['cascades/constant']);
    expect(contents['cascades/moved']).not.toStrictEqual(contents['cascades/constant']);
    for (const [name, values] of Object.entries(contents)) {
      expect(new Set(values).size, name).toBeGreaterThan(20);
    }
    // Inside of the disc is negative, and outside of it is positive
    const at = (x: number, y: number) => contents['flood/constant']?.[(y * 96 + x) * 4] as number;
    expect(at(48, 32) >> 15).toBe(1);
    expect(at(2, 2) >> 15).toBe(0);
  });

  it('staged functions given buffers', async () => {
    const contents = await runBoth('stagedBuffer');
    for (const length of [3, 100]) {
      expect(contents[`made/${length}`]).toStrictEqual(generate(length, (i) => i * 2));
      expect(contents[`given/${length}`]).toStrictEqual(generate(length, (i) => i * 4));
    }
  });
});
