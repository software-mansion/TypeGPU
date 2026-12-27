import { precompile } from '@typegpu/prune';
import { tgpu } from 'typegpu';
import { createBlur } from './lib.ts';

const blur = precompile((root) => createBlur({ root, radius: 20 }));

const root = await tgpu.init();
const { stats, radius, setStrength, forSize } = blur(root);
const raw = (size: number) => root.device.createBuffer({ size, usage: 0x80 | 0x8 });

setStrength(0.5);
const small = forSize(100);
const large = forSize(1000);
const results = [
  small.run(raw(400), raw(400)),
  large.run(raw(4000), raw(4000)),
  small.run(raw(400), raw(400)),
];
small.destroy();

(globalThis as { result?: unknown }).result = { stats, radius, results };
