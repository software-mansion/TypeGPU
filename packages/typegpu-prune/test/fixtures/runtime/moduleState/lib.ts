import type { TgpuRoot } from 'typegpu';
import { runtime } from '@typegpu/prune';

let created = 0;
let calls = 0;
const byRoot = new WeakMap<TgpuRoot, { hits: number }>();

export function createThing(root: TgpuRoot) {
  // Used while building only, so it never has to leave the build
  const entry = byRoot.get(root) ?? { hits: 0 };
  byRoot.set(root, entry);
  entry.hits++;

  return { id: ++created, hits: entry.hits, call: runtime(() => ++calls) };
}
