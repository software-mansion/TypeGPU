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
