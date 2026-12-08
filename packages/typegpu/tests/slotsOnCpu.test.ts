import { describe, expect } from 'vitest';
import { tgpu, d, std } from 'typegpu';
import { it } from 'typegpu-testing-utility';

describe('slots on the CPU', () => {
  it('reads the default value of a slot', () => {
    const factorSlot = tgpu.slot(2);

    const scale = tgpu.fn(
      [d.f32],
      d.f32,
    )((v) => {
      'use gpu';
      return v * factorSlot.$;
    });

    expect(scale(3)).toBe(6);
  });

  it('reads the default value of a slot in a shellless function', () => {
    const factorSlot = tgpu.slot(2);

    const scale = (v: number) => {
      'use gpu';
      return v * factorSlot.$;
    };

    expect(scale(3)).toBe(6);
  });

  it('reads a value bound with .with()', () => {
    const factorSlot = tgpu.slot(2);

    const scale = tgpu.fn(
      [d.f32],
      d.f32,
    )((v) => {
      'use gpu';
      return v * factorSlot.$;
    });

    const scaleBy5 = scale.with(factorSlot, 5);

    expect(scaleBy5(3)).toBe(15);
    // The original function is unaffected
    expect(scale(3)).toBe(6);
  });

  it('reads a value bound with .pipe()', () => {
    const factorSlot = tgpu.slot(2);
    const offsetSlot = tgpu.slot(0);

    const transform = tgpu.fn(
      [d.f32],
      d.f32,
    )((v) => {
      'use gpu';
      return v * factorSlot.$ + offsetSlot.$;
    });

    const piped = transform.pipe((cfg) => cfg.with(factorSlot, 3).with(offsetSlot, 1));

    expect(piped(2)).toBe(7);
  });

  it('propagates bound values to nested function calls', () => {
    const factorSlot = tgpu.slot(2);

    const inner = (v: number) => {
      'use gpu';
      return v * factorSlot.$;
    };

    const innerFn = tgpu.fn([d.f32], d.f32)((v) => inner(v) + 1);

    const outer = tgpu.fn([d.f32], d.f32)((v) => innerFn(v) + inner(v));

    expect(outer(2)).toBe(9);
    expect(outer.with(factorSlot, 10)(2)).toBe(41);
  });

  it('uses the innermost binding', () => {
    const factorSlot = tgpu.slot(2);

    const inner = tgpu.fn([], d.f32)(() => factorSlot.$);
    const innerBound = inner.with(factorSlot, 7);

    const outer = tgpu.fn([], d.f32)(() => inner() + innerBound());

    expect(outer.with(factorSlot, 3)()).toBe(10);
    // Same as on the GPU, re-binding an already bound slot overrides the previous value
    expect(innerBound.with(factorSlot, 100)()).toBe(100);
  });

  it('reads a value bound to a generic function', () => {
    const factorSlot = tgpu.slot(2);

    const scale = tgpu.fn((v: number) => {
      'use gpu';
      return v * factorSlot.$;
    });

    expect(scale(3)).toBe(6);
    expect(scale.with(factorSlot, 4)(3)).toBe(12);

    const scaleFn = tgpu.fn([d.f32], d.f32)(scale.with(factorSlot, 5));
    expect(scaleFn(3)).toBe(15);
  });

  it('unwraps a slot bound to another slot', () => {
    const aSlot = tgpu.slot(1);
    const bSlot = tgpu.slot<number>();

    const getB = tgpu.fn([], d.f32)(() => bSlot.$);

    expect(getB.with(bSlot, aSlot)()).toBe(1);
    expect(getB.with(bSlot, aSlot).with(aSlot, 5)()).toBe(5);
  });

  it('dereferences constants provided to slots', () => {
    const constant = tgpu.const(d.vec3f, d.vec3f(1, 2, 3));
    const vecSlot = tgpu.slot(constant);

    const getVec = tgpu.fn([], d.vec3f)(() => vecSlot.$);

    expect(getVec()).toStrictEqual(d.vec3f(1, 2, 3));
  });

  it('calls functions provided to slots', () => {
    const opSlot = tgpu.slot((a: number, b: number) => {
      'use gpu';
      return a + b;
    });

    const mul = tgpu.fn([d.f32, d.f32], d.f32)((a, b) => a * b);

    const apply = tgpu.fn([d.f32, d.f32], d.f32)((a, b) => opSlot.$(a, b));

    expect(apply(2, 3)).toBe(5);
    expect(apply.with(opSlot, mul)(2, 3)).toBe(6);
    expect(apply.with(opSlot, std.max)(2, 3)).toBe(3);
  });

  it('calls bound functions provided to slots, keeping their bindings', () => {
    const factorSlot = tgpu.slot(2);
    const opSlot = tgpu.slot<(v: number) => number>();

    const scale = tgpu.fn([d.f32], d.f32)((v) => v * factorSlot.$);
    const apply = tgpu.fn([d.f32], d.f32)((v) => opSlot.$(v) + factorSlot.$);

    expect(apply.with(opSlot, scale.with(factorSlot, 10)).with(factorSlot, 1)(3)).toBe(31);
  });

  it('throws when a slot has no value', () => {
    const factorSlot = tgpu.slot<number>().$name('factor');

    const getFactor = tgpu.fn([], d.f32)(() => factorSlot.$);

    expect(() => getFactor()).toThrowErrorMatchingInlineSnapshot(`
      [Error: Execution of the following tree failed:
      - fn:getFactor: Missing value for 'slot:factor']
    `);
  });

  it('ignores bindings to undefined, like on the GPU', () => {
    const maybeSlot = tgpu.slot<number | undefined>(7);

    const read = tgpu.fn([], d.f32)(() => (maybeSlot.$ === undefined ? -1 : maybeSlot.$));
    const readUnbound = read.with(maybeSlot, undefined);
    const outer = tgpu.fn([], d.f32)(() => readUnbound());

    expect(readUnbound()).toBe(7);
    expect(tgpu.resolve([readUnbound])).toContain('return 7f;');
    // Within a single chain of .with() calls, the latest binding replaces earlier ones
    expect(read.with(maybeSlot, 3).with(maybeSlot, undefined)()).toBe(7);
    expect(tgpu.resolve([read.with(maybeSlot, 3).with(maybeSlot, undefined)])).toContain(
      'return 7f;',
    );
    // Bindings made by outer calls are still visible
    expect(outer.with(maybeSlot, 3)()).toBe(3);
    expect(tgpu.resolve([outer.with(maybeSlot, 3)])).toContain('return 3f;');
  });

  it('cleans up slot bindings after a CPU call throws', () => {
    const factorSlot = tgpu.slot<number>().$name('factor');

    const getFactor = tgpu.fn([], d.f32)(() => factorSlot.$);
    const explode = (value: number): number => {
      throw new Error(`Oops (${value})`);
    };
    const failing = tgpu.fn([], d.f32)(() => explode(getFactor()));

    expect(() => failing.with(factorSlot, 5)()).toThrow('Oops');
    expect(() => getFactor()).toThrow("Missing value for 'slot:factor'");
    expect(getFactor.with(factorSlot, 3)()).toBe(3);
  });

  it('allows reading slots outside of functions, within a bound scope', () => {
    const factorSlot = tgpu.slot(2);
    expect(factorSlot.$).toBe(2);
  });
});

