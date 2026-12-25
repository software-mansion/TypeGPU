import { runtime } from '@typegpu/prune';

const seed = Math.random();
const labels = { prefix: 'id' };
const names = new Map<number, string>();
let next = 0;

export function createIds() {
  return runtime(() => {
    names.set(next, `${labels.prefix}${seed}`);
    return next++;
  });
}
