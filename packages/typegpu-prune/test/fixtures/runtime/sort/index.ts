// Sorters of buffers whose sizes only the runtime knows
import { d, tgpu } from 'typegpu';
import { precompile } from '@typegpu/prune';
import { createBitonicSorter, createRadixSorter } from '@typegpu/algorithm';

const app = precompile((root) => ({
  Keys: d.arrayOf(d.u32),
  Values: d.arrayOf(d.vec2f),
  radix: createRadixSorter(root, d.u32, { keyBits: 8 }),
  radixPairs: createRadixSorter(root, d.u32, { values: d.vec2f, direction: 'descending' }),
  bitonic: createBitonicSorter(root, d.u32),
  bitonicPairs: createBitonicSorter(root, d.u32, {
    values: d.vec2f,
    compare: (a, b) => {
      'use gpu';
      return a > b;
    },
  }),
}));

// Pruned shaders are always minified, so full TypeGPU has to do the same to compare them
const root = await tgpu.init({ unstable_minify: true });
const { Keys, Values, ...sorters } = app(root);

const keysOf = (n: number) =>
  root
    .createBuffer(
      Keys(n),
      Array.from({ length: n }, (_, i) => (i * 7919) % 251),
    )
    .$usage('storage');
const valuesOf = (n: number) =>
  root
    .createBuffer(
      Values(n),
      Array.from({ length: n }, (_, i) => d2(i)),
    )
    .$usage('storage');
function d2(i: number): [number, number] {
  return [i, (i * 7919) % 251];
}

const buffers: Record<string, unknown> = {};
const info: unknown[] = [];
// Dense and padded, with and without what runs in workgroup memory
for (const n of [3, 256, 2048, 5000]) {
  const all = {
    radix: { keys: keysOf(n), io: { values: undefined } },
    radixPairs: { keys: keysOf(n), io: { values: valuesOf(n) } },
    bitonic: { keys: keysOf(n), io: { values: undefined } },
    bitonicPairs: { keys: keysOf(n), io: { values: valuesOf(n) } },
  };
  for (const [name, { keys, io }] of Object.entries(all)) {
    const sorter = sorters[name as keyof typeof sorters](keys, io);
    sorter.run();
    info.push([name, sorter.size, 'paddedSize' in sorter ? sorter.paddedSize : undefined]);
    buffers[`${name}/${n}`] = keys;
    if (io.values) {
      buffers[`${name}/${n}/values`] = io.values;
    }
    sorter.destroy();
  }
}

const out = { keys: keysOf(3000) };
sorters.radix(keysOf(3000), { out }).run();
buffers.out = out.keys;

const errors: string[] = [];
for (const attempt of [
  () => sorters.radixPairs(keysOf(4)),
  () => sorters.radix(keysOf(4), { out: { keys: keysOf(5) } }),
  () => sorters.bitonicPairs(keysOf(4), { values: valuesOf(5) }),
]) {
  try {
    attempt();
  } catch (error) {
    errors.push((error as Error).message);
  }
}

(globalThis as { result?: unknown }).result = { info, errors };
(globalThis as { buffers?: unknown }).buffers = buffers;