describe('accessors on the CPU', () => {
  it('reads the default JS value of an accessor', () => {
    const colorAccess = tgpu.accessor(d.vec3f, d.vec3f(1, 0, 0));

    const getColor = tgpu.fn([], d.vec3f)(() => colorAccess.$);

    expect(getColor()).toStrictEqual(d.vec3f(1, 0, 0));
  });

  it('casts the provided JS value to the accessor schema', () => {
    const countAccess = tgpu.accessor(d.u32, 2.5);

    const getCount = () => {
      'use gpu';
      return countAccess.$;
    };

    expect(getCount()).toBe(2);
  });

  it('copies the provided JS value', () => {
    const value = d.vec3f(1, 2, 3);
    const colorAccess = tgpu.accessor(d.vec3f, value);

    const getColor = tgpu.fn(
      [],
      d.vec3f,
    )(() => {
      const color = colorAccess.$;
      return color;
    });

    const result = getColor();
    expect(result).toStrictEqual(value);
    expect(result).not.toBe(value);
  });

  it('reads a value bound with .with()', () => {
    const colorAccess = tgpu.accessor(d.vec3f, d.vec3f(1, 0, 0));

    const getColor = tgpu.fn([], d.vec3f)(() => colorAccess.$);

    expect(getColor.with(colorAccess, d.vec3f(0, 1, 0))()).toStrictEqual(d.vec3f(0, 1, 0));
  });

  it('reads a value from a constant', () => {
    const colorAccess = tgpu.accessor(d.vec3f);
    const constant = tgpu.const(d.vec3f, d.vec3f(0, 0, 1));

    const getColor = tgpu.fn([], d.vec3f)(() => colorAccess.$);

    expect(getColor.with(colorAccess, constant)()).toStrictEqual(d.vec3f(0, 0, 1));
  });

  it('reads a value returned from a function', () => {
    const colorAccess = tgpu.accessor(d.vec3f);
    const factorSlot = tgpu.slot(1);

    const getColor = tgpu.fn([], d.vec3f)(() => colorAccess.$);

    const computeColor = tgpu.fn([], d.vec3f)(() => d.vec3f(1, 2, 3).mul(factorSlot.$));
    const shellless = () => {
      'use gpu';
      return d.vec3f(4, 5, 6);
    };

    expect(getColor.with(colorAccess, computeColor)()).toStrictEqual(d.vec3f(1, 2, 3));
    expect(getColor.with(colorAccess, computeColor).with(factorSlot, 2)()).toStrictEqual(
      d.vec3f(2, 4, 6),
    );
    expect(getColor.with(colorAccess, shellless)()).toStrictEqual(d.vec3f(4, 5, 6));
    expect(getColor.with(colorAccess, () => d.vec3f(7, 8, 9))()).toStrictEqual(d.vec3f(7, 8, 9));
    expect(
      getColor.with(
        colorAccess,
        tgpu.comptime(() => d.vec3f(1, 1, 1)),
      )(),
    ).toStrictEqual(d.vec3f(1, 1, 1));
  });

  it('reads a runtime-sized array from an accessor', () => {
    const dataAccess = tgpu.accessor(d.arrayOf(d.f32), [1, 2, 3]);

    const sum = tgpu.fn(
      [],
      d.f32,
    )(() => {
      let result = d.f32(0);
      for (const v of tgpu.unroll(dataAccess.$)) {
        result += v;
      }
      return result;
    });

    expect(sum()).toBe(6);
  });

  it('throws when an accessor has no value', () => {
    const colorAccess = tgpu.accessor(d.vec3f).$name('color');

    const getColor = tgpu.fn([], d.vec3f)(() => colorAccess.$);

    expect(() => getColor()).toThrowErrorMatchingInlineSnapshot(`
      [Error: Execution of the following tree failed:
      - fn:getColor: Missing value for 'slot:color']
    `);
  });

  it('throws when reading a mutable accessor', () => {
    const counterAccess = tgpu.mutableAccessor(d.u32).$name('counter');

    const getCounter = tgpu.fn([], d.u32)(() => counterAccess.$);

    expect(() => getCounter.with(counterAccess, () => 5)()).toThrowErrorMatchingInlineSnapshot(`
      [Error: Execution of the following tree failed:
      - fn:getCounter: Cannot use 'mutable-accessor:counter' when executing on the CPU. Mutable accessors can only be used in shader code. Use tgpu.accessor for read-only access, or pass the value as an argument instead.]
    `);
  });

  it('throws when writing to a mutable accessor', () => {
    const counter = tgpu.privateVar(d.u32, 10);
    const counterAccess = tgpu.mutableAccessor(d.u32).$name('counter');

    const resetCounter = tgpu.fn([])(() => {
      counterAccess.$ = 0;
    });

    expect(() => resetCounter.with(counterAccess, counter)()).toThrowErrorMatchingInlineSnapshot(`
      [Error: Execution of the following tree failed:
      - fn:resetCounter: Cannot use 'mutable-accessor:counter' when executing on the CPU. Mutable accessors can only be used in shader code. Use tgpu.accessor for read-only access, or pass the value as an argument instead.]
    `);
  });
});

