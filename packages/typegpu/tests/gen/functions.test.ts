import { describe, expect } from 'vitest';
import { d, tgpu, type TgpuFn } from 'typegpu';
import { AutoFragmentFn, AutoVertexFn } from '../../src/core/function/autoIO.ts';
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
        return 0.5;
      }

      fn one() -> i32 {
        return 1;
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
        return a * 0.5f;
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
        return x + f32(by);
      }

      fn offset_1(x: f32, by: f32) -> f32 {
        return x + by;
      }

      fn main(x: f32) -> f32 {
        return offset(x) + offset(x) + offset_1(x, x);
      }"
    `);
  });

  it('keep a d.ref default in a variable and reference it', () => {
    function divide(dividend: number, divisor: number, remainder: d.ref<number> = d.ref(0)) {
      'use gpu';
      remainder.$ = dividend % divisor;
      return dividend / divisor;
    }

    function main() {
      'use gpu';
      return divide(10, 3);
    }

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "fn divide(dividend: i32, divisor: i32) -> f32 {
        var remainder = 0i;
        remainder = dividend % divisor;
        return f32(dividend) / f32(divisor);
      }

      fn main() -> f32 {
        return divide(10i, 3i);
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

      fn step_1(_arg_0: Particle) -> vec2f {
        return _arg_0.pos * _arg_0.speed;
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

describe('recursion', () => {
  const leaf = tgpu.fn(
    [],
    d.i32,
  )(() => {
    'use gpu';
    return 1;
  });

  function makeOuter() {
    const next = tgpu.slot<TgpuFn<() => d.I32>>(leaf);
    const outer: TgpuFn<() => d.I32> = tgpu.fn(
      [],
      d.i32,
    )(() => {
      'use gpu';
      return next.$() + 1;
    });
    return { next, outer };
  }

  it('lets a specialization call another specialization of the same function', () => {
    const { next, outer } = makeOuter();
    const step = outer.with(next, outer.with(next, leaf));

    expect(tgpu.resolve([step])).toMatchInlineSnapshot(`
      "fn leaf() -> i32 {
        return 1i;
      }

      fn outer_1() -> i32 {
        return leaf() + 1i;
      }

      fn outer() -> i32 {
        return outer_1() + 1i;
      }"
    `);
  });

  it('lets a specialization call another one resolved before it', () => {
    const { next, outer } = makeOuter();
    const base = outer.with(next, leaf);
    const step = outer.with(next, base);

    const code = tgpu.resolve([base, step]);
    expect(code.match(/fn outer/g)).toHaveLength(2);
  });

  it('detects a specialization calling itself', () => {
    const { next, outer } = makeOuter();
    const rec: TgpuFn<() => d.I32> = outer.with(next, outer);

    expect(() => tgpu.resolve([rec])).toThrow(/Recursive function fn:outer detected/);
  });

  it('detects recursion of a specialization after another one was generated', () => {
    const { next, outer } = makeOuter();

    expect(tgpu.resolve([outer])).toContain('leaf()');
    expect(() => tgpu.resolve([outer, outer.with(next, outer)])).toThrow(
      /Recursive function fn:outer detected/,
    );
  });

  it('detects shell-less recursion', () => {
    const next = tgpu.slot<(x: number) => number>();
    const rec = (x: number) => {
      'use gpu';
      return next.$(x) + 1;
    };
    const main = tgpu.fn(
      [d.f32],
      d.f32,
    )((x) => {
      'use gpu';
      return rec(x);
    });

    expect(() => tgpu.resolve([main.with(next, rec)])).toThrow(
      /Recursive function fn\*:rec\(f32\) detected/,
    );
  });
});

describe('entry functions', () => {
  it('take builtins as parameters, and only the ones they use', () => {
    const main = tgpu.computeFn({
      in: { gid: d.builtin.globalInvocationId, lid: d.builtin.localInvocationId },
      workgroupSize: [64],
    })((input) => {
      'use gpu';
      let x = input.gid.x;
      x = x + 1;
    });

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) gid: vec3u) {
        var x = gid.x;
        x = x + 1u;
      }"
    `);
  });

  it('take destructured builtins', () => {
    const main = tgpu.computeFn({
      in: { gid: d.builtin.globalInvocationId, lid: d.builtin.localInvocationId },
      workgroupSize: [8, 8],
    })(({ lid: local }) => {
      'use gpu';
      let x = local.y;
      x = x + 1;
    });

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "@compute @workgroup_size(8, 8) fn main(@builtin(local_invocation_id) lid: vec3u) {
        var x = lid.y;
        x = x + 1u;
      }"
    `);
  });

  it('take varyings in a struct, and give a single output a location', () => {
    const main = tgpu.fragmentFn({
      in: { pos: d.builtin.position, color: d.vec4f, unused: d.f32 },
      out: d.vec4f,
    })((input) => {
      'use gpu';
      return input.color * input.pos.x;
    });

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "struct main_Input {
        @location(0) color: vec4f,
        @location(1) unused: f32,
      }

      @fragment fn main(input: main_Input, @builtin(position) pos: vec4f) -> @location(0) vec4f {
        return input.color * pos.x;
      }"
    `);
  });

  it('return their inputs without a copy', () => {
    const main = tgpu.fragmentFn({
      in: { pos: d.builtin.position },
      out: d.vec4f,
    })((input) => {
      'use gpu';
      return input.pos;
    });

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "@fragment fn main(@builtin(position) pos: vec4f) -> @location(0) vec4f {
        return pos;
      }"
    `);
  });

  it('find their inputs and outputs without a shell', () => {
    const main = (input: { $position: d.v4f; $frontFacing: boolean }) => {
      'use gpu';
      return { color: input.$position, $fragDepth: input.$position.z };
    };

    expect(tgpu.resolve([new AutoFragmentFn(main, {})])).toMatchInlineSnapshot(`
      "struct FragmentOut {
        @location(0) color: vec4f,
        @builtin(frag_depth) fragDepth: f32,
      }

      struct FragmentIn {
        @builtin(position) position: vec4f,
      }

      @fragment fn main(input: FragmentIn) -> FragmentOut {
        return FragmentOut(input.position, input.position.z);
      }"
    `);
  });

  it('give a single output of a function without a shell a location', () => {
    const main = (input: { $position: d.v4f }) => {
      'use gpu';
      return input.$position;
    };

    expect(tgpu.resolve([new AutoFragmentFn(main, {})])).toMatchInlineSnapshot(`
      "struct FragmentIn {
        @builtin(position) position: vec4f,
      }

      @fragment fn main(input: FragmentIn) -> @location(0) vec4f {
        return input.position;
      }"
    `);
  });

  it('give varyings without a shell locations, flat interpolation for integers', () => {
    const main = (input: { $vertexIndex: number; $instanceIndex: number; pos: d.v4f }) => {
      'use gpu';
      return { $position: input.pos, idx: input.$instanceIndex, w: input.pos.w };
    };

    expect(tgpu.resolve([new AutoVertexFn(main as never, { pos: d.vec4f }, { w: 0 })]))
      .toMatchInlineSnapshot(`
      "struct VertexOut {
        @builtin(position) position: vec4f,
        @location(1) @interpolate(flat) idx: u32,
        @location(0) w: f32,
      }

      struct VertexIn {
        @location(0) pos: vec4f,
        @builtin(instance_index) instanceIndex: u32,
      }

      @vertex fn main(input: VertexIn) -> VertexOut {
        return VertexOut(input.pos, input.instanceIndex, input.pos.w);
      }"
    `);
  });
});
