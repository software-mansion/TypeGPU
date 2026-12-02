import { describe, expect, it } from 'vitest';
import { d } from 'typegpu';
import * as wgsir from '#wgsir';
import { abstruct } from '../src/data/struct.ts';

describe('schema IR nodes', () => {
  it('attaches nodes to scalars, vectors and matrices', () => {
    expect(wgsir.nodeOf(d.f32)).toBe(wgsir.f32);
    expect(wgsir.nodeOf(d.abstractInt)).toBe(wgsir.abstractInt);
    expect(wgsir.nodeOf(d.vec3u)).toStrictEqual([wgsir.vec3Kind, wgsir.u32]);
    expect(wgsir.nodeOf(d.vec4b)).toStrictEqual([wgsir.vec4Kind, wgsir.bool]);
    expect(wgsir.nodeOf(d.mat2x2f)).toStrictEqual([wgsir.mat2x2Kind, wgsir.f32]);
    expect(wgsir.nodeOf(d.mat3x3f)).toStrictEqual([wgsir.mat3x3Kind, wgsir.f32]);
    expect(wgsir.nodeOf(d.mat4x4f)).toStrictEqual([wgsir.mat4x4Kind, wgsir.f32]);
  });

  it('attaches nodes to structs and arrays, capturing the struct name', () => {
    const Boid = d.struct({
      pos: d.vec3f,
      vel: d.align(16, d.vec3f),
      flags: d.arrayOf(d.u32, 4),
    });
    const Boids = d.arrayOf(Boid, 0);

    const boidsNode = wgsir.nodeOf(Boids);
    expect(boidsNode).toStrictEqual([
      wgsir.arrayKind,
      [
        wgsir.structKind,
        'Boid',
        [
          ['pos', [wgsir.vec3Kind, wgsir.f32], []],
          ['vel', [wgsir.vec3Kind, wgsir.f32], [[wgsir.alignKind, 16]]],
          ['flags', [wgsir.arrayKind, wgsir.u32, 4], []],
        ],
      ],
      0,
    ]);
    // Cached, so passes can rely on node identity
    expect(wgsir.nodeOf(Boids)).toBe(boidsNode);
    expect(wgsir.nodeOf(Boid)).toBe((boidsNode as wgsir.ArrayTypeNode)[1]);
  });

  it('attaches nodes to loose schemas, using their WGSL counterparts', () => {
    const Vertex = d.unstruct({ uv: d.unorm16x2, color: d.unorm8x4 });

    expect(wgsir.nodeOf(Vertex)).toStrictEqual([
      wgsir.structKind,
      'Vertex',
      [
        ['uv', [wgsir.vec2Kind, wgsir.f32], []],
        ['color', [wgsir.vec4Kind, wgsir.f32], []],
      ],
    ]);
    expect(wgsir.nodeOf(d.disarrayOf(d.snorm16x4, 3))).toStrictEqual([
      wgsir.arrayKind,
      [wgsir.vec4Kind, wgsir.f32],
      3,
    ]);
  });

  it('attaches nodes to atomics, pointers and attributes', () => {
    expect(wgsir.nodeOf(d.atomic(d.u32))).toStrictEqual([wgsir.atomicKind, wgsir.u32]);
    expect(wgsir.nodeOf(d.ptrStorage(d.f32, 'read-write'))).toStrictEqual([
      wgsir.ptrKind,
      'storage',
      wgsir.f32,
      'read_write',
    ]);
  });

  it('references struct nodes directly from members typed as structs', () => {
    const Inner = d.struct({ value: d.f32 });
    const Outer = d.struct({ a: Inner, b: d.arrayOf(Inner, 2) });

    const innerNode = wgsir.nodeOf(Inner);
    const [, nameHint, members] = wgsir.nodeOf(Outer) as wgsir.StructTypeNode;
    expect(nameHint).toBe('Outer');
    expect(members[0]?.[1]).toBe(innerNode);
    expect((members[1]?.[1] as wgsir.ArrayTypeNode)[1]).toBe(innerNode);
  });

  it('attaches attributes to struct members instead of types', () => {
    // Decorated schemas have the node of their inner type
    expect(wgsir.nodeOf(d.location(1, d.u32))).toBe(wgsir.u32);
    expect(wgsir.nodeOf(d.builtin.position)).toStrictEqual([wgsir.vec4Kind, wgsir.f32]);

    const Out = d.struct({
      pos: d.invariant(d.builtin.position),
      id: d.interpolate('flat, either', d.location(1, d.u32)),
    });

    expect(wgsir.nodeOf(Out)).toStrictEqual([
      wgsir.structKind,
      'Out',
      [
        // The outermost decorator comes first
        ['pos', [wgsir.vec4Kind, wgsir.f32], [wgsir.invariant, [wgsir.builtinKind, 'position']]],
        [
          'id',
          wgsir.u32,
          [
            [wgsir.interpolateKind, 'flat', 'either'],
            [wgsir.locationKind, 1],
          ],
        ],
      ],
    ]);
  });

  it('attaches nodes to textures and samplers', () => {
    expect(wgsir.nodeOf(d.texture2dArray(d.i32))).toStrictEqual([
      wgsir.texture2dArrayKind,
      wgsir.i32,
    ]);
    expect(wgsir.nodeOf(d.textureMultisampled2d())).toStrictEqual([
      wgsir.textureMultisampled2dKind,
      wgsir.f32,
    ]);
    expect(wgsir.nodeOf(d.textureDepthCube())).toBe(wgsir.textureDepthCube);
    expect(wgsir.nodeOf(d.textureExternal())).toBe(wgsir.textureExternal);
    expect(wgsir.nodeOf(d.textureStorage2d('rgba8unorm', 'read-write'))).toStrictEqual([
      wgsir.textureStorage2dKind,
      'rgba8unorm',
      'read_write',
    ]);
    expect(wgsir.nodeOf(d.sampler())).toBe(wgsir.sampler);
    expect(wgsir.nodeOf(d.comparisonSampler())).toBe(wgsir.samplerComparison);
  });

  it('attaches nodes to void and abstructs', () => {
    expect(wgsir.nodeOf(d.Void)).toBe(wgsir.voidType);

    const FrexpResult = abstruct('__frexp_result_f32', { fract: d.f32, exp: d.i32 });
    const frexpNode = wgsir.nodeOf(FrexpResult);
    expect(frexpNode).toStrictEqual([
      wgsir.intrinsicTypeKind,
      [
        wgsir.structKind,
        '__frexp_result_f32',
        [
          ['fract', wgsir.f32, []],
          ['exp', wgsir.i32, []],
        ],
      ],
    ]);
    // Cached, and referenced directly from other schemas
    expect(wgsir.nodeOf(FrexpResult)).toBe(frexpNode);
    expect((wgsir.nodeOf(d.ptrFn(FrexpResult)) as wgsir.PtrTypeNode)[2]).toBe(frexpNode);
  });

  it('has no nodes for schemas without a WGSL representation', () => {
    expect(wgsir.nodeOf(d.u16)).toBeUndefined();
  });

  it('keeps the key out of enumerable properties of lazily computed nodes', () => {
    const Foo = d.struct({ a: d.f32 });
    wgsir.nodeOf(Foo);
    expect(Object.keys(Foo)).not.toContain('~wgsir');
  });
});
