// Prefix scans of buffers whose sizes only the runtime knows, some called directly, some planned
import { d, std, tgpu } from 'typegpu';
import { precompile } from '@typegpu/prune';
import { createPrefixScan, prefixScan, reduce } from '@typegpu/algorithm';

const app = precompile((root) => {
  const add = { operation: std.add, identityElement: 0 };
  return {
    Numbers: d.arrayOf(d.u32),
    plan: createPrefixScan(root, d.u32, add),
    scan: prefixScan(root, d.u32, add),
    max: reduce(root, d.f32, { operation: std.max, identityElement: -1e30 }),
    Floats: d.arrayOf(d.f32),
  };
});

// Pruned shaders are always minified, so full TypeGPU has to do the same to compare them
const root = await tgpu.init({ unstable_minify: true });
const { Numbers, Floats, plan, scan, max } = app(root);

const input = (length: number) => Array.from({ length }, (_, i) => (i * 7) % 5);
// Within a block, over a block, and over two levels of blocks
const numbers = [3, 5000, 2048 * 2048 + 1].map((n) => {
  const buffer = root.createBuffer(Numbers(n)).$usage('storage');
  if (n < 10_000) {
    buffer.write(input(n));
  }
  return buffer;
});

const plans = numbers.map((buffer) => plan(buffer));
await plans[0]?.initAsync();
for (const item of plans) {
  item.run();
  item.run();
}
plans[0]?.destroy();

const returned = scan(numbers[1] as (typeof numbers)[number]);

const encoder = root.createCommandEncoder();
plans[1]?.run({ encoder });
encoder.submit();

const floats = root.createBuffer(Floats(3000), input(3000)).$usage('storage');
const total = max(floats);

let error: unknown;
try {
  plan(root.createBuffer(Numbers(0)).$usage('storage'));
} catch (e) {
  error = (e as Error).message;
}

(globalThis as { result?: unknown }).result = {
  same: returned === numbers[1],
  inPlace: plans[1]?.resultBuffer === numbers[1],
  total: total.dataType.elementCount,
  error,
};
// For running on a real GPU
(globalThis as { buffers?: unknown }).buffers = {
  small: numbers[0],
  scanned: numbers[1],
  total,
};