describe('lazy values on the CPU', () => {
  it('throws when accessing a lazy outside of a function', () => {
    const doubled = tgpu.lazy(() => 2 * 3);

    expect(() => doubled.$).toThrowErrorMatchingInlineSnapshot(
      `[Error: Cannot access tgpu.lazy's value outside of resolution.]`,
    );
  });

  it('throws when accessing a lazy in a function executed outside of resolution', () => {
    let computeCount = 0;
    const doubled = tgpu.lazy(() => {
      computeCount++;
      return 2 * 3;
    });

    const getDoubled = tgpu.fn([], d.f32)(() => doubled.$);

    expect(() => getDoubled()).toThrowErrorMatchingInlineSnapshot(`
      [Error: Execution of the following tree failed:
      - fn:getDoubled: Cannot access tgpu.lazy's value outside of resolution.]
    `);
    expect(computeCount).toBe(0);
  });

  it('throws when accessing a lazy with bound values outside of resolution', () => {
    const factorSlot = tgpu.slot(2);
    const scaled = tgpu.lazy(() => factorSlot.$ * 10).with(factorSlot, 4);

    const getScaled = tgpu.fn([], d.f32)(() => scaled.$);

    expect(() => getScaled()).toThrowErrorMatchingInlineSnapshot(`
      [Error: Execution of the following tree failed:
      - fn:getScaled: Cannot access tgpu.lazy's value outside of resolution.]
    `);
  });

  it('throws when a lazy provided to a slot is read outside of resolution', () => {
    const valueSlot = tgpu.slot<number>();
    const scaled = tgpu.lazy(() => 20);

    const getValue = tgpu.fn([], d.f32)(() => valueSlot.$);

    expect(() => getValue.with(valueSlot, scaled)()).toThrowErrorMatchingInlineSnapshot(`
      [Error: Execution of the following tree failed:
      - fn:getValue: Cannot access tgpu.lazy's value outside of resolution.]
    `);
  });

  it('throws when a lazy provided to an accessor through a function is read outside of resolution', () => {
    const colorAccess = tgpu.accessor(d.vec3f);
    const color = tgpu.lazy(() => d.vec3f(1, 2, 3));

    const getColor = tgpu.fn([], d.vec3f)(() => colorAccess.$);

    expect(() => getColor.with(colorAccess, () => color.$)()).toThrowErrorMatchingInlineSnapshot(`
      [Error: Execution of the following tree failed:
      - fn:getColor: Cannot access tgpu.lazy's value outside of resolution.]
    `);
  });
});

describe('slots, accessors and lazy values on the CPU within a resolution', () => {
  it('reads slot values bound to a function called during lazy computation', () => {
    const sizeSlot = tgpu.slot(2);

    const computeElement = tgpu.fn([d.u32], d.f32)((i) => d.f32(i * sizeSlot.$));
    const table = tgpu.lazy(() =>
      tgpu.const(
        d.arrayOf(d.f32, 3),
        Array.from({ length: 3 }, (_, i) => computeElement.with(sizeSlot, 10)(i)),
      ),
    );

    const main = tgpu.fn([], d.f32)(() => table.$[1] as number);

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "const item: array<f32, 3> = array<f32, 3>(0f, 10f, 20f);

      fn main() -> f32 {
        return item[1i];
      }"
    `);
  });

  it('reads slot values bound by the resolution in a function called during lazy computation', () => {
    const sizeSlot = tgpu.slot(2);

    const computeElement = tgpu.fn([d.u32], d.f32)((i) => d.f32(i * sizeSlot.$));
    const table = tgpu.lazy(() =>
      tgpu.const(
        d.arrayOf(d.f32, 3),
        Array.from({ length: 3 }, (_, i) => computeElement(i)),
      ),
    );

    const main = tgpu.fn([], d.f32)(() => table.$[1] as number);

    expect(tgpu.resolve([main.with(sizeSlot, 5)])).toMatchInlineSnapshot(`
      "const item: array<f32, 3> = array<f32, 3>(0f, 5f, 10f);

      fn main() -> f32 {
        return item[1i];
      }"
    `);
  });

  it('computes lazy values in comptime during resolution', () => {
    const factorSlot = tgpu.slot(2);
    let computeCount = 0;
    const scaled = tgpu.lazy(() => {
      computeCount++;
      return factorSlot.$ * 10;
    });
    const getScaledAtComptime = tgpu.comptime(() => scaled.$ + 1);

    const main = tgpu.fn([], d.f32)(() => getScaledAtComptime());

    expect(tgpu.resolve([main.with(factorSlot, 5)])).toContain('return 51f;');
    expect(computeCount).toBe(1);
  });

  it('computes a lazy at most once per resolution and slot-value combination', () => {
    const factorSlot = tgpu.slot(2);
    let computeCount = 0;
    const scaled = tgpu.lazy(() => {
      computeCount++;
      return factorSlot.$ * 10;
    });

    const getScaled = tgpu.fn([], d.f32)(() => scaled.$);
    const getScaled3 = getScaled.with(factorSlot, 3);

    const main = tgpu.fn([], d.f32)(() => getScaled() + scaled.$ + getScaled3() + getScaled3());

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "fn getScaled() -> f32 {
        return 20f;
      }

      fn getScaled_1() -> f32 {
        return 30f;
      }

      fn main() -> f32 {
        return (((getScaled() + 20f) + getScaled_1()) + getScaled_1());
      }"
    `);
    // Once for the default value, once for the bound value
    expect(computeCount).toBe(2);
  });

  it('does not inherit slot bindings when tgpu.resolve is called from a bound function', () => {
    const factorSlot = tgpu.slot(2);

    const getFactor = tgpu.fn([], d.f32)(() => factorSlot.$);
    let wgsl = '';
    const outer = tgpu.fn(
      [],
      d.f32,
    )(() => {
      wgsl = tgpu.resolve([getFactor]);
      return getFactor();
    });

    expect(outer.with(factorSlot, 5)()).toBe(5);
    // tgpu.resolve is a separate top-level resolution
    expect(wgsl).toContain('return 2f;');
  });

  it('matches the GPU when re-binding an already bound slot', () => {
    const factorSlot = tgpu.slot(2);

    const getFactor = tgpu.fn([], d.f32)(() => factorSlot.$);
    const rebound = getFactor.with(factorSlot, 7).with(factorSlot, 100);

    expect(rebound()).toBe(100);
    expect(tgpu.resolve([rebound])).toContain('return 100f;');
  });

  it('resolves a lazy with bound values provided to a slot (GPU)', () => {
    const factorSlot = tgpu.slot(2);
    const valueSlot = tgpu.slot<number>();
    const scaled = tgpu.lazy(() => factorSlot.$ * 10);

    const getValue = tgpu.fn([], d.f32)(() => valueSlot.$);

    expect(tgpu.resolve([getValue.with(valueSlot, scaled.with(factorSlot, 5))])).toContain(
      'return 50f;',
    );
  });

  it('reads an accessor returned from a lazy with the values bound to the lazy', () => {
    const factorAccess = tgpu.accessor(d.f32, 1);
    const factor = tgpu.lazy(() => factorAccess).with(factorAccess, 2);
    const doubled = tgpu.lazy(() => factor.$ * 2);

    const main = tgpu.fn([], d.f32)(() => doubled.$);

    expect(tgpu.resolve([main])).toContain('return 4f;');
  });

  it('reads an accessor with no default value returned from a lazy with the values bound to the lazy', () => {
    const factorAccess = tgpu.accessor(d.f32);
    const factor = tgpu.lazy(() => factorAccess).with(factorAccess, 2);
    const doubled = tgpu.lazy(() => factor.$ * 2);

    const main = tgpu.fn([], d.f32)(() => doubled.$);

    expect(tgpu.resolve([main])).toContain('return 4f;');
  });

  it('resolves an accessor returned from a lazy with the values bound to the lazy (GPU)', () => {
    const factorAccess = tgpu.accessor(d.f32, 1);
    const factor = tgpu.lazy(() => factorAccess).with(factorAccess, 2);

    const main = tgpu.fn([], d.f32)(() => factor.$);

    expect(tgpu.resolve([main])).toContain('return 2f;');
  });
});

