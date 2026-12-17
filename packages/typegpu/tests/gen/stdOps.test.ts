import { expect } from 'vitest';
import { d, std, tgpu } from 'typegpu';
import { it } from 'typegpu-testing-utility';

it('converts the component of a vector before a matrix product', () => {
  const scale = tgpu.fn(
    [d.mat2x2f, d.i32],
    d.vec2f,
  )((m, x) => {
    'use gpu';
    return std.mul(m, d.vec2f(x, d.f32(2)));
  });
  expect(tgpu.resolve([scale])).toContain('return m * vec2f(f32(x), 2f);');
});

it('rejects a matrix product with a mismatched vector width', () => {
  const bad = tgpu.fn(
    [d.mat2x2f, d.vec3f],
    d.vec2f,
  )((m, v) => {
    'use gpu';
    return std.mul(m, v as unknown as d.v2f);
  });
  expect(() => tgpu.resolve([bad])).toThrow(/dimension mismatch/);
});
