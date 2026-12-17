import { describe, expect, it } from 'vitest';
import { tgpu, d, std, unstable_linker } from 'typegpu';
import { compileToJs } from 'typegpu/cpu';
import {
  compileJs,
  jsTarget,
  FlattenState,
  lowerRaw,
  jsRuntime,
  wgsir as ir,
} from 'typegpu/~internal';
import { parseWgsl } from '../../src/wgsir/parse.ts';
import { mulberry32 } from './wgsir/random.ts';

function shader(source: string) {
  return compileJs(parseWgsl(source)).functions.main!;
}

describe('JavaScript target', () => {
  it('uses the JS target through resolve and the opt-in CPU entry', () => {
    const increment = tgpu.fn(
      [d.u32],
      d.u32,
    )((value) => {
      'use gpu';
      return value + 1;
    });
    const fn = compileToJs(increment);
    const code = tgpu.resolve([increment], { unstable_target: jsTarget });
    expect(code).toContain('function increment(');
    for (const n of [0, 1, 41, 12345]) {
      expect(fn(n)).toEqual(increment(n));
      expect(fn(n)).toEqual(tgpu['~unstable'].simulate(() => increment(n)).value);
    }
    expect(fn(0xffffffff)).toBe(0);
  });

  it('executes nested shell-less calls and emits a single linked helper', () => {
    const dot2 = (a: d.v2f) => {
      'use gpu';
      return std.dot(a, a);
    };
    const foo = () => {
      'use gpu';
      return dot2(d.vec2f(1, 2)) + dot2(d.vec2f(3, 4));
    };
    const main = tgpu.fn([], d.f32)(() => foo());
    const js = compileToJs(main);
    expect(js()).toEqual(main());
    expect(js()).toEqual(tgpu['~unstable'].simulate(main).value);
    const linker = unstable_linker({ unstable_target: jsTarget });
    linker.describe([main]);
    const { code } = linker.output([main]);
    expect(code.match(/function dot2/g)).toHaveLength(1);
    // oxlint-disable-next-line typescript/no-implied-eval -- execute the emitted JavaScript to check its result
    expect(new Function('$', code + ';return main()')(jsRuntime)).toBe(30);
  });

  it('accepts a TypeGPU ref as an external pointer argument', () => {
    const addOnes = tgpu.fn([d.ptrStorage(d.vec3f, 'read-write')])((ptr) => {
      ptr.$.x += 1;
      ptr.$.y += 1;
      ptr.$.z += 1;
    });
    const direct = d.ref(d.vec3f(1, 2, 3));
    const actual = d.ref(d.vec3f(1, 2, 3));
    const simulated = d.ref(d.vec3f(1, 2, 3));
    addOnes(direct);
    tgpu['~unstable'].simulate(() => addOnes(simulated));
    compileToJs(addOnes)(actual);
    expect(actual.$).toEqual(direct.$);
    expect(actual.$).toEqual(simulated.$);
  });

  it('accepts TypeGPU stage functions and wraps a single fragment output', () => {
    const frag = tgpu.fragmentFn({ in: { uv: d.vec2f }, out: d.vec4f })(({ uv }) =>
      d.vec4f(uv, 0, 1),
    );
    expect(compileToJs(frag)({ uv: d.vec2f(2, 3) })).toEqual({ value: d.vec4f(2, 3, 0, 1) });
  });

  it('rounds each f32 operation, wraps integer products and shifts unsigned values', () => {
    const cancel = tgpu.fn(
      [d.f32],
      d.f32,
    )((x) => {
      'use gpu';
      return x + 1 - x;
    });
    expect(cancel(2 ** 24)).toBe(1);
    expect(compileToJs(cancel)(2 ** 24)).toBe(0);
    const mul = shader('fn main(x:u32) -> u32 { return (x * x) >> 1u; }');
    expect(mul(0xfffffffd)).toBe(4);
    expect(mul(65535)).toBe(2147418112);
    expect(shader('fn main(x:i32) -> i32 { var y = x; y++; return y; }')(2147483647)).toBe(
      -2147483648,
    );
  });

  it('uses the integer and floating point builtin result types', () => {
    expect(shader('fn main(x:u32) -> u32 { return dot(vec2u(x), vec2u(x)); }')(0xffffffff)).toBe(2);
    expect(shader('fn main(x:i32) -> i32 { return extractBits(x, 1u, 3u); }')(12)).toBe(-2);
    expect(shader('fn main(x: f32) -> u32 { return u32(x); }')(-12)).toBe(0);
    expect(shader('fn main(x: vec2f) -> vec2f { return round(x); }')(d.vec2f(2.5, 3.5))).toEqual(
      d.vec2f(2, 4),
    );
    expect(shader('fn main(x: f32) -> f32 { return modf(x).fract; }')(1.25)).toBe(0.25);
    expect(shader('fn main(x: f32) -> i32 { return frexp(x).exp; }')(8)).toBe(4);
  });

  it('copies nested arrays and structs, including before later arguments mutate globals', () => {
    const f = shader(`
      struct Item { v: vec2f }
      var<private> data: array<Item, 2>;
      fn change() -> f32 { data[0].v.x = 9; return 2; }
      fn read(a: array<Item,2>, x: f32) -> vec2f { return a[0].v + x; }
      fn main() -> vec2f {
        data[0] = Item(vec2f(3, 5));
        var b = data;
        b[0].v.y = 11;
        return read(data, change()).yx;
      }`);
    expect(f()).toEqual(d.vec2f(7, 5));
  });

  it('uses column-major products and copies matrix inputs', () => {
    const mul = tgpu.fn(
      [d.mat2x2f, d.vec2f],
      d.vec2f,
    )((m, v) => {
      'use gpu';
      return std.mul(m, v);
    });
    const m = d.mat2x2f(1, 2, 3, 4);
    const v = d.vec2f(5, 6);
    expect(compileToJs(mul)(m, v)).toEqual(mul(m, v));
    expect(compileToJs(mul)(m, v)).toEqual(tgpu['~unstable'].simulate(() => mul(m, v)).value);
    expect(
      shader('fn main(m: mat2x2f) -> vec2f { var b = m; b[1].x = 0; return m[1]; }')(m),
    ).toEqual(d.vec2f(3, 4));
    expect(shader('fn main() -> vec3f { return mat2x3f(1,2,3,4,5,6) * vec2f(2,1); }')()).toEqual(
      d.vec3f(6, 9, 12),
    );
  });

  it('short circuits boolean operators and eagerly evaluates select operands', () => {
    const f = shader(`
      var<private> x: i32;
      fn stepper() -> i32 { x++; return x; }
      fn main(b: bool) -> i32 {
        x = 0;
        if (b && stepper() == 1) { x++; }
        let v = select(stepper(), stepper(), b);
        return x * 10 + v;
      }`);
    expect(f(false)).toBe(21);
    expect(f(true)).toBe(44);
  });

  it('captures pointer indices once, including across nested calls', () => {
    const f = shader(`
      fn add(p:ptr<function,i32>) { *p += 7; }
      fn forwardValue(p:ptr<function,i32>) { add(p); }
      fn main() -> i32 {
        var a = array(1, 2); var i = 0;
        let p = &a[i]; i++;
        forwardValue(p); add(&a[i]);
        return a[0] * 10 + a[1];
      }`);
    expect(f()).toBe(89);
  });

  it('runs continuing on continue, shares its locals and exits switch cases', () => {
    const f = shader(`
      fn main() -> i32 {
        var i = 0; var sum = 0;
        loop {
          let inc = 1;
          switch i {
            case 1: { continue; }
            case 2, 3: { sum += 2; }
            default: { sum++; }
          }
          continuing { i += inc; break if i == 4; }
        }
        for (var k = 0; k < 2; k++) { sum++; }
        while sum < 9 { sum++; }
        return sum;
      }`);
    expect(f()).toBe(9);
  });

  it('maps entry IO to independent objects including early returns', () => {
    const f = shader(`
      struct Output { @builtin(position) pos: vec4f, @location(0) uv: vec2f }
      @vertex fn main(@builtin(vertex_index) vi:u32) -> Output {
        if vi > 0 { return Output(vec4f(1), vec2f(2)); }
        return Output(vec4f(0), vec2f(1));
      }`);
    const first = f({ vi: 1 });
    expect(f({ vi: 0 })).toEqual({ pos: d.vec4f(), uv: d.vec2f(1) });
    expect(first).toEqual({ pos: d.vec4f(1), uv: d.vec2f(2) });
  });

  it('zero-initializes a returned output struct without constructor arguments', () => {
    const f = shader(`
      struct Output { @builtin(position) pos: vec4f, @location(0) uv: vec2f }
      @vertex fn main() -> Output { return Output(); }
    `);
    expect(f({})).toEqual({ pos: d.vec4f(), uv: d.vec2f() });
  });

  it('discards a fragment even from a nested function', () => {
    const f = shader(`
      fn clip(x: f32) { if x < 0 { discard; } }
      @fragment fn main(@location(0) x: f32) -> @location(0) vec4f { clip(x); return vec4f(x); }
    `);
    expect(f({ x: -1 })).toBeUndefined();
    expect(f({ x: 1 })).toEqual({ value: d.vec4f(1) });
  });

  it('reads uniforms and updates the caller’s storage', () => {
    const buffers = { scale: 3, values: [1, 2, 3] };
    const { functions } = compileJs(
      parseWgsl(`
      @group(0) @binding(0) var<uniform> scale:f32;
      @group(0) @binding(1) var<storage,read_write> values:array<f32>;
      @compute @workgroup_size(1) fn main(@builtin(global_invocation_id) id:vec3u) {
        values[id.x] *= scale;
      }`),
      { buffers },
    );
    functions.main!({ id: d.vec3u(1, 0, 0) });
    expect(buffers.values).toEqual([1, 6, 3]);
  });

  it('requires explicit parser opt-in for raw WGSL', () => {
    const raw = tgpu.fn([d.f32], d.f32)`(x: f32) -> f32 { return x * x; }`;
    expect(() => compileToJs(raw)).toThrow(/lowerRaw/);
    expect(compileToJs(raw, { lowerRaw })(4)).toBe(16);
  });

  it('links the original identities, reuses names and rolls back failures', () => {
    const module = parseWgsl(`
      fn bump(p: ptr<function,i32>) { *p += 1; }
      fn a() -> i32 { var x = 1; bump(&x); return x; }
      fn b() -> i32 { var x = 5; bump(&x); return x; }
    `);
    const state = new FlattenState();
    const [bump, a, b] = module.roots;
    const run = (root: ir.RootNode) => jsTarget.flatten({ ...module, roots: [root] }, state);
    expect(() =>
      jsTarget.flatten(parseWgsl('fn a(x:f32) -> f32 { return dpdx(x); }'), state),
    ).toThrow(/dpdx/);
    const first = run(a!);
    expect(first.declarations[0]!.node).toBe(bump);
    const second = run(b!);
    expect(second.declarations).toHaveLength(1);
    expect(second.declarations[0]!.deps[0]).toBe(bump);
    expect(run(a!).code).toBe('');
    // oxlint-disable-next-line typescript/no-implied-eval -- execute the emitted JavaScript to check its result
    expect(new Function('$', first.code + second.code + 'return a()+b();')(jsRuntime)).toBe(8);
  });

  it.each([
    ['var s: sampler;', /samplers/],
    ['var t: texture_2d<f32>;', /textures/],
    ['var<workgroup> counter:atomic<u32>;', /atomics/],
  ] as const)('rejects %s', (source, error) => {
    expect(() => compileJs(parseWgsl(source))).toThrow(error);
  });

  it('compares seeded arithmetic programs against direct calls and simulation', () => {
    const random = mulberry32(42);
    for (let i = 0; i < 100; i++) {
      const ops = Array.from({ length: 6 }, () => Math.floor(random() * 4));
      const f = tgpu.fn(
        [d.f32],
        d.f32,
      )((x) => {
        'use gpu';
        let y = x;
        for (const op of tgpu.unroll(ops)) {
          if (op === 0) y = std.sin(y);
          else if (op === 1) y = y * 0.75;
          else if (op === 2) y = std.abs(y - 0.5);
          else y = std.clamp(y + 0.125, -1, 1);
        }
        return y;
      });
      const js = compileToJs(f);
      for (let j = 0; j < 10; j++) {
        const input = random() * 4 - 2;
        const actual = js(input);
        expect(actual).toBeCloseTo(f(input), 5);
        expect(actual).toBeCloseTo(tgpu['~unstable'].simulate(() => f(input)).value, 5);
      }
    }
  });
});