describe('slots, accessors and lazy values holding GPU resources, referenced during resolution', () => {
  it('references a uniform held by a slot returned from a lazy', ({ root }) => {
    const uniform = root.createUniform(d.f32).$name('scale');
    const uniformSlot = tgpu.slot(uniform);
    const value = tgpu.lazy(() => uniformSlot);

    const main = tgpu.fn([], d.f32)(() => value.$ * 2);

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "@group(0) @binding(0) var<uniform> scale: f32;

      fn main() -> f32 {
        return (scale * 2f);
      }"
    `);
  });

  it('references a uniform held by a slot returned from a comptime function', ({ root }) => {
    const uniform = root.createUniform(d.f32).$name('scale');
    const uniformSlot = tgpu.slot(uniform);
    const getValue = tgpu.comptime(() => uniformSlot);

    const main = tgpu.fn([], d.f32)(() => getValue().$);

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "@group(0) @binding(0) var<uniform> scale: f32;

      fn main() -> f32 {
        return scale;
      }"
    `);
  });

  it('references a uniform held by a lazy returned from another lazy', ({ root }) => {
    const uniform = root.createUniform(d.f32).$name('scale');
    const inner = tgpu.lazy(() => uniform);
    const outer = tgpu.lazy(() => inner);

    const main = tgpu.fn([], d.f32)(() => outer.$);

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "@group(0) @binding(0) var<uniform> scale: f32;

      fn main() -> f32 {
        return scale;
      }"
    `);
  });

  it('references a private variable held by a slot returned from a lazy', () => {
    const counter = tgpu.privateVar(d.f32, 1).$name('counter');
    const counterSlot = tgpu.slot(counter);
    const value = tgpu.lazy(() => counterSlot);

    const main = tgpu.fn([], d.f32)(() => value.$);

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "var<private> counter: f32 = 1f;

      fn main() -> f32 {
        return counter;
      }"
    `);
  });

  it('references a constant held by a slot returned from a lazy', () => {
    const color = tgpu.const(d.vec3f, d.vec3f(1, 2, 3)).$name('color');
    const colorSlot = tgpu.slot(color);
    const value = tgpu.lazy(() => colorSlot);

    const main = tgpu.fn([], d.vec3f)(() => value.$);

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "const color: vec3f = vec3f(1, 2, 3);

      fn main() -> vec3f {
        return color;
      }"
    `);
  });

  it('inlines a constant read from a slot in a lazy', () => {
    const color = tgpu.const(d.vec3f, d.vec3f(1, 2, 3)).$name('color');
    const colorSlot = tgpu.slot(color);
    const value = tgpu.lazy(() => colorSlot.$);

    const main = tgpu.fn([], d.vec3f)(() => value.$);

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "fn main() -> vec3f {
        return vec3f(1, 2, 3);
      }"
    `);
  });

  it('references a uniform held by a slot returned from a lazy, when resolving from a function called on the CPU', ({
    root,
  }) => {
    const uniform = root.createUniform(d.f32).$name('scale');
    const uniformSlot = tgpu.slot(uniform);
    const value = tgpu.lazy(() => uniformSlot);

    const main = tgpu.fn([], d.f32)(() => value.$);
    let wgsl = '';
    const resolveOnCpu = tgpu.fn(
      [],
      d.f32,
    )(() => {
      wgsl = tgpu.resolve([main]);
      return 0;
    });

    resolveOnCpu();
    expect(wgsl).toContain('return scale;');
  });

  it('references a uniform held by an accessor returned from a lazy', ({ root }) => {
    const uniform = root.createUniform(d.f32).$name('scale');
    const valueAccess = tgpu.accessor(d.f32);
    const value = tgpu.lazy(() => valueAccess);

    const main = tgpu.fn([], d.f32)(() => value.$);

    expect(tgpu.resolve([main.with(valueAccess, uniform)])).toContain('return scale;');
  });

  it('references a uniform held by a mutable accessor returned from a comptime function', ({
    root,
  }) => {
    const buffer = root.createMutable(d.f32).$name('counter');
    const counterAccess = tgpu.mutableAccessor(d.f32);
    const getCounter = tgpu.comptime(() => counterAccess);

    const main = tgpu.fn([])(() => {
      getCounter().$ += 1;
    });

    expect(tgpu.resolve([main.with(counterAccess, buffer)])).toContain('counter += 1f;');
  });

  it('reads a plain JS value from an accessor in a comptime function', () => {
    const factorAccess = tgpu.accessor(d.f32, 3);
    const getDoubled = tgpu.comptime(() => factorAccess.$ * 2);

    const main = tgpu.fn([], d.f32)(() => getDoubled());

    expect(tgpu.resolve([main])).toContain('return 6f;');
  });

  it('reads a plain JS value from an accessor in a lazy', () => {
    const factorAccess = tgpu.accessor(d.f32, 3);
    const doubled = tgpu.lazy(() => factorAccess.$ * 2);

    const main = tgpu.fn([], d.f32)(() => doubled.$);

    expect(tgpu.resolve([main])).toContain('return 6f;');
    expect(tgpu.resolve([main.with(factorAccess, 5)])).toContain('return 10f;');
  });

  it('throws when reading a uniform from an accessor in a lazy', ({ root }) => {
    const uniform = root.createUniform(d.f32).$name('scale');
    const valueAccess = tgpu.accessor(d.f32);
    const value = tgpu.lazy(() => valueAccess.$);

    const main = tgpu.fn([], d.f32)(() => value.$);

    expect(() => tgpu.resolve([main.with(valueAccess, uniform)]))
      .toThrowErrorMatchingInlineSnapshot(`
        [Error: Resolution of the following tree failed:
        - <root>
        - fn:main
        - lazy: Cannot read the value of 'accessor:valueAccess' at comptime (e.g. in tgpu.lazy or tgpu.comptime), as it comes from 'uniformBufferBinding:scale', which is only accessible on the GPU. To reference it in shader code, return 'accessor:valueAccess' itself instead of accessing '.$'.]
      `);
  });
});

