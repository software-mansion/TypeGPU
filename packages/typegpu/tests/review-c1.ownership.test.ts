import { expect } from 'vitest';
import { d, std, tgpu } from 'typegpu';
import { it } from 'typegpu-testing-utility';

it('F09 allows an explicit copy of an argument in a typed return', () => {
  const clone = tgpu.fn(
    [d.vec2f],
    d.vec2f,
  )((x) => {
    'use gpu';
    return std.copy(x);
  });
  expect(tgpu.resolve([clone])).toMatch(/-> vec2f/);
});

it('F10 rejects returning a global reference through an implicit pointer', () => {
  const source = tgpu.privateVar(d.struct({ v: d.vec2f }));
  const read = () => {
    'use gpu';
    const alias = source.$;
    return alias.v;
  };
  expect(() => tgpu.resolve([read])).toThrow(/cannot return references/i);
});

it('F11 keeps ownership of a copy selected by a known condition', () => {
  const source = tgpu.privateVar(d.vec2f);
  const choose = tgpu.slot(true);
  const main = () => {
    'use gpu';
    const v = choose.$ ? std.copy(source.$) : d.vec2f();
    v.x = 2;
    return source.$.x;
  };
  expect(tgpu.resolve([main])).toMatch(/var v\s*=\s*source;/);
});

// Inherited from the string generator. Rebinding requires separate storage for live aliases.
it.fails('F12 keeps a live alias on the old object across whole-variable reassignment', () => {
  const main = () => {
    'use gpu';
    let current = d.vec2f(1);
    const original = current;
    current = d.vec2f(2);
    return original.x;
  };
  expect(main()).toBe(1);
  expect(tgpu.resolve([main])).not.toMatch(
    /original\s*=\s*\(?&current\)?;[\s\S]*current\s*=\s*vec2f/,
  );
});

it('F13 aliases a pointer parameter without taking the address of a pointer', () => {
  const write = (p: d.ref<d.v2f>) => {
    'use gpu';
    const alias = p;
    alias.x = 2;
  };
  const main = () => {
    'use gpu';
    const v = d.ref(d.vec2f());
    write(v);
    return v.x;
  };
  expect(tgpu.resolve([main])).not.toMatch(/&\s*p\b/);
});

it('F14 destructures a multi-component vector swizzle', () => {
  const read = ({ xy }: d.v4f) => {
    'use gpu';
    return xy.x;
  };
  const main = () => {
    'use gpu';
    return read(d.vec4f(1));
  };
  expect(tgpu.resolve([main])).toContain('-> f32');
});

it('F15 lowers floating point increments without WGSL integer-only ++', () => {
  const counter = tgpu.privateVar(d.f32);
  const main = () => {
    'use gpu';
    counter.$++;
  };
  const code = tgpu.resolve([main]);
  expect(code).toContain('counter');
  expect(code).not.toContain('++');
});

it('F16 lowers a multi-component write without assigning to a WGSL swizzle', () => {
  const main = () => {
    'use gpu';
    const v = d.vec3f();
    v.xy = d.vec2f(2);
    return v.x;
  };
  expect(tgpu.resolve([main])).not.toMatch(/\.xy\s*=/);
});

it('F39 destructures a struct through a pointer parameter', () => {
  const Pair = d.struct({ a: d.i32, b: d.i32 });
  const first = tgpu.fn(
    [d.ptrFn(Pair)],
    d.i32,
  )(({ a }) => {
    'use gpu';
    return a;
  });
  expect(tgpu.resolve([first])).toMatch(/\*\w+\)\.a/);
});

it('F40 rejects a second binding of a stored ref instead of emitting a pointer to a pointer', () => {
  const main = () => {
    'use gpu';
    const x = d.ref(1);
    const y = x;
    y.$ = 2;
    return x.$;
  };
  expect(() => tgpu.resolve([main])).toThrow(/ref|pointer/i);
});

it('F43 rejects destructuring a component beyond the input vector width', () => {
  const read = tgpu.fn(
    [d.vec2f],
    d.f32,
  )(
    // @ts-expect-error Exercise runtime validation for untyped callers.
    ({ z }) => {
      'use gpu';
      return z;
    },
  );
  expect(() => tgpu.resolve([read])).toThrow(/destructure|component|swizzle|property/i);
});

it('F48 rejects returning the address of a function-local vector', () => {
  const main = () => {
    'use gpu';
    const value = d.vec2f();
    return d.ref(value);
  };
  expect(() => tgpu.resolve([main])).toThrow(/return.*ref|pointer/i);
});
