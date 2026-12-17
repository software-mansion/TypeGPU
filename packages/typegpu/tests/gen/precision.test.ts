import { describe, expect } from 'vitest';
import { d, std, tgpu } from 'typegpu';
import { it } from 'typegpu-testing-utility';

// Rounding only after these operations gives a different result in each example.
describe('f32 materialization of arithmetic with an abstract const', () => {
  it('box-raytracing', () => {
    const exponent = tgpu.fn(
      [],
      d.f32,
    )(() => {
      'use gpu';
      const gamma = 2.2;
      return 1 / gamma;
    });
    expect(tgpu.resolve([exponent])).toContain('1f / f32(gamma)');
  });
  it('jelly-switch', () => {
    const radius = tgpu.fn(
      [],
      d.f32,
    )(() => {
      'use gpu';
      const groundRoundness = 0.02;
      return 0.4 + groundRoundness;
    });
    expect(tgpu.resolve([radius])).toContain('0.4f + f32(groundRoundness)');
  });
  it('jelly-slider', () => {
    const weight = tgpu.fn(
      [],
      d.f32,
    )(() => {
      'use gpu';
      const edgeContrib = 0.9;
      const zContrib = 1 - edgeContrib;
      return zContrib + edgeContrib * 0.024;
    });
    const shader = tgpu.resolve([weight]);
    expect(shader).toContain('f32(edgeContrib) * 0.024f');
    expect(shader).toContain('1f - f32(edgeContrib)');
  });
  it('tonemapping', () => {
    const delta = tgpu.fn(
      [],
      d.f32,
    )(() => {
      'use gpu';
      const startCompression = 0.8 - 0.04;
      const dd = 1 - startCompression;
      return dd;
    });
    expect(tgpu.resolve([delta])).toContain('1f - f32(startCompression)');
  });
});

it('materializes named operands before lowering builtins and nested operations', () => {
  const scale = tgpu.fn(
    [],
    d.f32,
  )(() => {
    'use gpu';
    const a = 0.9;
    const b = 0.024;
    const n = 2;
    let x = std.sin(a);
    x += a * b;
    return x + std.max(a, b, std.ldexp(a, n));
  });
  const shader = tgpu.resolve([scale]);
  expect(shader).toContain('sin(f32(a))');
  expect(shader).toContain('x += f32(a) * f32(b)');
  expect(shader).toContain('max(max(f32(a), f32(b)), ldexp(f32(a), i32(n)))');
});

it('materializes integer operators without changing the shift count type', () => {
  const mask = tgpu.fn(
    [],
    d.i32,
  )(() => {
    'use gpu';
    const n = 5;
    return ~n & (n << 2);
  });
  const shader = tgpu.resolve([mask]);
  expect(shader).toContain('~i32(n)');
  expect(shader).toContain('i32(n) << 2u');
});

it('rounds concrete inputs and intermediate results before folding the next operation', () => {
  const scale = tgpu.fn(
    [],
    d.f32,
  )(() => {
    'use gpu';
    return d.f32(16777216) + 1 - 16777216 + (16777217 - d.f32(16777216));
  });
  expect(tgpu.resolve([scale])).toContain('return 0f;');
});

it('compares scalar literals in the selected precision', () => {
  const equal = tgpu.fn([], d.bool)(() => d.f32(16777216) === 16777217);
  expect(tgpu.resolve([equal])).toContain('return true;');
});

it('keeps the common numeric type when a known index elides an array', () => {
  const scale = tgpu.fn(
    [],
    d.f32,
  )(() => {
    'use gpu';
    const value = ([d.f32(2), 16777217] as const)[1];
    return value - 16777216;
  });
  expect(tgpu.resolve([scale])).toContain('const value = 16777217f;');
});

it('converts an out-of-range abstract integer before an inferred i32 return or local', () => {
  const large = () => {
    'use gpu';
    return 12e10;
  };
  const local = () => {
    'use gpu';
    const amount = 12e10;
    let x = amount;
    x += 1;
    return x;
  };
  const shader = tgpu.resolve([large, local]);
  const wrapped = d.i32(12e10);
  expect(shader).toContain(`return ${wrapped}i;`);
  expect(shader).toContain(`var x = ${wrapped}i;`);
});

it('rounds each f16 sum before widening it to f32', () => {
  const sum = tgpu.fn([], d.f32)(() => d.f16(1.1) + d.f16(2.2) + d.f16(3.3));
  expect(tgpu.resolve([sum], { enableExtensions: ['f16'] })).toContain('return 6.6015625f;');
});
