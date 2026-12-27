import { precompile } from '@typegpu/prune';
import { tgpu } from 'typegpu';
import { createThing } from './lib.ts';

const first = precompile((root) => [createThing(root), createThing(root)] as const);
const second = precompile((root) => createThing(root));

const root = await tgpu.init();
const [a, b] = first(root);
const c = second(root);

(globalThis as { result?: unknown }).result = {
  ids: [a.id, b.id, c.id],
  hits: [a.hits, b.hits, c.hits],
  calls: [a.call(), b.call(), c.call()],
};
