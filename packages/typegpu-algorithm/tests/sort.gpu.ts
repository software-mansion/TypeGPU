import { d, std } from 'typegpu';
import { gpuIt, lcg } from 'typegpu-testing-utility/gpu';
import { describe, expect } from 'vitest';
import { createBitonicSorter, createRadixSorter, prefixScan, reduce } from '../src/index.ts';

// A block of the scan kernel covers 2048 elements, so these sizes straddle one block,
// two blocks and the multi-level (block sums) path.
const SCAN_SIZES = [1, 7, 2047, 2048, 2049, 4097, 100_000];
// The radix tile is 2048 keys, the bitonic sorter pads to a power of two.
const RADIX_SIZES = [1, 2, 3, 255, 256, 257, 2047, 2048, 2049, 5000];
const BITONIC_SIZES = [1, 2, 3, 255, 1000, 1024, 1025];
const SEEDS = [1, 2, 3];

const keyTypes = {
  u32: { schema: d.u32, make: (next: () => number) => next() },
  i32: { schema: d.i32, make: (next: () => number) => next() | 0 },
  // Multiples of 1/64 stay exactly representable in f32, so CPU and GPU agree bit for bit.
  f32: {
    schema: d.f32,
    make: (next: () => number) => ((next() % 200_001) - 100_000) / 64,
  },
} as const;
type KeyName = keyof typeof keyTypes;

const ascending = (a: number, b: number) => a - b;
const descending = (a: number, b: number) => b - a;

function exclusiveScan(values: number[], op: (a: number, b: number) => number, identity: number) {
  const out: number[] = [];
  let acc = identity;
  for (const value of values) {
    out.push(acc);
    acc = op(acc, value);
  }
  return out;
}

describe('prefixScan on a real device', () => {
  for (const size of SCAN_SIZES) {
    gpuIt(`exclusive u32 sum, ${size} elements`, async ({ root }) => {
      const next = lcg(size);
      const input = Array.from({ length: size }, () => next() % 7);
      const buffer = root.createBuffer(d.arrayOf(d.u32, size), input).$usage('storage');

      prefixScan(root, buffer, { operation: std.add, identityElement: 0 });

      expect(await buffer.read()).toStrictEqual(exclusiveScan(input, (a, b) => a + b, 0));
    });
  }

  gpuIt('exclusive i32 max with negative values', async ({ root }) => {
    const size = 5000;
    const next = lcg(42);
    const input = Array.from({ length: size }, () => (next() % 2001) - 1000);
    const buffer = root.createBuffer(d.arrayOf(d.i32, size), input).$usage('storage');

    prefixScan(root, buffer, {
      operation: std.max,
      identityElement: -2147483648,
    });

    expect(await buffer.read()).toStrictEqual(exclusiveScan(input, Math.max, -2147483648));
  });
});

describe('order-sensitive operations on a real device', () => {
  // Associative but not commutative: the last non-zero value wins
  const lastNonZero = (a: number, b: number) => {
    'use gpu';
    return std.select(b, a, b === 0);
  };

  gpuIt('scan and reduce combine elements in order', async ({ root }) => {
    const size = 5000;
    const next = lcg(29);
    const input = Array.from({ length: size }, (_, i) => ((next() >>> 16) % 40 === 0 ? i + 1 : 0));
    const buffer = root.createBuffer(d.arrayOf(d.u32, size), input).$usage('storage');
    const binaryOp = { operation: lastNonZero, identityElement: 0 };

    const result = reduce(root, buffer, binaryOp);
    expect(await result.read()).toStrictEqual([input.findLast((v) => v !== 0)]);

    prefixScan(root, buffer, binaryOp);
    expect(await buffer.read()).toStrictEqual(exclusiveScan(input, (a, b) => b || a, 0));
  });
});

describe('reduce on a real device', () => {
  gpuIt('u32 sum over several blocks', async ({ root }) => {
    const size = 70_000;
    const next = lcg(7);
    const input = Array.from({ length: size }, () => next() % 5);
    const buffer = root.createBuffer(d.arrayOf(d.u32, size), input).$usage('storage');

    const result = reduce(root, buffer, {
      operation: std.add,
      identityElement: 0,
    });

    expect(await result.read()).toStrictEqual([input.reduce((a, b) => a + b, 0)]);
  });
});

