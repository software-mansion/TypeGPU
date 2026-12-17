import { describe, expect } from 'vitest';
import { d, std, tgpu } from 'typegpu';
import { it } from 'typegpu-testing-utility';
import { returnedExpression } from '../utils/parseResolved.ts';
import * as ir from '../../src/wgsir/index.ts';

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
    expect(tgpu.resolve([exponent])).toContain('1f / gamma');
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
    expect(tgpu.resolve([radius])).toContain('0.4f + groundRoundness');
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
    expect(shader).toContain('edgeContrib * 0.024f');
    expect(shader).toContain('1f - edgeContrib');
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
    expect(tgpu.resolve([delta])).toContain('1f - startCompression');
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
  expect(shader).toContain('sin(a)');
  expect(shader).toContain('x += a * b');
  expect(shader).toContain('max(max(a, b), ldexp(a, n))');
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
  expect(shader).toContain('~n');
  expect(shader).toContain('n << 2u');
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

it('keeps named sums abstract until a concrete peer selects the outer overload', () => {
  const sum = () => {
    'use gpu';
    const a = 0.2;
    const b = 0.3;
    return a + b;
  };
  expect(returnedExpression(sum)[1]).toBe(ir.abstractFloat);
  const nested = tgpu.fn(
    [d.f32],
    d.f32,
  )((x) => {
    'use gpu';
    const a = 0.2;
    const b = 0.3;
    return (a + b) * x + x / a;
  });
  expect(tgpu.resolve([nested])).toContain('return (a + b) * x + x / a;');
});

it('selects f32 with a literal on either side of a name at a rounding boundary', () => {
  const delta = tgpu.fn(
    [],
    d.f32,
  )(() => {
    'use gpu';
    const n = 16777217;
    return n - 16777216.5 + (16777216.5 - n);
  });
  expect(tgpu.resolve([delta])).toContain('n - 16777216.5f + (16777216.5f - n)');
});

it('keeps the original quotient in a typed literal and rounds it for the next operation', () => {
  const third = tgpu.fn([d.f32], d.f32)((x) => x * (1 / 3) + d.f32(1) / 3);
  expect(tgpu.resolve([third])).toContain('x * 0.3333333333333333f + 0.3333333333333333f');
  const diff = tgpu.fn([], d.f32)(() => d.f32(16777216) + 1 - 16777216);
  expect(tgpu.resolve([diff])).toContain('return 0f;');
});

it('selects floating-point division for two named integers', () => {
  const ratio = tgpu.fn(
    [],
    d.f32,
  )(() => {
    'use gpu';
    const a = 1;
    const b = 3;
    return a / b;
  });
  expect(tgpu.resolve([ratio])).toContain('return f32(a) / b;');
});

it('keeps a runtime shift concrete without suffixing its left operand or its peer', () => {
  const circles = tgpu.fn([d.u32], d.i32)((level) => 3 * (1 << (level - 1)));
  expect(tgpu.resolve([circles])).toContain('return 3 * (1 << (level - 1u));');
});

it('preserves the selected precision when lowering removes the exponent', () => {
  const square = tgpu.fn(
    [],
    d.f32,
  )(() => {
    'use gpu';
    const a = 0.3;
    return a ** 2;
  });
  expect(tgpu.resolve([square])).toContain('return f32(a) * f32(a);');
});

it('keeps the abstract prefix of a variadic builtin until the concrete operand', () => {
  const maximum = () => {
    'use gpu';
    const a = 0.2;
    const b = 0.3;
    return std.max(a, b, 0.4);
  };
  const expr = returnedExpression(maximum);
  expect(expr[1]).toBe(ir.f32);
  expect(expr[0] === ir.builtinCallKind && expr[3][0]?.[1]).toBe(ir.abstractFloat);
});
