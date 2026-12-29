import { d } from 'typegpu';
import { it } from 'typegpu-testing-utility';
import { describe, expect, expectTypeOf } from 'vitest';
import * as hrc from '../src/holographic/index.ts';

const medium = (pixel: d.v2u) => {
  'use gpu';
  return { emission: d.vec3f(d.f32(pixel.x % 7) * 0.01), extinction: d.f32(0.1) };
};

const mediumRgb = (pixel: d.v2u) => {
  'use gpu';
  return { emission: d.vec3f(), extinction: d.vec3f(d.f32(pixel.x) * 0.01) };
};

const source = (pixel: d.v2u, incident: d.v3f) => {
  'use gpu';
  return incident * d.f32(pixel.y % 3) * 0.1;
};

describe('holographic runner', () => {
  it.for([
    { rgb: false, output: true, tracedLevels: 1 },
    { rgb: true, source, output: true, tracedLevels: 3 },
    { rgb: false, source, output: false, tracedLevels: 4 },
    { rgb: true, output: false, tracedLevels: 2 },
  ])('resolves every pipeline for %j', ({ rgb, ...options }, { root }) => {
    const common = { root, size: { width: 300, height: 260 }, ...options };
    const runner = rgb
      ? hrc.create({ ...common, transmission: 'rgb', medium: mediumRgb })
      : hrc.create({ ...common, medium });

    runner.initSync();
    runner.run({
      iterations: 2,
      sectors: [2, 0],
      region: { x: 10, y: 20, width: 30, height: 40 },
    });
  });

  it('can skip the combined output', ({ root }) => {
    const size = { width: 64, height: 32 };
    const full = hrc.create({ root, size, medium });
    const sectorsOnly = hrc.create({ root, size, medium, output: false });

    expectTypeOf(sectorsOnly.output).toEqualTypeOf<undefined>();
    expectTypeOf(full.output).not.toEqualTypeOf<undefined>();
    expect(sectorsOnly.output).toBeUndefined();
    expect(full.byteSize - sectorsOnly.byteSize).toBe(64 * 32 * 8);
  });
});