describe('subgroup sums on a real device', () => {
  for (const size of SCAN_SIZES) {
    gpuIt(`scan and reduce, ${size} elements`, async ({ subgroupRoot: root }) => {
      const next = lcg(size);
      const input = Array.from({ length: size }, () => (next() % 2001) - 1000);
      const buffer = root.createBuffer(d.arrayOf(d.i32, size), input).$usage('storage');
      const sum = { operation: std.add, identityElement: 0 };

      const total = reduce(root, buffer, sum);
      expect(await total.read()).toStrictEqual([input.reduce((a, b) => a + b, 0)]);

      prefixScan(root, buffer, sum);
      expect(await buffer.read()).toStrictEqual(exclusiveScan(input, (a, b) => a + b, 0));
    });
  }

  gpuIt('f32 sums over three levels', async ({ subgroupRoot: root }) => {
    const size = 2048 * 2048 + 1;
    const next = lcg(23);
    // Small multiples of 1/4 keep every partial sum exact, whatever the summation order
    const input = new Float32Array(size).map(() => ((next() >>> 16) % 3) / 4);
    const buffer = root.createBuffer(d.arrayOf(d.f32, size)).$usage('storage');
    root.device.queue.writeBuffer(root.unwrap(buffer), 0, input);

    prefixScan(root, buffer, { operation: std.add, identityElement: 0 });

    let sum = 0;
    const expected = input.map((v) => (sum += v) - v);
    expect(new Float32Array(await buffer.read())).toStrictEqual(expected);
  });

  gpuIt('radix sort stays stable', async ({ subgroupRoot: root }) => {
    const size = 100_000;
    const next = lcg(17);
    const input = Array.from({ length: size }, () => next() % 5000);
    const keys = root.createBuffer(d.arrayOf(d.u32, size), input).$usage('storage');
    const indices = root
      .createBuffer(
        d.arrayOf(d.u32, size),
        input.map((_, i) => i),
      )
      .$usage('storage');

    createRadixSorter(root, keys, { values: indices }).run();

    const order = input.map((key, index) => ({ key, index })).toSorted((a, b) => a.key - b.key);
    expect(await indices.read()).toStrictEqual(order.map((e) => e.index));
  });
});

describe('radix sorter on a real device', () => {
  for (const [name, { schema, make }] of Object.entries(keyTypes) as [
    KeyName,
    (typeof keyTypes)[KeyName],
  ][]) {
    for (const direction of ['ascending', 'descending'] as const) {
      for (const size of RADIX_SIZES) {
        gpuIt(`${name} keys ${direction}, ${size} elements`, async ({ root }) => {
          for (const seed of SEEDS) {
            const next = lcg(seed * 1000 + size);
            const input = Array.from({ length: size }, () => make(next));
            const keys = root.createBuffer(d.arrayOf(schema, size), input).$usage('storage');

            createRadixSorter(root, keys, { direction }).run();

            const expected = input.toSorted(direction === 'ascending' ? ascending : descending);
            expect(await keys.read(), `seed ${seed}`).toStrictEqual(expected);
          }
        });
      }
    }
  }

  gpuIt('f32 keys keep the input order of -0 and 0 and handle both signs', async ({ root }) => {
    const input = [3, -0, -2.5, 0, 2.5, -0, 0, Math.fround(-1e30), Math.fround(1e30), 0];
    const keys = root.createBuffer(d.arrayOf(d.f32, input.length), input).$usage('storage');

    createRadixSorter(root, keys).run();

    expect(await keys.read()).toStrictEqual(input.toSorted(ascending));
  });

  for (const direction of ['ascending', 'descending'] as const) {
    gpuIt(`is stable with a payload, many duplicate keys, ${direction}`, async ({ root }) => {
      const size = 5000;
      const next = lcg(11);
      const input = Array.from({ length: size }, () => next() % 16);
      const keys = root.createBuffer(d.arrayOf(d.u32, size), input).$usage('storage');
      const indices = root
        .createBuffer(
          d.arrayOf(d.u32, size),
          input.map((_, i) => i),
        )
        .$usage('storage');

      createRadixSorter(root, keys, { direction, values: indices }).run();

      const order = input
        .map((key, index) => ({ key, index }))
        .toSorted((a, b) => (direction === 'ascending' ? a.key - b.key : b.key - a.key));
      expect(await keys.read()).toStrictEqual(order.map((e) => e.key));
      expect(await indices.read()).toStrictEqual(order.map((e) => e.index));
    });
  }

  gpuIt('out buffers receive the result and the inputs stay untouched', async ({ root }) => {
    const size = 3000;
    const next = lcg(5);
    const input = Array.from({ length: size }, () => next() % 1000);
    const keys = root.createBuffer(d.arrayOf(d.u32, size), input).$usage('storage');
    const outKeys = root.createBuffer(d.arrayOf(d.u32, size)).$usage('storage');
    const payload = root
      .createBuffer(
        d.arrayOf(d.u32, size),
        input.map((_, i) => i),
      )
      .$usage('storage');
    const outPayload = root.createBuffer(d.arrayOf(d.u32, size)).$usage('storage');

    createRadixSorter(root, keys, {
      values: payload,
      out: { keys: outKeys, values: outPayload },
    }).run();

    const order = input.map((key, index) => ({ key, index })).toSorted((a, b) => a.key - b.key);
    expect(await outKeys.read()).toStrictEqual(order.map((e) => e.key));
    expect(await outPayload.read()).toStrictEqual(order.map((e) => e.index));
    expect(await keys.read()).toStrictEqual(input);
    expect(await payload.read()).toStrictEqual(input.map((_, i) => i));
  });

  gpuIt('range with keyBits sorts a narrow u32 key', async ({ root }) => {
    const size = 4000;
    const next = lcg(9);
    const input = Array.from({ length: size }, () => 100 + (next() % 200));
    const keys = root.createBuffer(d.arrayOf(d.u32, size), input).$usage('storage');

    createRadixSorter(root, keys, { range: [100, 299] }).run();

    expect(await keys.read()).toStrictEqual(input.toSorted(ascending));
  });

  gpuIt('records into a TypeGPU compute pass, with the copy back', async ({ root }) => {
    const size = 3000;
    const next = lcg(13);
    const input = Array.from({ length: size }, () => next() % (1 << 24));
    const keys = root.createBuffer(d.arrayOf(d.u32, size), input).$usage('storage');
    const indices = root
      .createBuffer(
        d.arrayOf(d.u32, size),
        input.map((_, i) => i),
      )
      .$usage('storage');
    // Three passes over 24 bits leave the result in the scratch buffers, so a copy back follows.
    const sorter = createRadixSorter(root, keys, { values: indices, keyBits: 24 });

    const encoder = root.createCommandEncoder();
    const pass = encoder.beginComputePass();
    sorter.run({ pass });
    pass.end();
    encoder.submit();

    const order = input.map((key, index) => ({ key, index })).toSorted((a, b) => a.key - b.key);
    expect(await keys.read()).toStrictEqual(order.map((e) => e.key));
    expect(await indices.read()).toStrictEqual(order.map((e) => e.index));
  });

  gpuIt('can run repeatedly on refreshed data', async ({ root }) => {
    const size = 2500;
    const keys = root.createBuffer(d.arrayOf(d.u32, size)).$usage('storage');
    const sorter = createRadixSorter(root, keys);

    for (const seed of [21, 22]) {
      const next = lcg(seed);
      const input = Array.from({ length: size }, () => next());
      keys.write(input);
      sorter.run();
      expect(await keys.read()).toStrictEqual(input.toSorted(ascending));
    }
  });
});

