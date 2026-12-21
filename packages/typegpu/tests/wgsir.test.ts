import { describe, expect, it } from 'vitest';
import { d } from 'typegpu';
import * as wgsir from '../src/wgsir/index.ts';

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

  it('attaches nodes to atomics and pointers', () => {
    expect(wgsir.nodeOf(d.atomic(d.u32))).toStrictEqual([wgsir.atomicKind, wgsir.u32]);
    expect(wgsir.nodeOf(d.atomic(d.vec2u))).toStrictEqual([
      wgsir.atomicKind,
      [wgsir.vec2Kind, wgsir.u32],
    ]);
    expect(wgsir.nodeOf(d.ptrStorage(d.f32, 'read-write'))).toStrictEqual([
      wgsir.ptrKind,
      'storage',
      wgsir.f32,
      'read_write',
    ]);
    expect(wgsir.nodeOf(d.ptrFn(d.atomic(d.i32)))).toStrictEqual([
      wgsir.ptrKind,
      'function',
      [wgsir.atomicKind, wgsir.i32],
      'read_write',
    ]);
  });

  it('attaches nodes to buffers, carrying their byte size', () => {
    expect(wgsir.nodeOf(d.buffer())).toStrictEqual([wgsir.bufferKind, 0]);
    expect(wgsir.nodeOf(d.buffer(32))).toStrictEqual([wgsir.bufferKind, 32]);
    expect(wgsir.nodeOf(d.ptrStorage(d.buffer(32)))).toStrictEqual([
      wgsir.ptrKind,
      'storage',
      [wgsir.bufferKind, 32],
      'read',
    ]);
  });

  it('attaches nodes to vertex formats, using the WGSL type they resolve to', () => {
    expect(wgsir.nodeOf(d.unorm8x4)).toStrictEqual([wgsir.vec4Kind, wgsir.f32]);
    expect(wgsir.nodeOf(d.sint16x2)).toStrictEqual([wgsir.vec2Kind, wgsir.i32]);
    expect(wgsir.nodeOf(d.uint32)).toBe(wgsir.u32);
    expect(wgsir.nodeOf(d.float16x4)).toStrictEqual([wgsir.vec4Kind, wgsir.f32]);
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

  it('shares the node of the inner schema with decorated structs', () => {
    const Inner = d.struct({ value: d.f32 });
    const innerNode = wgsir.nodeOf(Inner);
    expect(wgsir.nodeOf(d.align(16, Inner))).toBe(innerNode);

    const Outer = d.struct({ a: d.align(16, Inner), b: d.size(32, Inner) });
    const [, , members] = wgsir.nodeOf(Outer) as wgsir.StructTypeNode;
    expect(members[0]).toStrictEqual(['a', innerNode, [[wgsir.alignKind, 16]]]);
    expect(members[0]?.[1]).toBe(innerNode);
    expect(members[1]?.[1]).toBe(innerNode);
    expect(members[1]?.[2]).toStrictEqual([[wgsir.sizeKind, 32]]);
  });

  it('attaches loose attributes to unstruct members', () => {
    const Vertex = d.unstruct({
      pos: d.location(0, d.float32x3),
      color: d.align(16, d.unorm8x4),
    });

    expect(wgsir.nodeOf(Vertex)).toStrictEqual([
      wgsir.structKind,
      'Vertex',
      [
        ['pos', [wgsir.vec3Kind, wgsir.f32], [[wgsir.locationKind, 0]]],
        ['color', [wgsir.vec4Kind, wgsir.f32], [[wgsir.alignKind, 16]]],
      ],
    ]);
  });

  it('keeps the name hint a struct had when its node was first read', () => {
    // Inline, so it's not auto-named
    const Particles = d.arrayOf(d.struct({ pos: d.vec3f }), 16);
    wgsir.nodeOf(Particles);
    Particles.elementType.$name('Particle');

    // Documented limitation, see "Struct names are hints" in docs/ir.md
    expect((wgsir.nodeOf(Particles.elementType) as wgsir.StructTypeNode)[1]).toBeUndefined();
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

  it('attaches a node to void', () => {
    expect(wgsir.nodeOf(d.Void)).toBe(wgsir.voidType);
  });

  it('has no nodes for schemas without a WGSL representation', () => {
    expect(wgsir.nodeOf(d.u16)).toBeUndefined();
  });

  it('has no node, without caching, for schemas containing one without a node', () => {
    const Indices = d.disarrayOf(d.u16, 2);
    expect(wgsir.nodeOf(Indices)).toBeUndefined();
    expect(Object.getOwnPropertyNames(Indices)).not.toContain('~wgsir');

    expect(wgsir.nodeOf(d.unstruct({ index: d.u16 }))).toBeUndefined();
  });

  it('leaves the key out of the public schema types', () => {
    // @ts-expect-error: internal key
    expect(d.f32['~wgsir']).toBe(wgsir.f32);
    // @ts-expect-error: internal key
    expect(d.struct({ a: d.f32 })['~wgsir']).toBeDefined();
  });

  it('keeps the key out of enumerable properties of lazily computed nodes', () => {
    const Foo = d.struct({ a: d.f32 });
    wgsir.nodeOf(Foo);
    expect(Object.keys(Foo)).not.toContain('~wgsir');
  });
});

describe('IR helpers', () => {
  it('tells scalars, vectors and matrices apart', () => {
    for (const scalar of [wgsir.f32, wgsir.f16, wgsir.i32, wgsir.u32, wgsir.bool]) {
      expect(wgsir.isScalarType(scalar)).toBe(true);
    }
    expect(wgsir.isScalarType(wgsir.abstractFloat)).toBe(false);
    expect(wgsir.isScalarType(wgsir.sampler)).toBe(false);

    for (const kind of [wgsir.vec2Kind, wgsir.vec3Kind, wgsir.vec4Kind]) {
      expect(wgsir.isVectorType([kind, wgsir.f32])).toBe(true);
      expect(wgsir.isMatrixType([kind, wgsir.f32])).toBe(false);
    }
    for (const kind of [wgsir.mat2x2Kind, wgsir.mat3x4Kind, wgsir.mat4x4Kind]) {
      expect(wgsir.isMatrixType([kind, wgsir.f32])).toBe(true);
      expect(wgsir.isVectorType([kind, wgsir.f32])).toBe(false);
    }
    expect(wgsir.isVectorType(wgsir.f32)).toBe(false);
    expect(wgsir.isMatrixType([wgsir.arrayKind, wgsir.f32, 4])).toBe(false);
  });

  it('gets the scalar basis of scalars, vectors and matrices', () => {
    expect(wgsir.getScalarBasis(wgsir.nodeOf(d.u32) as wgsir.IRNode)).toBe(wgsir.u32);
    expect(wgsir.getScalarBasis(wgsir.nodeOf(d.vec3h) as wgsir.IRNode)).toBe(wgsir.f16);
    expect(wgsir.getScalarBasis(wgsir.nodeOf(d.mat4x4f) as wgsir.IRNode)).toBe(wgsir.f32);
    expect(wgsir.getScalarBasis([wgsir.vec3Kind])).toBeUndefined();
    expect(wgsir.getScalarBasis(wgsir.nodeOf(d.arrayOf(d.f32, 4)) as wgsir.IRNode)).toBeUndefined();
  });
});
