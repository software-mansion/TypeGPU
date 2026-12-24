import { describe, expect, it } from 'vitest';
import { d } from 'typegpu';
import { hsvToRgb } from '../src/index.ts';

function expectColor(actual: d.v3f, expected: d.v3f) {
  expect(actual.x).toBeCloseTo(expected.x);
  expect(actual.y).toBeCloseTo(expected.y);
  expect(actual.z).toBeCloseTo(expected.z);
}

describe('hsvToRgb', () => {
  it('converts the primary and secondary colors', () => {
    expectColor(hsvToRgb(d.vec3f(0, 1, 1)), d.vec3f(1, 0, 0));
    expectColor(hsvToRgb(d.vec3f(1 / 6, 1, 1)), d.vec3f(1, 1, 0));
    expectColor(hsvToRgb(d.vec3f(2 / 6, 1, 1)), d.vec3f(0, 1, 0));
    expectColor(hsvToRgb(d.vec3f(3 / 6, 1, 1)), d.vec3f(0, 1, 1));
    expectColor(hsvToRgb(d.vec3f(4 / 6, 1, 1)), d.vec3f(0, 0, 1));
    expectColor(hsvToRgb(d.vec3f(5 / 6, 1, 1)), d.vec3f(1, 0, 1));
  });

  it.each([0, 0.05, 0.3, 0.45, 0.6, 0.75, 0.9])('wraps hue %d in both directions', (hue) => {
    const expected = hsvToRgb(d.vec3f(hue, 0.8, 0.9));
    for (const offset of [-2, -1, 1, 2]) {
      expectColor(hsvToRgb(d.vec3f(hue + offset, 0.8, 0.9)), expected);
    }
  });
});