describe('GPU resources read during resolution', () => {
  it('throws when reading a uniform from a slot in a lazy', ({ root }) => {
    const uniform = root.createUniform(d.f32).$name('scale');
    const uniformSlot = tgpu.slot(uniform);
    const value = tgpu.lazy(() => uniformSlot.$);

    const main = tgpu.fn([], d.f32)(() => value.$ * 2);

    expect(() => tgpu.resolve([main])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn:main
      - lazy: Cannot read the value of 'slot:uniformSlot' at comptime (e.g. in tgpu.lazy or tgpu.comptime), as it comes from 'uniformBufferBinding:scale', which is only accessible on the GPU. To reference it in shader code, return 'slot:uniformSlot' itself instead of accessing '.$'.]
    `);
  });

  it('throws when doing math on a uniform read from a slot in a lazy', ({ root }) => {
    const uniform = root.createUniform(d.f32).$name('scale');
    const uniformSlot = tgpu.slot(uniform);
    const value = tgpu.lazy(() => uniformSlot.$ * 2);

    const main = tgpu.fn([], d.f32)(() => value.$);

    expect(() => tgpu.resolve([main])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn:main
      - lazy: Cannot read the value of 'slot:uniformSlot' at comptime (e.g. in tgpu.lazy or tgpu.comptime), as it comes from 'uniformBufferBinding:scale', which is only accessible on the GPU. To reference it in shader code, return 'slot:uniformSlot' itself instead of accessing '.$'.]
    `);
  });

  it('throws when reading a uniform from a slot in a comptime function', ({ root }) => {
    const uniform = root.createUniform(d.f32).$name('scale');
    const uniformSlot = tgpu.slot(uniform);
    const getValue = tgpu.comptime(() => uniformSlot.$);

    const main = tgpu.fn([], d.f32)(() => getValue());

    expect(() => tgpu.resolve([main])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn:main
      - fn:getValue: Cannot read the value of 'slot:uniformSlot' at comptime (e.g. in tgpu.lazy or tgpu.comptime), as it comes from 'uniformBufferBinding:scale', which is only accessible on the GPU. To reference it in shader code, return 'slot:uniformSlot' itself instead of accessing '.$'.]
    `);
  });

  it('throws when reading a private variable from a slot in a lazy', () => {
    const counter = tgpu.privateVar(d.f32, 1).$name('counter');
    const counterSlot = tgpu.slot(counter);
    const value = tgpu.lazy(() => counterSlot.$);

    const main = tgpu.fn([], d.f32)(() => value.$);

    expect(() => tgpu.resolve([main])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn:main
      - lazy: Cannot read the value of 'slot:counterSlot' at comptime (e.g. in tgpu.lazy or tgpu.comptime), as it comes from 'var:counter', which is only accessible on the GPU. To reference it in shader code, return 'slot:counterSlot' itself instead of accessing '.$'.]
    `);
  });

  it('throws when reading a sampler from a slot in a lazy', ({ root }) => {
    const sampler = root.createSampler({ minFilter: 'linear' }).$name('linearSampler');
    const samplerSlot = tgpu.slot(sampler);
    const value = tgpu.lazy(() => samplerSlot.$);

    const main = tgpu.fn([])(() => {
      'use gpu';
      const _s = value.$;
    });

    expect(() => tgpu.resolve([main])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn:main
      - lazy: Cannot read the value of 'slot:samplerSlot' at comptime (e.g. in tgpu.lazy or tgpu.comptime), as it comes from 'sampler:linearSampler', which is only accessible on the GPU. To reference it in shader code, return 'slot:samplerSlot' itself instead of accessing '.$'.]
    `);
  });

  it('throws when reading a texture view from a slot in a lazy', ({ root }) => {
    const view = root
      .createTexture({ format: 'rgba8unorm', size: [100, 100] })
      .$usage('storage')
      .createView(d.textureStorage2d('rgba8unorm'))
      .$name('canvas');
    const viewSlot = tgpu.slot(view);
    const value = tgpu.lazy(() => viewSlot.$);

    const main = () => {
      'use gpu';
      std.textureStore(value.$, d.vec2u(), d.vec4f(1));
    };

    expect(() => tgpu.resolve([main])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn*:main
      - fn*:main()
      - lazy: Cannot read the value of 'slot:viewSlot' at comptime (e.g. in tgpu.lazy or tgpu.comptime), as it comes from 'textureView:canvas', which is only accessible on the GPU. To reference it in shader code, return 'slot:viewSlot' itself instead of accessing '.$'.]
    `);
  });

  it('throws when reading a uniform directly in a lazy', ({ root }) => {
    const uniform = root.createUniform(d.f32).$name('scale');
    const value = tgpu.lazy(() => uniform.$);

    const main = tgpu.fn([], d.f32)(() => value.$);

    expect(() => tgpu.resolve([main])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn:main
      - lazy: Cannot read 'uniformBufferBinding:scale.$' at comptime (e.g. in tgpu.lazy or tgpu.comptime), as it is only accessible on the GPU. To reference it in shader code, return 'uniformBufferBinding:scale' itself instead of accessing '.$'.]
    `);
  });

  it('throws when reading a uniform nested in an object held by a slot in a lazy', ({ root }) => {
    const uniform = root.createUniform(d.f32).$name('scale');
    const resourcesSlot = tgpu.slot({ scale: uniform });
    const value = tgpu.lazy(() => resourcesSlot.$.scale.$);

    const main = tgpu.fn([], d.f32)(() => value.$);

    expect(() => tgpu.resolve([main])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn:main
      - lazy: Cannot read 'uniformBufferBinding:scale.$' at comptime (e.g. in tgpu.lazy or tgpu.comptime), as it is only accessible on the GPU. To reference it in shader code, return 'uniformBufferBinding:scale' itself instead of accessing '.$'.]
    `);
  });

  it('throws when reading a uniform from a lazy in another lazy', ({ root }) => {
    const uniform = root.createUniform(d.f32).$name('scale');
    const inner = tgpu.lazy(() => uniform);
    const outer = tgpu.lazy(() => inner.$ * 2);

    const main = tgpu.fn([], d.f32)(() => outer.$);

    expect(() => tgpu.resolve([main])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn:main
      - lazy: Cannot read the value of 'lazy' at comptime (e.g. in tgpu.lazy or tgpu.comptime), as it comes from 'uniformBufferBinding:scale', which is only accessible on the GPU. To reference it in shader code, return 'lazy' itself instead of accessing '.$'.]
    `);
  });

  it('throws when reading a slot holding a lazy that returns a uniform', ({ root }) => {
    const uniform = root.createUniform(d.f32).$name('scale');
    const heldSlot = tgpu.slot(tgpu.lazy(() => uniform));
    const value = tgpu.lazy(() => heldSlot.$);

    const main = tgpu.fn([], d.f32)(() => value.$);

    expect(() => tgpu.resolve([main])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn:main
      - lazy: Cannot read the value of 'slot:heldSlot' at comptime (e.g. in tgpu.lazy or tgpu.comptime), as it comes from 'uniformBufferBinding:scale', which is only accessible on the GPU. To reference it in shader code, return 'slot:heldSlot' itself instead of accessing '.$'.]
    `);
  });

  it('throws when reading an accessor whose function value reads a uniform', ({ root }) => {
    const uniform = root.createUniform(d.f32).$name('scale');
    const valueAccess = tgpu.accessor(d.f32);
    const value = tgpu.lazy(() => valueAccess.$);

    const main = tgpu.fn([], d.f32)(() => value.$);

    expect(() => tgpu.resolve([main.with(valueAccess, () => uniform.$)]))
      .toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn:main
      - lazy: Cannot read the value of 'accessor:valueAccess' at comptime (e.g. in tgpu.lazy or tgpu.comptime), as it comes from 'uniformBufferBinding:scale', which is only accessible on the GPU. To reference it in shader code, return 'accessor:valueAccess' itself instead of accessing '.$'.]
    `);
  });

  it('throws when reading an accessor whose TypeGPU function value reads a uniform', ({ root }) => {
    const uniform = root.createUniform(d.f32).$name('scale');
    const valueAccess = tgpu.accessor(d.f32);
    const value = tgpu.lazy(() => valueAccess.$);
    const getScale = tgpu.fn([], d.f32)(() => uniform.$);

    const main = tgpu.fn([], d.f32)(() => value.$);

    expect(() => tgpu.resolve([main.with(valueAccess, getScale)]))
      .toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn:main
      - lazy: Cannot read the value of 'accessor:valueAccess' at comptime (e.g. in tgpu.lazy or tgpu.comptime), as it comes from 'uniformBufferBinding:scale', which is only accessible on the GPU. To reference it in shader code, return 'accessor:valueAccess' itself instead of accessing '.$'.]
    `);
  });

  it('points at the accessor that was read, when its function value reads a slot', ({ root }) => {
    const uniform = root.createUniform(d.f32).$name('scale');
    const uniformSlot = tgpu.slot(uniform);
    const valueAccess = tgpu.accessor(d.f32, () => uniformSlot.$);
    const value = tgpu.lazy(() => valueAccess.$);

    const main = tgpu.fn([], d.f32)(() => value.$);

    expect(() => tgpu.resolve([main])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn:main
      - lazy: Cannot read the value of 'accessor:valueAccess' at comptime (e.g. in tgpu.lazy or tgpu.comptime), as it comes from 'uniformBufferBinding:scale', which is only accessible on the GPU. To reference it in shader code, return 'accessor:valueAccess' itself instead of accessing '.$'.]
    `);
  });

  it('points at the TypeGPU function when it reads a uniform through a slot at comptime', ({
    root,
  }) => {
    const uniform = root.createUniform(d.f32).$name('scale');
    const uniformSlot = tgpu.slot(uniform);
    const getDoubled = tgpu.fn(
      [],
      d.f32,
    )(() => {
      'use gpu';
      return uniformSlot.$ * 2;
    });
    const value = tgpu.lazy(() => getDoubled());

    const main = tgpu.fn([], d.f32)(() => value.$);

    expect(() => tgpu.resolve([main])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn:main
      - lazy: Execution of the following tree failed:
      - fn:getDoubled: Cannot read the value of 'slot:uniformSlot' at comptime (e.g. in tgpu.lazy or tgpu.comptime), as it comes from 'uniformBufferBinding:scale', which is only accessible on the GPU. TypeGPU functions executed at comptime cannot access GPU resources. Call the function from shader code instead.]
    `);
  });

  it('keeps the missing value error of an accessor held by a slot', () => {
    const valueAccess = tgpu.accessor(d.f32);
    const accessorSlot = tgpu.slot(valueAccess);
    const value = tgpu.lazy(() => accessorSlot.$);

    const main = tgpu.fn([], d.f32)(() => value.$);

    expect(() => tgpu.resolve([main])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn:main
      - lazy: Missing value for 'slot:valueAccess']
    `);
  });

  it('keeps errors thrown by the function value of an accessor held by a slot', () => {
    const valueAccess = tgpu.accessor(d.f32, () => {
      throw new Error('Something went wrong');
    });
    const accessorSlot = tgpu.slot(valueAccess);
    const value = tgpu.lazy(() => accessorSlot.$);

    const main = tgpu.fn([], d.f32)(() => value.$);

    expect(() => tgpu.resolve([main])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn:main
      - lazy: Something went wrong]
    `);
  });

  it('keeps the mutable accessor error when one is read through a slot', ({ root }) => {
    const buffer = root.createMutable(d.f32).$name('counter');
    const counterAccess = tgpu.mutableAccessor(d.f32).$name('counterAccess');
    const counterSlot = tgpu.slot(counterAccess);
    const value = tgpu.lazy(() => counterSlot.$);

    const main = tgpu.fn([], d.f32)(() => value.$);

    expect(() => tgpu.resolve([main.with(counterAccess, buffer)]))
      .toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn:main
      - lazy: Cannot use 'mutable-accessor:counterAccess' when executing on the CPU. Mutable accessors can only be used in shader code. Use tgpu.accessor for read-only access, or pass the value as an argument instead.]
    `);
  });

  it('throws when reading a uniform directly in a comptime function', ({ root }) => {
    const uniform = root.createUniform(d.f32).$name('scale');
    const getValue = tgpu.comptime(() => uniform.$);

    const main = tgpu.fn([], d.f32)(() => getValue());

    expect(() => tgpu.resolve([main])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn:main
      - fn:getValue: Cannot read 'uniformBufferBinding:scale.$' at comptime (e.g. in tgpu.lazy or tgpu.comptime), as it is only accessible on the GPU. To reference it in shader code, return 'uniformBufferBinding:scale' itself instead of accessing '.$'.]
    `);
  });

  it('throws when reading an immediate from a slot in a lazy', () => {
    const tint = tgpu['~unstable'].immediateVar(d.f32).$name('tint');
    const tintSlot = tgpu.slot(tint);
    const value = tgpu.lazy(() => tintSlot.$);

    const main = tgpu.fn([], d.f32)(() => value.$);

    expect(() => tgpu.resolve([main])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn:main
      - lazy: Cannot read the value of 'slot:tintSlot' at comptime (e.g. in tgpu.lazy or tgpu.comptime), as it comes from 'immediateVar:tint', which is only accessible on the GPU. To reference it in shader code, return 'slot:tintSlot' itself instead of accessing '.$'.]
    `);
  });

  it('throws when reading a raw code snippet from a slot in a lazy', () => {
    const snippet = tgpu['~unstable'].rawCodeSnippet('1u + 2u', d.u32, 'constant', false);
    const snippetSlot = tgpu.slot(snippet);
    const value = tgpu.lazy(() => snippetSlot.$);

    const main = tgpu.fn([], d.u32)(() => value.$);

    expect(() => tgpu.resolve([main])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn:main
      - lazy: Cannot read the value of 'slot:snippetSlot' at comptime (e.g. in tgpu.lazy or tgpu.comptime), as it comes from 'raw(u32): "1u + 2u"', which is only accessible on the GPU. To reference it in shader code, return 'slot:snippetSlot' itself instead of accessing '.$'.]
    `);
  });

  it('throws when reading an external texture from a layout in a lazy', () => {
    const layout = tgpu
      .bindGroupLayout({ video: { externalTexture: d.textureExternal() } })
      .$name('layout');
    const value = tgpu.lazy(() => layout.$.video);

    const main = () => {
      'use gpu';
      const _texture = value.$;
    };

    expect(() => tgpu.resolve([main])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn*:main
      - fn*:main()
      - lazy: Cannot read 'textureExternal:video.$' at comptime (e.g. in tgpu.lazy or tgpu.comptime), as it is only accessible on the GPU. To reference it in shader code, return 'textureExternal:video' itself instead of accessing '.$'.]
    `);
  });

  it('does not repeat the error as its own cause when reading a resource directly', ({ root }) => {
    const uniform = root.createUniform(d.f32).$name('scale');
    const value = tgpu.lazy(() => uniform.$);

    const main = tgpu.fn([], d.f32)(() => value.$);

    let error: unknown;
    try {
      tgpu.resolve([main]);
    } catch (err) {
      error = err;
    }
    // The resolution error is caused by the comptime error, which is not caused by a copy of itself
    const comptimeError = (error as Error).cause as Error;
    expect(comptimeError.message).toContain("Cannot read 'uniformBufferBinding:scale.$'");
    expect(comptimeError.cause).toBeUndefined();
  });

  it('gives the lazy advice for a lazy computed by a TypeGPU function executed at comptime', ({
    root,
  }) => {
    const uniform = root.createUniform(d.f32).$name('scale');
    const doubled = tgpu.lazy(() => uniform.$ * 2);
    const getDoubled = tgpu.fn(
      [],
      d.f32,
    )(() => {
      'use gpu';
      return doubled.$;
    });
    const value = tgpu.lazy(() => getDoubled());

    const main = tgpu.fn([], d.f32)(() => value.$);

    expect(() => tgpu.resolve([main])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn:main
      - lazy: Execution of the following tree failed:
      - fn:getDoubled: Resolution of the following tree failed:
      - lazy: Cannot read 'uniformBufferBinding:scale.$' at comptime (e.g. in tgpu.lazy or tgpu.comptime), as it is only accessible on the GPU. To reference it in shader code, return 'uniformBufferBinding:scale' itself instead of accessing '.$'.]
    `);
  });

  it('gives the comptime advice for a comptime function called by a TypeGPU function executed at comptime', ({
    root,
  }) => {
    const uniform = root.createUniform(d.f32).$name('scale');
    const uniformSlot = tgpu.slot(uniform);
    const getScale = tgpu.comptime(() => uniformSlot.$);
    const getDoubled = tgpu.fn(
      [],
      d.f32,
    )(() => {
      'use gpu';
      return getScale() * 2;
    });
    const value = tgpu.lazy(() => getDoubled());

    const main = tgpu.fn([], d.f32)(() => value.$);

    expect(() => tgpu.resolve([main])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn:main
      - lazy: Execution of the following tree failed:
      - fn:getDoubled: Cannot read the value of 'slot:uniformSlot' at comptime (e.g. in tgpu.lazy or tgpu.comptime), as it comes from 'uniformBufferBinding:scale', which is only accessible on the GPU. To reference it in shader code, return 'slot:uniformSlot' itself instead of accessing '.$'.]
    `);
  });

  it('gives the lazy advice when resolving from a TypeGPU function executed on the CPU', ({
    root,
  }) => {
    const uniform = root.createUniform(d.f32).$name('scale');
    const uniformSlot = tgpu.slot(uniform);
    const value = tgpu.lazy(() => uniformSlot.$);

    const main = tgpu.fn([], d.f32)(() => value.$);
    let resolutionError: unknown;
    // A plain function, since TypeGPU functions cannot contain try statements
    const tryResolving = () => {
      try {
        tgpu.resolve([main]);
      } catch (err) {
        resolutionError = err;
      }
    };
    const resolveOnCpu = tgpu.fn(
      [],
      d.f32,
    )(() => {
      tryResolving();
      return 0;
    });

    resolveOnCpu();
    expect(resolutionError).toMatchInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn:main
      - lazy: Cannot read the value of 'slot:uniformSlot' at comptime (e.g. in tgpu.lazy or tgpu.comptime), as it comes from 'uniformBufferBinding:scale', which is only accessible on the GPU. To reference it in shader code, return 'slot:uniformSlot' itself instead of accessing '.$'.]
    `);
  });
});

