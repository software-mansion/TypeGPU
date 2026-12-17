import { expect } from 'vitest';
import { d, std, tgpu } from 'typegpu';
import { glOptions } from '@typegpu/gl';
import { it } from './utils/extendedTest.ts';

it('materializes a named integer in GLSL when a builtin has only abstract operands', () => {
  const maximum = tgpu.fn(
    [],
    d.f32,
  )(() => {
    'use gpu';
    const scalar = 2;
    const limit = 0.5;
    return std.max(scalar, limit);
  });
  expect(tgpu.resolve([maximum])).toContain('return max(scalar, limit);');
  expect(tgpu.resolve([maximum], glOptions())).toContain('return max(float(scalar), limit);');
});
