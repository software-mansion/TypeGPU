import { expect } from 'vitest';
import { d, std, tgpu } from 'typegpu';
import { it } from 'typegpu-testing-utility';

it('converts the component of a vector before a matrix product', () => {
  const scale = tgpu.fn(
    [d.mat2x2f, d.i32],
    d.vec2f,
  )((m, x) => {
    'use gpu';
    return std.mul(m, d.vec2f(x, d.f32(2)));
  });
  expect(tgpu.resolve([scale])).toContain('return m * vec2f(f32(x), 2f);');
});

it('rejects a matrix product with a mismatched vector width', () => {
  const bad = tgpu.fn(
    [d.mat2x2f, d.vec3f],
    d.vec2f,
  )((m, v) => {
    'use gpu';
    return std.mul(m, v as unknown as d.v2f);
  });
  expect(() => tgpu.resolve([bad])).toThrow(/dimension mismatch/);
});

it('converts literal arguments before folding a call', () => {
  const max = tgpu.fn(
    [],
    d.u32,
  )(() => {
    'use gpu';
    return std.max(d.u32(1), std.neg(1));
  });
  expect(tgpu.resolve([max])).toContain('return 4294967295u;');
});

it('matches struct members by name and converts values in destination order', () => {
  const Source = d.struct({ x: d.i32, y: d.f32 });
  const Target = d.struct({ y: d.f32, x: d.f32 });
  const reorder = tgpu.fn(
    [Source],
    Target,
  )((p) => {
    'use gpu';
    return p;
  });
  expect(tgpu.resolve([reorder])).toContain('return Target(p.y, f32(p.x));');
});

it('rejects invalid arities before folding or choosing an overload', () => {
  const extra = tgpu.fn(
    [],
    d.f32,
  )(() => {
    'use gpu';
    // @ts-expect-error Untyped callers can pass extra literal arguments.
    return std.length(3, 3);
  });
  const missing = tgpu.fn(
    [d.f32],
    d.f32,
  )((a) => {
    'use gpu';
    // @ts-expect-error An incomplete call used to reach WGSL.
    return std.clamp(a);
  });
  const empty = tgpu.fn(
    [],
    d.f32,
  )(() => {
    'use gpu';
    // @ts-expect-error A variadic reduction needs at least one argument.
    return std.max();
  });
  expect(() => tgpu.resolve([extra])).toThrow('length expects 1 argument, got 2');
  expect(() => tgpu.resolve([missing])).toThrow('clamp expects 3 arguments, got 1');
  expect(() => tgpu.resolve([empty])).toThrow('max expects at least 1 argument');
});

it('accepts a buffer parameter only when the backing memory is large enough', ({ root }) => {
  const packet = root.createMutable(d.buffer(64));
  const smaller = tgpu.fn(
    [d.ptrStorage(d.buffer(32), 'read-write')],
    d.u32,
  )(() => {
    'use gpu';
    return 1;
  });
  const larger = tgpu.fn(
    [d.ptrStorage(d.buffer(128), 'read-write')],
    d.u32,
  )(() => {
    'use gpu';
    return 2;
  });
  const fit = tgpu.fn([], d.u32)(() => smaller(d.ref(packet.$)));
  const overflow = tgpu.fn([], d.u32)(() => larger(d.ref(packet.$)));
  expect(tgpu.resolve([fit])).toContain('smaller(&packet)');
  expect(() => tgpu.resolve([overflow])).toThrow(/buffer<64>.*buffer<128>/);
});

it('casts numeric operands before comparing and shifting', () => {
  const compare = tgpu.fn([d.i32, d.f32], d.bool)((a, b) => a < b);
  const shift = tgpu.fn([d.i32, d.f32], d.i32)((a, b) => a << b);
  const splat = tgpu.fn([d.vec3i, d.f32], d.vec3i)((a, b) => std.bitShiftRight(a, b));
  expect(tgpu.resolve([compare])).toContain('return f32(a) < b;');
  expect(tgpu.resolve([shift])).toContain('return a << u32(b);');
  expect(tgpu.resolve([splat])).toContain('return a >> vec3u(u32(b));');
});

it('converts an integer subvector when constructing a float vector', () => {
  const assemble = tgpu.fn([d.vec2i, d.f32], d.vec3f)((xy, z) => d.vec3f(xy, z));
  expect(tgpu.resolve([assemble])).toContain('return vec3f(vec2f(xy), z);');
});

it('evaluates the index of an unsigned shift assignment once', () => {
  const index = tgpu.fn([], d.u32)(() => 0);
  const shift = tgpu.fn(
    [],
    d.vec2u,
  )(() => {
    'use gpu';
    let v = d.vec2u(64, 128);
    v[index() as 0 | 1] >>>= 1;
    return v;
  });
  const shader = tgpu.resolve([shift]);
  expect(shader.match(/v\[index\(\)\]/g)).toHaveLength(1);
  expect(shader).toContain('v[index()] >>= 1u;');
});

it('materializes a named angle at f32 precision before the rotation uses it', () => {
  const turn = tgpu.fn(
    [d.mat4x4f],
    d.mat4x4f,
  )((m) => {
    'use gpu';
    const angle = 16777217;
    return std.rotateZ4(m, angle);
  });
  const shader = tgpu.resolve([turn]);
  expect(shader).toContain('sin(f32(angle))');
  expect(shader).toContain('cos(f32(angle))');
});

it('evaluates a side-effecting signed shift index exactly once', () => {
  const count = tgpu.privateVar(d.i32);
  const next = tgpu.fn(
    [],
    d.i32,
  )(() => {
    'use gpu';
    count.$ += 1;
    return count.$;
  });
  const shift = tgpu.fn(
    [],
    d.i32,
  )(() => {
    'use gpu';
    let v = d.vec2i(-32, -64);
    v[next() as 0 | 1] >>= 4;
    return v.y;
  });
  const shader = tgpu.resolve([shift]);
  expect(shader.match(/v\[next\(\)\]/g)).toHaveLength(1);
  expect(shader).toContain('v[next()] >>= 4u;');
});

it('preserves ownership of a vector copy without a redundant constructor', () => {
  const replace = tgpu.fn(
    [d.vec4u],
    d.u32,
  )((arg) => {
    'use gpu';
    const local = d.vec4u(arg);
    local.x = 2;
    return local.x + arg.x;
  });
  const shader = tgpu.resolve([replace]);
  expect(shader).toContain('var local = arg;');
  expect(shader).toContain('local.x = 2u;');
});

it('defaults a mutable negative literal to i32 and converts vector components', () => {
  const make = tgpu.fn(
    [d.f32],
    d.vec3i,
  )((input) => {
    'use gpu';
    let x = -1;
    x += 2;
    return d.vec3i(x, input, 3);
  });
  const shader = tgpu.resolve([make]);
  expect(shader).toMatch(/var x = -1i?;/);
  expect(shader).toContain('vec3i(x, i32(input), 3i)');
});
