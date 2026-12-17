import { expect } from 'vitest';
import { it } from 'typegpu-testing-utility';
import { tgpu, d } from 'typegpu';

it('reads an unroll marker as its iterable outside a for-of loop', () => {
  const read = tgpu.fn(
    [d.i32],
    d.i32,
  )((i) => {
    'use gpu';
    const values = tgpu.unroll([1, 2, 3]);
    return values[i]!;
  });
  const shader = tgpu.resolve([read]);
  expect(shader).toContain('array<i32, 3>');
  expect(shader).toContain('return values[i];');
});

it('diagnoses a missing iterable before trying to read an IR node', () => {
  const invalid = () => {
    'use gpu';
    // @ts-expect-error Missing iterable in JavaScript.
    for (const element of tgpu.unroll()) {
      const value = element;
    }
  };
  expect(() => tgpu.resolve([invalid])).toThrow(
    'tgpu.unroll() expects exactly one argument, got 0',
  );
});
