// With a buffer made at build time, the API is what it is without precompiling
import { d, std, tgpu } from 'typegpu';
import { precompile } from '@typegpu/prune';
import { createPrefixScan } from '@typegpu/algorithm';

const app = precompile((root) => {
  const buffer = root.createBuffer(d.arrayOf(d.u32, 5000)).$usage('storage');
  return {
    buffer,
    scan: createPrefixScan(root, buffer, { operation: std.add, identityElement: 0 }),
  };
});

// Pruned shaders are always minified, so full TypeGPU has to do the same to compare them
const root = await tgpu.init({ unstable_minify: true });
const { buffer, scan } = app(root);
buffer.write(Array.from({ length: 5000 }, (_, i) => i % 3));
scan.run();
scan.run();

(globalThis as { result?: unknown }).result = { inPlace: scan.resultBuffer === buffer };
(globalThis as { buffers?: unknown }).buffers = { scanned: buffer };
