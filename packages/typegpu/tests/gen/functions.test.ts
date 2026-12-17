import { describe, expect } from 'vitest';
import { d, tgpu } from 'typegpu';
import { it } from 'typegpu-testing-utility';

// Functions on the IR (`gen-fn`), written to avoid paths other packages still port: no values
// known at generation time other than numbers, only the operators the contract ported.

describe('shell-less functions', () => {
  it('infer their return type and are called from a shelled function', () => {
    const scale = (v: d.v2f, s: number) => {
      'use gpu';
      return v * s;
    };

    const main = tgpu.fn(
      [d.vec2f, d.f32],
      d.vec2f,
    )((v, s) => {
      'use gpu';
      return scale(v, s) + scale(v, 2);
    });

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "fn scale(v: vec2f, s: f32) -> vec2f {
        return v * s;
      }

      fn scale_1(v: vec2f, s: i32) -> vec2f {
        return v * f32(s);
      }

      fn main(v: vec2f, s: f32) -> vec2f {
        return scale(v, s) + scale_1(v, 2i);
      }"
    `);
  });

  it('unify abstract and concrete return values', () => {
    const clampLow = (x: number) => {
      'use gpu';
      if (x < 0) {
        return 0;
      }
      return x;
    };

    const main = tgpu.fn(
      [d.f32],
      d.f32,
    )((x) => {
      'use gpu';
      return clampLow(x);
    });

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "fn clampLow(x: f32) -> f32 {
        if (x < 0f) {
          return 0f;
        }
        return x;
      }

      fn main(x: f32) -> f32 {
        return clampLow(x);
      }"
    `);
  });

  it('concretize an abstract return type', () => {
    const half = () => {
      'use gpu';
      return 0.5;
    };
    const one = () => {
      'use gpu';
      return 1;
    };

    const main = () => {
      'use gpu';
      return half() + one();
    };

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "fn half() -> f32 {
        return 0.5f;
      }

      fn one() -> i32 {
        return 1i;
      }

      fn main() -> f32 {
        return half() + f32(one());
      }"
    `);
  });

  it('are void without a return value', () => {
    const noop = (x: number) => {
      'use gpu';
      if (x > 1) {
        return;
      }
    };

    const main = tgpu.fn([d.f32])((x) => {
      'use gpu';
      noop(x);
    });

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "fn noop(x: f32) {
        if (x > 1f) {
          return;
        }
      }

      fn main(x: f32) {
        noop(x);
      }"
    `);
  });

  it('throw when the return values have no common type', () => {
    const pick = (a: number, b: number) => {
      'use gpu';
      if (a > b) {
        return a;
      }
      return b;
    };

    const main = tgpu.fn([d.f32, d.u32])((a, b) => {
      'use gpu';
      pick(a, b);
    });

    expect(() => tgpu.resolve([main])).toThrow(
      /fn\*:pick\(f32, u32\): Expected function to have a single return type, got \[f32, u32\]/,
    );
  });

  it('throw when mixing void and value returns', () => {
    const f = (a: number) => {
      'use gpu';
      if (a > 0) {
        return;
      }
      return a;
    };

    const main = tgpu.fn([d.f32])((a) => {
      'use gpu';
      f(a);
    });

    expect(() => tgpu.resolve([main])).toThrow(/got \[void, f32\]/);
  });

  it('share one specialization per argument types', () => {
    const add = (a: number, b: number) => {
      'use gpu';
      return a + b;
    };

    const main = tgpu.fn(
      [d.f32, d.f32],
      d.f32,
    )((x, y) => {
      'use gpu';
      return add(x, y) + add(y, x);
    });

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "fn add(a: f32, b: f32) -> f32 {
        return a + b;
      }

      fn main(x: f32, y: f32) -> f32 {
        return add(x, y) + add(y, x);
      }"
    `);
  });

  it('nest', () => {
    const inner = (x: number) => {
      'use gpu';
      return x * 2;
    };
    const outer = (x: number) => {
      'use gpu';
      return inner(x) + 1;
    };

    const main = tgpu.fn(
      [d.i32],
      d.i32,
    )((x) => {
      'use gpu';
      return outer(x);
    });

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "fn inner(x: i32) -> i32 {
        return x * 2i;
      }

      fn outer(x: i32) -> i32 {
        return inner(x) + 1i;
      }

      fn main(x: i32) -> i32 {
        return outer(x);
      }"
    `);
  });

  it('resolve directly when every parameter can be omitted', () => {
    const main = (a = 2) => {
      'use gpu';
      return a * 0.5;
    };

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "fn main() -> f32 {
        const a = 2;
        return a * 0.5;
      }"
    `);
  });

  it('refuse to resolve directly with a required parameter', () => {
    const main = (a: number) => {
      'use gpu';
      return a;
    };

    expect(() => tgpu.resolve([main])).toThrow(
      /Cannot resolve 'main' directly, because parameter 'a' has no default value/,
    );
  });

  it('declare defaults of omitted parameters, and treat omitted optional ones as undefined', () => {
    const offset = (x: number, by = 1, flip?: number) => {
      'use gpu';
      return x + by;
    };

    const main = tgpu.fn(
      [d.f32],
      d.f32,
    )((x) => {
      'use gpu';
      return offset(x) + offset(x, undefined) + offset(x, x);
    });

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "fn offset(x: f32) -> f32 {
        const by = 1;
        return x + by;
      }

      fn offset_1(x: f32, by: f32) -> f32 {
        return x + by;
      }

      fn main(x: f32) -> f32 {
        return offset(x) + offset(x) + offset_1(x, x);
      }"
    `);
  });

  it('take destructured parameters', () => {
    const Particle = d.struct({ pos: d.vec2f, speed: d.f32 });

    const step = ({ pos, speed }: d.Infer<typeof Particle>) => {
      'use gpu';
      return pos * speed;
    };

    const main = tgpu.fn(
      [Particle],
      d.vec2f,
    )((p) => {
      'use gpu';
      return step(p);
    });

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "struct Particle {
        pos: vec2f,
        speed: f32,
      }

      fn step_1(item: Particle) -> vec2f {
        return item.pos * item.speed;
      }

      fn main(p: Particle) -> vec2f {
        return step_1(p);
      }"
    `);
  });

  it('refuse to return an argument without a copy', () => {
    const identity = (v: d.v2f) => {
      'use gpu';
      return v;
    };

    const main = tgpu.fn(
      [d.vec2f],
      d.vec2f,
    )((v) => {
      'use gpu';
      return identity(v);
    });

    expect(() => tgpu.resolve([main])).toThrow(/cannot return references to arguments/);
  });
});

describe('tgpu.fn calls', () => {
  it('call a shelled function with converted arguments', () => {
    const mix = tgpu.fn(
      [d.f32, d.f32],
      d.f32,
    )((a, b) => {
      'use gpu';
      return a * 0.5 + b * 0.5;
    });

    const main = tgpu.fn(
      [d.i32],
      d.f32,
    )((x) => {
      'use gpu';
      return mix(x, 2);
    });

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "fn mix_1(a: f32, b: f32) -> f32 {
        return a * 0.5f + b * 0.5f;
      }

      fn main(x: i32) -> f32 {
        return mix_1(f32(x), 2f);
      }"
    `);
  });

  it('call a void function as a statement', () => {
    const noop = tgpu.fn([d.f32])((a) => {
      'use gpu';
      if (a > 1) {
        return;
      }
    });

    const main = tgpu.fn([])(() => {
      'use gpu';
      noop(1);
    });

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "fn noop(a: f32) {
        if (a > 1f) {
          return;
        }
      }

      fn main() {
        noop(1f);
      }"
    `);
  });

  it('generate a function once per resolve', () => {
    const twice = tgpu.fn(
      [d.f32],
      d.f32,
    )((a) => {
      'use gpu';
      return a * 2;
    });

    const main = tgpu.fn(
      [d.f32],
      d.f32,
    )((x) => {
      'use gpu';
      return twice(twice(x));
    });

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "fn twice(a: f32) -> f32 {
        return a * 2f;
      }

      fn main(x: f32) -> f32 {
        return twice(twice(x));
      }"
    `);
  });

  it('throw on default parameter values', () => {
    const addBias = tgpu.fn(
      [d.f32],
      d.f32,
    )((x, bias: number = 10) => {
      'use gpu';
      return x + bias;
    });

    expect(() => tgpu.resolve([addBias])).toThrow(
      /Parameter 'bias' has a default value, which is only supported in shellless functions/,
    );
  });

  it('call shell-less functions provided with slots', () => {
    const factor = tgpu.slot(2);
    const scaled = tgpu.fn((x: number) => {
      'use gpu';
      return x * factor.$;
    });

    const main = tgpu.fn(
      [d.f32],
      d.f32,
    )((x) => {
      'use gpu';
      return scaled(x) + scaled.with(factor, 3)(x);
    });

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "fn scaled(x: f32) -> f32 {
        return x * 2f;
      }

      fn scaled_1(x: f32) -> f32 {
        return x * 3f;
      }

      fn main(x: f32) -> f32 {
        return scaled(x) + scaled_1(x);
      }"
    `);
  });
});
