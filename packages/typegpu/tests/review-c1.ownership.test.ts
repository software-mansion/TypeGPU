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

it('F12 a member of a deep copy cannot alias the original member', () => {
  const Item = d.struct({ v: d.vec2f });
  const source = tgpu.privateVar(Item);
  const main = () => {
    'use gpu';
    const v = std.copy(source.$).v;
    v.x = 7;
    return source.$.v.x;
  };
  expect(tgpu.resolve([main])).not.toMatch(/&\s*source\.v/);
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
