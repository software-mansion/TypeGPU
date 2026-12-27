// With buffers made at build time, the API is what it is without precompiling
import { d, tgpu } from 'typegpu';
import { precompile } from '@typegpu/prune';
import { createBitonicSorter, createRadixSorter } from '@typegpu/algorithm';

const app = precompile((root) => {
  const keys = root.createBuffer(d.arrayOf(d.u32, 3000)).$usage('storage');
  const values = root.createBuffer(d.arrayOf(d.u32, 3000)).$usage('storage');
  const other = root.createBuffer(d.arrayOf(d.f32, 1024)).$usage('storage');
  return {
    keys,
    values,
    other,
    radix: createRadixSorter(root, keys, { values, range: [0, 1000] }),
    bitonic: createBitonicSorter(root, other),
  };
});

// Pruned shaders are always minified, so full TypeGPU has to do the same to compare them
const root = await tgpu.init({ unstable_minify: true });
const { keys, values, other, radix, bitonic } = app(root);

keys.write(Array.from({ length: 3000 }, (_, i) => (i * 7919) % 1001));
values.write(Array.from({ length: 3000 }, (_, i) => i));
other.write(Array.from({ length: 1024 }, (_, i) => ((i * 7919) % 1021) - 500));
for (const sorter of [radix, bitonic]) {
  sorter.initSync();
  sorter.run();
  sorter.run();
}

(globalThis as { result?: unknown }).result = [radix.size, bitonic.size, bitonic.paddedSize];
(globalThis as { buffers?: unknown }).buffers = { keys, values, other };
