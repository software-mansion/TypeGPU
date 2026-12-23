import { expect, vi } from 'vitest';
import { it } from 'typegpu-testing-utility';

// Bundlers drop the infix operator setup from apps that never use a vector or matrix schema.
vi.mock('../../src/data/assignInfixOperators.ts', () => ({ assignInfixOperators: () => {} }));

it('dispatches threads when infix operators have been tree-shaken away', ({ root }) => {
  const pipeline = root.createGuardedComputePipeline((_x: number) => {
    'use gpu';
  });
  using dispatch = vi.spyOn(pipeline.pipeline, 'dispatchWorkgroups');

  pipeline.dispatchThreads(512);

  expect(dispatch).toHaveBeenCalledWith(2, 1, 1);
});
