import { init, precompile } from '@typegpu/prune';
import arrow from './arrow.ts';

const app = precompile((root) => arrow(root));

(globalThis as { result?: unknown }).result = await app(await init()).main();
