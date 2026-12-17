import { expect } from 'vitest';
import { d, tgpu } from 'typegpu';
import { it } from 'typegpu-testing-utility';

const state = tgpu.privateVar(d.i32);

it('F25 rejects nontrivial fallthrough even when pruning empties the selected case', () => {
  const enabled = tgpu.slot(false);
  const main = () => {
    'use gpu';
    switch (1 as number) {
      case 1:
        if (enabled.$) return 1;
      case 2:
        return 2;
    }
    return 3;
  };
  expect(() => tgpu.resolve([main])).toThrow(/fallthrough/);
});

it('F26 accepts a case with no fallthrough when both arms return', () => {
  const enabled = tgpu.privateVar(d.bool);
  const main = () => {
    'use gpu';
    switch (state.$) {
      case 1:
        if (enabled.$) return 1;
        else return 2;
      default:
        return 3;
    }
  };
  expect(tgpu.resolve([main])).toContain('switch');
});

it('F27 skips unreachable statements in a case after folding a return', () => {
  const enabled = tgpu.slot(true);
  const main = () => {
    'use gpu';
    switch (state.$) {
      case 1:
        if (enabled.$) return 1;
        return d.vec2f();
    }
    return 2;
  };
  expect(tgpu.resolve([main])).toContain('-> i32');
});

it('F28 skips unreachable statements after a pruned switch returns', () => {
  const main = () => {
    'use gpu';
    switch (1 as number) {
      case 1:
        return 1;
    }
    return d.vec2f();
  };
  expect(tgpu.resolve([main])).toContain('-> i32');
});

it('F29 rejects duplicate runtime case selectors after constant folding', () => {
  const main = () => {
    'use gpu';
    switch (state.$) {
      case 1:
        return 1;
      case 2 - 1:
        return 2;
    }
    return 3;
  };
  expect(() => tgpu.resolve([main])).toThrow(/duplicate|more than once/i);
});

it('F30 rejects a value-returning function that falls off the end', () => {
  const main = () => {
    'use gpu';
    if (state.$ > 0) return d.f32(2);
  };
  expect(() => tgpu.resolve([main])).toThrow(/return/i);
});

it('F46 skips later case expressions after a known match', () => {
  const absent = tgpu.slot<number>();
  const main = () => {
    'use gpu';
    switch (1 as number) {
      case 1:
        return 1;
      case absent.$:
        return 2;
    }
    return 0;
  };
  expect(tgpu.resolve([main])).toMatch(/return 1i?;/);
});
