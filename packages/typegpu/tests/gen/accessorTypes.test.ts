import { expect, it } from 'vitest';
import { d } from 'typegpu';
import { nodeOf, type TypeNode } from '../../src/wgsir/index.ts';
import { matchesAccessor, typesEqual } from '../../src/wgsir/typing.ts';

it('matches accessor struct factories structurally and leaves WGSL equality nominal', () => {
  const Image = (count: number) => d.struct({ size: d.u32, pixels: d.arrayOf(d.vec4f, count) });
  const a = nodeOf(Image(0)) as TypeNode;
  const b = nodeOf(Image(0)) as TypeNode;
  expect(typesEqual(a, b)).toBe(false);
  expect(matchesAccessor(a, b)).toBe(true);
  expect(matchesAccessor(a, nodeOf(Image(3)) as TypeNode)).toBe(false);
});

it('relaxes only the outer array length and checks member attributes', () => {
  const Items = (count: number, size: number) =>
    nodeOf(d.arrayOf(d.struct({ v: d.size(size, d.f32) }), count)) as TypeNode;
  expect(matchesAccessor(Items(0, 8), Items(2, 8))).toBe(true);
  expect(matchesAccessor(Items(2, 8), Items(3, 8))).toBe(false);
  expect(matchesAccessor(Items(0, 8), Items(2, 16))).toBe(false);
});
