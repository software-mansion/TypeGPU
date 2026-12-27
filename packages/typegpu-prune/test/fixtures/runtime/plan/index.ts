import { d, tgpu } from 'typegpu';
import { precompile } from '@typegpu/prune';
import { planFor } from './lib.ts';

const app = precompile((root) => {
  const makePlan = planFor(root);
  const Floats = d.arrayOf(d.f32);
  const early = makePlan(root.createBuffer(Floats(4), [1, 2, 3, 4]).$usage('storage'));
  return { makePlan, Floats, early };
});

const root = await tgpu.init();
const { makePlan, Floats, early } = app(root);
const late = makePlan(root.createBuffer(Floats(8)).$usage('storage'));

for (const plan of [early, late]) {
  plan.run();
  plan.scale = 3;
  plan.run();
  plan.submitEmpty();
}

(globalThis as { result?: unknown }).result = [early, late].map(({ count, warm, runs, scale }) => ({
  count,
  warm,
  runs,
  scale,
}));
