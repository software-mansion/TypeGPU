import { precompile } from '@typegpu/prune';
import { tgpu } from 'typegpu';
import arrow from './arrow.ts';

const app = precompile((root) => arrow(root));

(globalThis as { result?: unknown }).result = await app(await tgpu.init()).main();
