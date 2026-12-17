import { expect } from 'vitest';
import { d, std, tgpu } from 'typegpu';
import { it } from 'typegpu-testing-utility';

it('discards a fragment with a statement even through an alias', () => {
  const drop = std.discard;
  const cut = tgpu.fn([d.f32])((alpha) => {
    'use gpu';
    if (alpha < 0.1) drop();
  });
  const code = tgpu.resolve([cut]);
  expect(code).toContain('discard;');
  expect(code).not.toContain('discard(');
});

it('derives texture result types from the sampled component, depth and storage format', () => {
  const load = tgpu.fn(
    [d.texture2d(d.i32), d.vec2i],
    d.vec4i,
  )((tex, xy) => {
    'use gpu';
    return std.textureLoad(tex, xy, 0);
  });
  const depth = tgpu.fn(
    [d.textureDepth2d(), d.vec2i],
    d.f32,
  )((tex, xy) => {
    'use gpu';
    return std.textureLoad(tex, xy, 0);
  });
  const storage = tgpu.fn(
    [d.textureStorage2d('r32uint', 'read-only'), d.vec2i],
    d.vec4u,
  )((tex, xy) => {
    'use gpu';
    return std.textureLoad(tex, xy);
  });
  const code = tgpu.resolve([load, depth, storage]);
  expect(code.match(/return textureLoad\(/g)).toHaveLength(3);
});

it('preserves the storage pointer and the signedness of an atomic operation', () => {
  const layout = tgpu.bindGroupLayout({ counter: { storage: d.atomic(d.u32), access: 'mutable' } });
  const bump = tgpu.fn(
    [],
    d.u32,
  )(() => {
    'use gpu';
    return std.atomicAdd(layout.$.counter, 1);
  });
  expect(tgpu.resolve([bump])).toContain('return atomicAdd(&counter, 1u);');
});

it('keeps the viewed struct reachable through the builtin result pointer', () => {
  const Header = d.struct({ tag: d.u32 });
  const layout = tgpu.bindGroupLayout({ packet: { storage: d.buffer(32) } });
  const view = tgpu.fn([])(() => {
    'use gpu';
    std.bufferView(Header, layout.$.packet, 0);
  });
  const code = tgpu.resolve([view]);
  expect(code).toContain('struct Header');
  expect(code).toContain('bufferView<Header>(&packet, 0u)');
});

it('writes through the elements of a named array view in a for-of loop', ({ root }) => {
  const packet = root.createMutable(d.buffer(64));
  const update = tgpu.fn([])(() => {
    'use gpu';
    const points = std.bufferArrayView(d.arrayOf(d.vec2f), packet.$, 0, 64);
    for (const point of points) {
      point.x += 1;
    }
  });
  const code = tgpu.resolve([update]);
  expect(code).toContain('arrayLength(points)');
  expect(code).toContain('let point = &(*points)[i];');
  expect(code).toContain('(*point).x += 1f;');
});

it('accepts a prefix of a buffer while preserving its address space and access', ({ root }) => {
  const packet = root.createMutable(d.buffer(64));
  const read = (size: number) =>
    tgpu.fn(
      [d.ptrStorage(d.buffer(size), 'read-write')],
      d.u32,
    )((ptr) => {
      'use gpu';
      return std.bufferLength(ptr);
    });
  const shader = (size: number) => {
    const prefix = read(size);
    return tgpu.fn(
      [],
      d.u32,
    )(() => {
      'use gpu';
      return prefix(d.ref(packet.$));
    });
  };
  expect(tgpu.resolve([shader(32)])).toContain('bufferLength(');
  expect(() => tgpu.resolve([shader(128)])).toThrow(/buffer<64>.*buffer<128>/);
});

it('reflects a computed pointer and a copied argument through their public schemas', ({ root }) => {
  const packet = root.createMutable(d.buffer(64));
  const types: unknown[] = [];
  const capture = tgpu.comptime((value: unknown) => {
    types.push(value);
  });
  const inspect = tgpu.fn([d.vec2f])((value) => {
    'use gpu';
    capture(std.typeOf(std.bufferView(d.vec4f, packet.$, 0)));
    capture(std.typeOf(std.copy(value)));
    capture(std.isKnownAtComptime(std.copy(value)));
  });
  tgpu.resolve([inspect]);
  expect(types).toMatchObject([
    { type: 'ptr', inner: d.vec4f, addressSpace: 'storage', access: 'read-write' },
    d.vec2f,
    false,
  ]);
});

it('evaluates matrix and angle producers once in source order', () => {
  const produceMatrix = tgpu.fn([], d.mat4x4f)(() => d.mat4x4f());
  const produceAngle = tgpu.fn([], d.f32)(() => 0.1);
  const main = tgpu.fn([], d.mat4x4f)(() => std.rotateX4(produceMatrix(), produceAngle()));
  const code = tgpu.resolve([main]);
  expect(code).toContain('(produceMatrix(), produceAngle())');
  expect(code.match(/produceAngle\(\)/g)).toHaveLength(2);
});

it('keeps an effectful producer when lowering the length of a fixed array', () => {
  const Data = d.arrayOf(d.f32, 2);
  const produce = tgpu.fn([], Data)(() => Data());
  const main = tgpu.fn([], d.i32)(() => std.arrayLength(produce()));
  const code = tgpu.resolve([main]);
  expect(code).toContain('(produce())');
  expect(code).toContain('return 2i;');
});