describe('bitonic sorter on a real device', () => {
  for (const [name, { schema, make }] of Object.entries(keyTypes) as [
    KeyName,
    (typeof keyTypes)[KeyName],
  ][]) {
    for (const size of BITONIC_SIZES) {
      gpuIt(`${name} keys ascending, ${size} elements`, async ({ root }) => {
        for (const seed of SEEDS) {
          const next = lcg(seed * 1000 + size);
          const input = Array.from({ length: size }, () => make(next));
          const keys = root.createBuffer(d.arrayOf(schema, size), input).$usage('storage');

          createBitonicSorter(root, keys).run();

          expect(await keys.read(), `seed ${seed}`).toStrictEqual(input.toSorted(ascending));
        }
      });
    }
  }

  gpuIt('custom compare sorts descending', async ({ root }) => {
    const size = 1000;
    const next = lcg(3);
    const input = Array.from({ length: size }, () => next());
    const keys = root.createBuffer(d.arrayOf(d.u32, size), input).$usage('storage');

    createBitonicSorter(root, keys, {
      compare: (a, b) => {
        'use gpu';
        return a > b;
      },
    }).run();

    expect(await keys.read()).toStrictEqual(input.toSorted(descending));
  });

  gpuIt('moves the payload with its key (permutation check, ties allowed)', async ({ root }) => {
    const size = 1500;
    const next = lcg(13);
    const input = Array.from({ length: size }, () => next() % 50);
    const keys = root.createBuffer(d.arrayOf(d.u32, size), input).$usage('storage');
    const indices = root
      .createBuffer(
        d.arrayOf(d.u32, size),
        input.map((_, i) => i),
      )
      .$usage('storage');

    createBitonicSorter(root, keys, { values: indices }).run();

    const sortedKeys = await keys.read();
    const sortedIndices = await indices.read();
    expect(sortedKeys).toStrictEqual(input.toSorted(ascending));
    expect(sortedIndices.toSorted(ascending)).toStrictEqual(input.map((_, i) => i));
    expect(sortedIndices.map((i) => input[i])).toStrictEqual(sortedKeys);
  });

  gpuIt('can run repeatedly on refreshed data', async ({ root }) => {
    const size = 777;
    const keys = root.createBuffer(d.arrayOf(d.u32, size)).$usage('storage');
    const sorter = createBitonicSorter(root, keys);

    for (const seed of [31, 32]) {
      const next = lcg(seed);
      const input = Array.from({ length: size }, () => next());
      keys.write(input);
      sorter.run();
      expect(await keys.read()).toStrictEqual(input.toSorted(ascending));
    }
  });
});
