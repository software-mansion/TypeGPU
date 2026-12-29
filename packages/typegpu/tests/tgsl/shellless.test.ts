import { describe, expect, vi } from 'vitest';
import {
  tgpu,
  d,
  std,
  type TgpuAccessor,
  type TgpuFixedSampler,
  type TgpuSlot,
  type TgpuTextureView,
  type TgpuUniform,
} from 'typegpu';
import { CAPTURE, captureSnippets, it, simplifyType } from 'typegpu-testing-utility';

describe('shellless', () => {
  it('is callable from shelled function', () => {
    const dot2 = (a: d.v2f) => {
      'use gpu';
      return std.dot(a, a);
    };

    const foo = () => {
      'use gpu';
      return dot2(d.vec2f(1, 2)) + dot2(d.vec2f(3, 4));
    };

    const main = tgpu.fn(
      [],
      d.f32,
    )(() => {
      return foo();
    });

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "fn dot2(a: vec2f) -> f32 {
        return dot(a, a);
      }

      fn foo() -> f32 {
        return (dot2(vec2f(1, 2)) + dot2(vec2f(3, 4)));
      }

      fn main() -> f32 {
        return foo();
      }"
    `);
  });

  it('is generic based on arguments', () => {
    const dot2 = (a: d.v2f | d.v3f) => {
      'use gpu';
      return std.dot(a, a);
    };

    const foo = () => {
      'use gpu';
      return dot2(d.vec2f(1, 2)) + dot2(d.vec3f(3, 4, 5));
    };

    expect(tgpu.resolve([foo])).toMatchInlineSnapshot(`
      "fn dot2(a: vec2f) -> f32 {
        return dot(a, a);
      }

      fn dot2_1(a: vec3f) -> f32 {
        return dot(a, a);
      }

      fn foo() -> f32 {
        return (dot2(vec2f(1, 2)) + dot2_1(vec3f(3, 4, 5)));
      }"
    `);
  });

  it('handles fully abstract cases', () => {
    const someFn = (a: number, b: number) => {
      'use gpu';
      if (a > b) {
        return 12.2;
      }
      if (b > a) {
        return 2.2;
      }
      return 1;
    };

    const main = tgpu.fn(
      [],
      d.f32,
    )(() => {
      const x = someFn(1, 2);
      return x;
    });

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "fn someFn(a: i32, b: i32) -> f32 {
        if ((a > b)) {
          return 12.2;
        }
        if ((b > a)) {
          return 2.2;
        }
        return 1f;
      }

      fn main() -> f32 {
        let x = someFn(1i, 2i);
        return x;
      }"
    `);
  });

  it('considers all return int types', () => {
    using consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const fn = (a: number) => {
      'use gpu';
      const runtimeBool = false;
      if (runtimeBool) {
        return -1;
      }
      return a;
    };

    const main = () => {
      'use gpu';
      return fn(d.u32(0));
    };

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "fn fn_1(a: u32) -> u32 {
        const runtimeBool = false;
        if (runtimeBool) {
          return 4294967295u;
        }
        return a;
      }

      fn main() -> u32 {
        return fn_1(0u);
      }"
    `);
    expect(consoleWarnSpy.mock.calls).toMatchInlineSnapshot(`
      [
        [
          "⚠️ [implicit-conversion] ",
          "Implicit abstract conversion from -1: abstractInt to u32 changes the value to 4294967295. Use an explicit conversion if this behavior is intended.",
        ],
      ]
    `);
  });

  it('converts each abstract return to the inferred type', () => {
    using consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const fn = (a: number) => {
      'use gpu';
      if (a > 10) {
        return -1;
      }
      if (a > 5) {
        return a;
      }
      return -2;
    };

    const main = () => {
      'use gpu';
      fn(d.u32(0));
      fn(d.i32(0));
    };

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "fn fn_1(a: u32) -> u32 {
        if ((a > 10u)) {
          return 4294967295u;
        }
        if ((a > 5u)) {
          return a;
        }
        return 4294967294u;
      }

      fn fn_2(a: i32) -> i32 {
        if ((a > 10i)) {
          return -1;
        }
        if ((a > 5i)) {
          return a;
        }
        return -2;
      }

      fn main() {
        fn_1(0u);
        fn_2(0i);
      }"
    `);
    // Only the u32 variant changes the values
    expect(consoleWarnSpy.mock.calls).toHaveLength(2);
  });

  it('wraps returned integers exceeding the i32 range', () => {
    using consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const fn = () => {
      'use gpu';
      return 3000000000;
    };

    expect(tgpu.resolve([fn])).toMatchInlineSnapshot(`
      "fn fn_1() -> i32 {
        return -1294967296i;
      }"
    `);
    expect(consoleWarnSpy.mock.calls).toHaveLength(1);
  });

  it('does not warn about returned abstract expressions', () => {
    using consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const fn = (a: number) => {
      'use gpu';
      if (a > 10) {
        return 1 << 2;
      }
      return a;
    };

    const main = () => {
      'use gpu';
      fn(d.u32(0));
      fn(d.i32(0));
      fn(d.f32(0));
    };

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "fn fn_1(a: u32) -> u32 {
        if ((a > 10u)) {
          return u32((1 << 2u));
        }
        return a;
      }

      fn fn_2(a: i32) -> i32 {
        if ((a > 10i)) {
          return (1 << 2u);
        }
        return a;
      }

      fn fn_3(a: f32) -> f32 {
        if ((a > 10f)) {
          return (1 << 2u);
        }
        return a;
      }

      fn main() {
        fn_1(0u);
        fn_2(0i);
        fn_3(0f);
      }"
    `);
    expect(consoleWarnSpy.mock.calls).toHaveLength(0);
  });

  it('throws when no single return type can be achieved', () => {
    const someFn = (a: number, b: number) => {
      'use gpu';
      if (a > b) {
        return d.u32(12);
      }
      if (b > a) {
        return d.i32(2);
      }
      return a + b;
    };

    const main = tgpu.fn(
      [],
      d.f32,
    )(() => {
      const x = someFn(1.1, 2);
      return x;
    });

    expect(() => tgpu.resolve([main])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn:main
      - fn*:someFn(f32, i32): Expected function to have a single return type, got [u32, i32, f32]. Cast explicitly to the desired type.]
    `);
  });

  it('throws when mixing void and value returns', () => {
    const someFn = (a: number, b: number) => {
      'use gpu';
      if (a > b) {
        return;
      }
      return a + b;
    };

    const main = tgpu.fn([])(() => {
      someFn(1.1, 2);
    });

    expect(() => tgpu.resolve([main])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn:main
      - fn*:someFn(f32, i32): Expected function to have a single return type, got [void, f32]. Cast explicitly to the desired type.]
    `);
  });

  it('handles nested shellless', () => {
    const fn1 = () => {
      'use gpu';
      return 4.1;
    };

    const fn2 = () => {
      'use gpu';
      return fn1();
    };

    const main = tgpu.fn(
      [],
      d.f32,
    )(() => {
      return fn2();
    });

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "fn fn1() -> f32 {
        return 4.1;
      }

      fn fn2() -> f32 {
        return fn1();
      }

      fn main() -> f32 {
        return fn2();
      }"
    `);
  });

  it('handles refs and generates pointer arguments for them', () => {
    const advance = (pos: d.ref<d.v3f>, vel: d.v3f) => {
      'use gpu';
      pos.$.x += vel.x;
      pos.$.y += vel.y;
      pos.$.z += vel.z;
    };

    const main = () => {
      'use gpu';
      const pos = d.ref(d.vec3f(0, 0, 0));
      advance(pos, d.vec3f(1, 2, 3));
    };

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "fn advance(pos: ptr<function, vec3f>, vel: vec3f) {
        (*pos).x += vel.x;
        (*pos).y += vel.y;
        (*pos).z += vel.z;
      }

      fn main() {
        var pos = vec3f();
        advance((&pos), vec3f(1, 2, 3));
      }"
    `);
  });

  it('generates private pointer params when passing a private variable ref to a function', ({
    root,
  }) => {
    const foo = tgpu.privateVar(d.vec3f);

    const sumComponents = (vec: d.ref<d.v3f>) => {
      'use gpu';
      return vec.$.x + vec.$.y + vec.$.z;
    };

    const main = () => {
      'use gpu';
      sumComponents(d.ref(foo.$));
    };

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "fn sumComponents(vec: ptr<private, vec3f>) -> f32 {
        return (((*vec).x + (*vec).y) + (*vec).z);
      }

      var<private> foo: vec3f;

      fn main() {
        sumComponents((&foo));
      }"
    `);
  });

  it('generates uniform pointer params when passing a fixed uniform ref to a function', ({
    root,
  }) => {
    const posUniform = root.createUniform(d.vec3f);

    const sumComponents = (vec: d.ref<d.v3f>) => {
      'use gpu';
      return vec.$.x + vec.$.y + vec.$.z;
    };

    const main = () => {
      'use gpu';
      sumComponents(d.ref(posUniform.$));
    };

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "fn sumComponents(vec: ptr<uniform, vec3f>) -> f32 {
        return (((*vec).x + (*vec).y) + (*vec).z);
      }

      @group(0) @binding(0) var<uniform> posUniform: vec3f;

      fn main() {
        sumComponents((&posUniform));
      }"
    `);
  });

  it('resolves when accepting no arguments', () => {
    const main = () => {
      'use gpu';
      return 4.1;
    };

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "fn main() -> f32 {
        return 4.1;
      }"
    `);
  });

  it('throws error when resolving function that expects arguments', () => {
    const main = (a: number) => {
      'use gpu';
      return a + 1;
    };

    expect(() => tgpu.resolve([main])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn*:main: Cannot resolve 'main' directly, because parameter 'a' has no default value. Give it one ('a = undefined' if it's optional). Call it from another function, or wrap it in a shell]
    `);
  });

  it('throws error when resolving function with only optional parameters', () => {
    // There's no way to tell `t?: number` apart from `t: number` at runtime
    const main = (t?: number) => {
      'use gpu';
      return t === undefined ? 1 : 2;
    };

    expect(() => tgpu.resolve([main])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn*:main: Cannot resolve 'main' directly, because parameter 't' has no default value. Give it one ('t = undefined' if it's optional). Call it from another function, or wrap it in a shell]
    `);
  });

  it('throws error when resolving function with destructured parameters', () => {
    const main = ({ a }: { a: number }) => {
      'use gpu';
      return a + 1;
    };

    expect(() => tgpu.resolve([main])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn*:main: Cannot resolve 'main' directly, because it has a destructured parameter, which cannot be omitted. Call it from another function, or wrap it in a shell]
    `);
  });

  it('should cache shellless implementations in namespace', () => {
    const foo = () => {
      'use gpu';
      return 4.1;
    };

    const bar = () => {
      'use gpu';
      return 4.2 * foo();
    };

    const names = tgpu['~unstable'].namespace({ names: 'strict' });

    expect(tgpu.resolve([foo], { names })).toMatchInlineSnapshot(`
      "fn foo() -> f32 {
        return 4.1;
      }"
    `);

    expect(tgpu.resolve([bar], { names })).toMatchInlineSnapshot(`
      "fn bar() -> f32 {
        return (4.2f * foo());
      }"
    `);
  });

  it('allows passing samplers in arguments', ({ root }) => {
    const mySampler = root.createSampler({});
    const fn = (sampler: d.sampler) => {
      'use gpu';
      return 0;
    };

    const main = tgpu.fn([])(() => {
      fn(mySampler.$);
    });

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "fn fn_1(sampler_1: sampler) -> i32 {
        return 0;
      }

      @group(0) @binding(0) var mySampler: sampler;

      fn main() {
        fn_1(mySampler);
      }"
    `);
  });

  it('allows passing texture views in arguments', ({ root }) => {
    const myTexture = root
      .createTexture({
        format: 'rgba8unorm',
        size: [16, 16],
      })
      .$usage('sampled');
    const myView = myTexture.createView();
    const fn = (view: d.texture2d<d.F32>) => {
      'use gpu';
      return 0;
    };

    const main = tgpu.fn([])(() => {
      fn(myView.$);
    });

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "fn fn_1(view: texture_2d<f32>) -> i32 {
        return 0;
      }

      @group(0) @binding(0) var myView: texture_2d<f32>;

      fn main() {
        fn_1(myView);
      }"
    `);
  });

  it('throws a descriptive error when an invalid argument is used', ({ root }) => {
    const myUniform = root.createUniform(d.u32);
    const fn = (uniform: TgpuUniform<d.U32>) => {
      'use gpu';
      return 0;
    };

    const main = tgpu.fn([])(() => {
      fn(myUniform);
    });

    expect(() => tgpu.resolve([main])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn:main: Passed illegal value 'myUniform' (uniformBufferBinding:myUniform) as the #0 argument to fn(...)
      Shellless functions can only accept arguments representing WGSL resources: constructible WGSL types, d.refs, samplers or texture views.
      Remember, that arguments such as samplers, texture views, accessors, slots etc. should be dereferenced via '.$' first.]
    `);
  });

  it('throws a descriptive error when a texture argument is used', ({ root }) => {
    const myTexture = root
      .createTexture({
        format: 'rgba8unorm',
        size: [16, 16],
      })
      .$usage('sampled');
    const fn = (texture: typeof myTexture) => {
      'use gpu';
      return 0;
    };

    const main = tgpu.fn([])(() => {
      fn(myTexture);
    });

    expect(() => tgpu.resolve([main])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn:main: Passed illegal value 'myTexture' (texture:myTexture) as the #0 argument to fn(...)
      Shellless functions can only accept arguments representing WGSL resources: constructible WGSL types, d.refs, samplers or texture views.
      Remember, that arguments such as samplers, texture views, accessors, slots etc. should be dereferenced via '.$' first.]
    `);
  });

  it('throws a descriptive error when a slot argument is not dereferenced', () => {
    const mySlot = tgpu.slot<number>(5);
    const fn = (slot: TgpuSlot<number>) => {
      'use gpu';
      return 0;
    };

    const main = tgpu.fn([])(() => {
      fn(mySlot);
    });

    expect(() => tgpu.resolve([main])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn:main: Passed illegal value 'mySlot' (slot:mySlot) as the #0 argument to fn(...)
      Shellless functions can only accept arguments representing WGSL resources: constructible WGSL types, d.refs, samplers or texture views.
      Remember, that arguments such as samplers, texture views, accessors, slots etc. should be dereferenced via '.$' first.]
    `);
  });

  it('throws a descriptive error when a sampler argument is not dereferenced', ({ root }) => {
    const mySampler = root.createSampler({});
    const fn = (sampler: TgpuFixedSampler) => {
      'use gpu';
      return 0;
    };

    const main = tgpu.fn([])(() => {
      fn(mySampler);
    });

    expect(() => tgpu.resolve([main])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn:main: Passed illegal value 'mySampler' (sampler:mySampler) as the #0 argument to fn(...)
      Shellless functions can only accept arguments representing WGSL resources: constructible WGSL types, d.refs, samplers or texture views.
      Remember, that arguments such as samplers, texture views, accessors, slots etc. should be dereferenced via '.$' first.]
    `);
  });

  it('throws a descriptive error when a texture view argument is not dereferenced', ({ root }) => {
    const myTexture = root
      .createTexture({
        format: 'rgba8unorm',
        size: [16, 16],
      })
      .$usage('sampled');
    const myView = myTexture.createView();
    const fn = (view: TgpuTextureView<d.WgslTexture2d<d.F32>>) => {
      'use gpu';
      return 0;
    };

    const main = tgpu.fn([])(() => {
      fn(myView);
    });

    expect(() => tgpu.resolve([main])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn:main: Passed illegal value 'myView' (textureView:myView) as the #0 argument to fn(...)
      Shellless functions can only accept arguments representing WGSL resources: constructible WGSL types, d.refs, samplers or texture views.
      Remember, that arguments such as samplers, texture views, accessors, slots etc. should be dereferenced via '.$' first.]
    `);
  });

  it('throws a descriptive error when an accessor argument is not dereferenced', () => {
    const myAccess = tgpu.accessor(d.f32, 2);
    const fn = (access: TgpuAccessor<d.F32>) => {
      'use gpu';
      return 0;
    };

    const main = tgpu.fn([])(() => {
      fn(myAccess);
    });

    expect(() => tgpu.resolve([main])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn:main: Passed illegal value 'myAccess' (accessor:myAccess) as the #0 argument to fn(...)
      Shellless functions can only accept arguments representing WGSL resources: constructible WGSL types, d.refs, samplers or texture views.
      Remember, that arguments such as samplers, texture views, accessors, slots etc. should be dereferenced via '.$' first.]
    `);
  });

  it('declares default values of omitted parameters at the top of the function body', () => {
    function scale(v: d.v2f, factor: number = 2) {
      'use gpu';
      return v * factor;
    }

    function foo() {
      'use gpu';
      return scale(d.vec2f(1, 2)) + scale(d.vec2f(3, 4), 0.5);
    }

    expect(tgpu.resolve([foo])).toMatchInlineSnapshot(`
      "fn scale(v: vec2f) -> vec2f {
        const factor = 2;
        return (v * f32(factor));
      }

      fn scale_1(v: vec2f, factor: f32) -> vec2f {
        return (v * factor);
      }

      fn foo() -> vec2f {
        return (scale(vec2f(1, 2)) + scale_1(vec2f(3, 4), 0.5f));
      }"
    `);
  });

  it('does not treat default values as comptime-known', () => {
    function interpolate(t: number, cyclic: boolean = false) {
      'use gpu';
      if (cyclic) {
        return std.fract(t);
      }
      return std.saturate(t);
    }

    function foo() {
      'use gpu';
      return interpolate(1.5) + interpolate(2.5, true);
    }

    expect(tgpu.resolve([foo])).toMatchInlineSnapshot(`
      "fn interpolate(t: f32) -> f32 {
        const cyclic = false;
        if (cyclic) {
          return fract(t);
        }
        return saturate(t);
      }

      fn interpolate_1(t: f32, cyclic: bool) -> f32 {
        if (cyclic) {
          return fract(t);
        }
        return saturate(t);
      }

      fn foo() -> f32 {
        return (interpolate(1.5f) + interpolate_1(2.5f, true));
      }"
    `);
  });

  it('treats undefined arguments as omitted', () => {
    function interpolate(t: number, cyclic: boolean = false) {
      'use gpu';
      if (cyclic) {
        return std.fract(t);
      }
      return std.saturate(t);
    }

    function offset(base: number = 10, x: number) {
      'use gpu';
      return base + x;
    }

    function foo() {
      'use gpu';
      return interpolate(1.5) + interpolate(2.5, undefined) + offset(undefined, 2);
    }

    expect(tgpu.resolve([foo])).toMatchInlineSnapshot(`
      "fn interpolate(t: f32) -> f32 {
        const cyclic = false;
        if (cyclic) {
          return fract(t);
        }
        return saturate(t);
      }

      fn offset(x: i32) -> i32 {
        const base = 10;
        return (base + x);
      }

      fn foo() -> f32 {
        return ((interpolate(1.5f) + interpolate(2.5f)) + f32(offset(2i)));
      }"
    `);
  });

  it('supports default values referencing other parameters', () => {
    function foo(a: number = 2, b: number = a * 3) {
      'use gpu';
      return d.f32(a + b);
    }

    function main() {
      'use gpu';
      return foo() + foo(1);
    }

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "fn foo() -> f32 {
        const a = 2;
        let b = (a * 3i);
        return f32((a + b));
      }

      fn foo_1(a: i32) -> f32 {
        let b = (a * 3i);
        return f32((a + b));
      }

      fn main() -> f32 {
        return (foo() + foo_1(1i));
      }"
    `);
  });

  it('declares runtime default values in the function body', () => {
    function madd(a: d.v2f, b: d.v2f = a) {
      'use gpu';
      return a + b;
    }

    function normalize(v: d.v2f, len: number = std.length(v)) {
      'use gpu';
      return v / len;
    }

    function foo() {
      'use gpu';
      return madd(d.vec2f(1, 2)) + normalize(d.vec2f(3, 4));
    }

    expect(tgpu.resolve([foo])).toMatchInlineSnapshot(`
      "fn madd(a: vec2f) -> vec2f {
        let b = a;
        return (a + b);
      }

      fn normalize_1(v: vec2f) -> vec2f {
        let len = length(v);
        return (v / len);
      }

      fn foo() -> vec2f {
        return (madd(vec2f(1, 2)) + normalize_1(vec2f(3, 4)));
      }"
    `);
  });

  it('throws when a shelled function has default parameter values', () => {
    const addBias = tgpu.fn(
      [d.f32],
      d.f32,
    )((x, bias: number = 10) => {
      'use gpu';
      return x + d.f32(bias);
    });

    const main = tgpu.fn([], d.f32)(() => addBias(1));

    expect(() => tgpu.resolve([main])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn:main
      - fn:addBias: Parameter 'bias' has a default value, which is only supported in shellless functions.]
    `);
  });

  it('does not allow reassigning omitted parameters, just like passed ones', () => {
    function inc(a: number, b = 2) {
      'use gpu';
      // oxlint-disable-next-line typegpu/no-invalid-assignment -- this is a test
      b = b + 1;
      return a + b;
    }

    function omitted() {
      'use gpu';
      return inc(1);
    }

    function passed() {
      'use gpu';
      return inc(1, 5);
    }

    expect(() => tgpu.resolve([omitted])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn*:omitted
      - fn*:omitted()
      - fn*:inc(i32): 'b = b + 1' is invalid, because non-pointer arguments cannot be mutated.]
    `);
    expect(() => tgpu.resolve([passed])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn*:passed
      - fn*:passed()
      - fn*:inc(i32, i32): 'b = b + 1' is invalid, because non-pointer arguments cannot be mutated.]
    `);
  });

  it('does not allow mutating omitted non-scalar parameters, just like passed ones', () => {
    function scale(a: number, b = d.vec2f(1)) {
      'use gpu';
      // oxlint-disable-next-line typegpu/no-invalid-assignment -- this is a test
      b.x = 2;
      return a * b.x;
    }

    function omitted() {
      'use gpu';
      return scale(1);
    }

    function passed() {
      'use gpu';
      return scale(1, d.vec2f(3));
    }

    expect(() => tgpu.resolve([omitted])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn*:omitted
      - fn*:omitted()
      - fn*:scale(i32): 'b.x = 2' is invalid, because non-pointer arguments cannot be mutated.]
    `);
    expect(() => tgpu.resolve([passed])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn*:passed
      - fn*:passed()
      - fn*:scale(i32, vec2f): 'b.x = 2' is invalid, because non-pointer arguments cannot be mutated.]
    `);
  });

  it('declares omitted non-scalar parameters as immutable', () => {
    function scale(a: number, b = d.vec2f(1)) {
      'use gpu';
      return a * b.x;
    }

    function main() {
      'use gpu';
      return scale(1);
    }

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "fn scale(a: i32) -> f32 {
        let b = vec2f(1);
        return (f32(a) * b.x);
      }

      fn main() -> f32 {
        return scale(1i);
      }"
    `);
  });

  it('can be resolved directly if every parameter has a default value', () => {
    function foo(a: number = 1, b: boolean = true) {
      'use gpu';
      return b ? d.f32(a) : 0;
    }

    expect(tgpu.resolve([foo])).toMatchInlineSnapshot(`
      "fn foo() -> f32 {
        const a = 1;
        const b = true;
        return select(0f, f32(a), b);
      }"
    `);
  });

  it('can be resolved directly if every parameter defaults to undefined', () => {
    function foo(t: number | undefined = undefined) {
      'use gpu';
      if (t === undefined) {
        return 1;
      }
      return t;
    }

    expect(tgpu.resolve([foo])).toMatchInlineSnapshot(`
      "fn foo() -> i32 {
        return 1;
      }"
    `);
  });

  it('treats omitted optional parameters as comptime-known undefined', () => {
    function interpolate(t: number, period?: number) {
      'use gpu';
      if (period !== undefined) {
        return std.fract(t / period);
      }
      return std.saturate(t);
    }

    function main() {
      'use gpu';
      return interpolate(0.5) + interpolate(1.5, 2) + interpolate(2.5, undefined);
    }

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "fn interpolate(t: f32) -> f32 {
        return saturate(t);
      }

      fn interpolate_1(t: f32, period: i32) -> f32 {
        return fract((t / f32(period)));
      }

      fn main() -> f32 {
        return ((interpolate(0.5f) + interpolate_1(1.5f, 2i)) + interpolate(2.5f));
      }"
    `);
  });

  it('treats externals holding undefined like undefined', () => {
    // e.g. `undefined` renamed by obfuscation
    const nothing = undefined;

    function interpolate(t: number, period?: number) {
      'use gpu';
      if (period !== nothing) {
        return std.fract(t / period);
      }
      return std.saturate(t);
    }

    function main() {
      'use gpu';
      return interpolate(0.5) + interpolate(1.5, 2) + interpolate(2.5, nothing);
    }

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "fn interpolate(t: f32) -> f32 {
        return saturate(t);
      }

      fn interpolate_1(t: f32, period: i32) -> f32 {
        return fract((t / f32(period)));
      }

      fn main() -> f32 {
        return ((interpolate(0.5f) + interpolate_1(1.5f, 2i)) + interpolate(2.5f));
      }"
    `);
  });

  it('folds comparisons of runtime values against undefined', () => {
    function foo(a: number, b?: number) {
      'use gpu';
      if (a === undefined || b === undefined) {
        return a;
      }
      return a + b;
    }

    function main() {
      'use gpu';
      return foo(1) + foo(1, 2);
    }

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "fn foo(a: i32) -> i32 {
        return a;
      }

      fn foo_1(a: i32, b: i32) -> i32 {
        return (a + b);
      }

      fn main() -> i32 {
        return (foo(1i) + foo_1(1i, 2i));
      }"
    `);
  });

  it('throws when passing undefined to a destructured parameter', () => {
    function foo({ a }: { a: number }) {
      'use gpu';
      return a;
    }

    function main() {
      'use gpu';
      return foo(undefined as unknown as { a: number });
    }

    expect(() => tgpu.resolve([main])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn*:main
      - fn*:main(): Passed undefined as the #0 argument to foo(...), but only identifier parameters can be omitted.]
    `);
  });

  it('throws when a default value has no WGSL representation', () => {
    const config = { scale: 2 };

    function foo(x: number, c = config) {
      'use gpu';
      return x * c.scale;
    }

    function main() {
      'use gpu';
      return foo(1);
    }

    expect(() => tgpu.resolve([main])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn*:main
      - fn*:main()
      - fn*:foo(i32): Default value 'config' of parameter 'c' is invalid, cannot determine WGSL type of 'config'
      -----
      - Try using or defining a schema that matches your desired value the most, and wrap the value with it: 'c = Schema(config)'
      -----]
    `);
  });

  it('can omit parameter in the middle', () => {
    function foo(a: number, b: number = 2, c: number = 3) {
      'use gpu';
      return a + b + c;
    }

    function main() {
      'use gpu';
      return foo(1) + foo(1, undefined, 3) + foo(1, undefined, 6);
    }

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "fn foo(a: i32) -> i32 {
        const b = 2;
        const c = 3;
        return ((a + b) + c);
      }

      fn foo_1(a: i32, c: i32) -> i32 {
        const b = 2;
        return ((a + b) + c);
      }

      fn main() -> i32 {
        return ((foo(1i) + foo_1(1i, 3i)) + foo_1(1i, 6i));
      }"
    `);
  });

  it('binds a memory-backed default param value with `argument` origin', () => {
    const state = tgpu.privateVar(d.vec2f);

    function f(v = state.$) {
      'use gpu';
      CAPTURE(v);
    }

    const snippets = captureSnippets(f);
    expect(snippets[0]?.origin).toMatchInlineSnapshot(`"argument"`);
  });

  it('allows default parameters capturing', () => {
    const fn = (a = 3, b = CAPTURE(a)) => {
      'use gpu';
      return a + b;
    };

    const main = () => {
      'use gpu';
      return fn();
    };

    expect(captureSnippets(main).map(simplifyType)).toMatchInlineSnapshot(`
      [
        {
          "dataType": "i32",
          "origin": "argument",
          "possibleSideEffects": false,
          "value": "a",
        },
      ]
    `);
  });

  it('forbids mutating a memory-backed default param value, just like a passed argument', () => {
    const state = tgpu.privateVar(d.vec2f);

    function f(v = state.$) {
      'use gpu';
      // oxlint-disable-next-line typegpu/no-invalid-assignment -- this is a test
      v.x = 2;
      return v.x;
    }

    function passed() {
      'use gpu';
      return f(state.$);
    }

    function omitted() {
      'use gpu';
      return f();
    }

    expect(() => tgpu.resolve([passed])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn*:passed
      - fn*:passed()
      - fn*:f(vec2f): 'v.x = 2' is invalid, because non-pointer arguments cannot be mutated.]
    `);
    expect(() => tgpu.resolve([omitted])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn*:omitted
      - fn*:omitted()
      - fn*:f(): 'v.x = 2' is invalid, because non-pointer arguments cannot be mutated.]
    `);
  });

  it('can call function as the default param value', () => {
    function getFive() {
      'use gpu';
      return d.i32(5);
    }

    function f(v = getFive()) {
      'use gpu';
      return CAPTURE(v);
    }

    const snippets = captureSnippets(f);
    expect(tgpu.resolve([f])).toMatchInlineSnapshot(`
      "fn getFive() -> i32 {
        return 5i;
      }

      fn f() -> i32 {
        let v = getFive();
        return v;
      }"
    `);
    expect(snippets[0]?.origin).toMatchInlineSnapshot(`"argument"`);
  });

  it('allows d.ref as optional type', () => {
    function divide(dividend: number, divisor: number, remainder: d.ref<number> = d.ref(0)) {
      'use gpu';
      remainder.$ = dividend % divisor;
      return dividend / divisor;
    }

    function main() {
      'use gpu';
      const d1 = divide(10, 3);

      const r1 = d.ref(0);
      const d2 = divide(10, 3, r1);
    }

    expect(tgpu.resolve([main])).toMatchInlineSnapshot(`
      "fn divide(dividend: i32, divisor: i32) -> f32 {
        var remainder = 0;
        remainder = (dividend % divisor);
        return (f32(dividend) / f32(divisor));
      }

      fn divide_1(dividend: i32, divisor: i32, remainder: ptr<function, i32>) -> f32 {
        (*remainder) = (dividend % divisor);
        return (f32(dividend) / f32(divisor));
      }

      fn main() {
        let d1 = divide(10i, 3i);
        var r1 = 0;
        let d2 = divide_1(10i, 3i, (&r1));
      }"
    `);
  });

  it('errors when a texture is assigned to a default param value', ({ root }) => {
    const myTexture = root
      .createTexture({ size: [1, 1], format: 'r8unorm' })
      .$usage('sampled')
      .createView();

    const fn = (tex = myTexture) => {
      'use gpu';
      return std.textureLoad(tex.$, d.vec2i(), 0);
    };

    expect(() => tgpu.resolve([fn])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn*:fn
      - fn*:fn(): Default value 'myTexture' of parameter 'tex' is invalid, cannot determine WGSL type of 'myTexture'
      -----
      - Try using or defining a schema that matches your desired value the most, and wrap the value with it: 'tex = Schema(myTexture)'
      -----]
    `);
  });

  it('throws an error when a side-effectful call would have been omitted from the parameter list', () => {
    const counter = tgpu.privateVar(d.i32);

    function bump() {
      'use gpu';
      counter.$ += 1;
    }

    function f(value: void = undefined) {
      'use gpu';
      return 7;
    }

    function main() {
      'use gpu';
      return f(bump());
    }

    expect(() => tgpu.resolve([main])).toThrowErrorMatchingInlineSnapshot(`
      [Error: Resolution of the following tree failed:
      - <root>
      - fn*:main
      - fn*:main(): Cannot pass 'bump()' as a parameter, it would be omitted, and it might contain side effects.]
    `);
  });
});