describe('GPU resources written to during resolution', () => {
  it('throws when writing to a mutable buffer in a lazy', ({ root }) => {
    const counter = root.createMutable(d.f32).$name('counter');
    const value = tgpu.lazy(() => {
      counter.$ = 2;
      return 1;
    });

    const main = tgpu.fn([], d.f32)(() => value.$);

    expect(() => tgpu.resolve([main])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn:main
      - lazy: Cannot write to 'mutableBufferBinding:counter.$' at comptime (e.g. in tgpu.lazy or tgpu.comptime), as it is only accessible on the GPU. GPU resources can only be written to in shader code.]
    `);
  });

  it('throws when writing to a private variable in a comptime function', () => {
    const counter = tgpu.privateVar(d.f32, 1).$name('counter');
    const reset = tgpu.comptime(() => {
      counter.$ = 0;
      return 1;
    });

    const main = tgpu.fn([], d.f32)(() => reset());

    expect(() => tgpu.resolve([main])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn:main
      - fn:reset: Cannot write to 'var:counter.$' at comptime (e.g. in tgpu.lazy or tgpu.comptime), as it is only accessible on the GPU. GPU resources can only be written to in shader code.]
    `);
  });

  it('throws when assigning to a slot', () => {
    const factorSlot = tgpu.slot(2);

    expect(() => {
      (factorSlot as { $: number }).$ = 3;
    }).toThrowErrorMatchingInlineSnapshot(
      `[Error: Cannot assign to 'slot:factorSlot.$', as slots are read-only. To provide a value for the slot, use '.with(factorSlot, value)' instead.]`,
    );
  });
});

describe('GPU resources read on the CPU, outside of resolution', () => {
  it('throws the regular error when reading a uniform from a slot', ({ root }) => {
    const uniform = root.createUniform(d.f32).$name('scale');
    const uniformSlot = tgpu.slot(uniform);

    expect(() => uniformSlot.$).toThrowErrorMatchingInlineSnapshot(
      `[Error: .$ is inaccessible during normal JS execution. Try \`.read()\`]`,
    );
  });

  it('throws the regular error when reading a uniform from an accessor in a function', ({
    root,
  }) => {
    const uniform = root.createUniform(d.f32).$name('scale');
    const valueAccess = tgpu.accessor(d.f32, uniform);
    const getValue = tgpu.fn([], d.f32)(() => valueAccess.$);

    expect(() => getValue()).toThrowErrorMatchingInlineSnapshot(`
      [Error: Execution of the following tree failed:
      - fn:getValue: Cannot access buffer:scale. TypeGPU functions that depends on GPU resources need to be part of a compute dispatch or draw call]
    `);
  });
});
