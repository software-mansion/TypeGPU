import { describe, expect, it } from 'vitest';
import * as ir from '../../src/wgsir/index.ts';
import { compileJs } from '../../src/wgsir/flattenJs.ts';
import { instantiateWasm } from '../../src/wgsir/flattenWasm.ts';
import { flattenWgsl } from '../../src/wgsir/flattenWgsl.ts';
import { createFlattenState } from '../../src/wgsir/target.ts';
import {
  parseWgsl,
  parseRawDecl,
  parseRawExpr,
  parseRawStmt,
  lowerRaw,
  lowerWgsl,
} from '../../src/wgsir/parseWgsl.ts';

// Use canonical literal suffixes here so spelling differences don't hide changes
// in the types. Each shader must also produce the same graph after re-parsing.
const shaders = {
  boids: `
    struct Bird { pos: vec2f, velocity: vec2f, }
    @group(0) @binding(0) var<storage, read> birds: array<Bird>;
    @group(0) @binding(1) var<storage, read_write> nextBirds: array<Bird>;
    @compute @workgroup_size(64)
    fn flock(@builtin(global_invocation_id) id: vec3u) {
      let count = arrayLength(&birds);
      if id.x >= count { return; }
      let bird = birds[id.x];
      var steering = vec2f(0f);
      for (var i = 0u; i < count; i++) {
        if i == id.x { continue; }
        let delta = birds[i].pos - bird.pos;
        if length(delta) < 0.1f { steering += birds[i].velocity - delta; }
      }
      let velocity = normalize(bird.velocity + steering * 0.02f);
      nextBirds[id.x] = Bird(bird.pos + velocity * 0.01f, velocity);
    }`,
  fullscreen: `
    struct Out { @builtin(position) pos: vec4f, @location(0) uv: vec2f, }
    @vertex fn fullscreen(@builtin(vertex_index) idx: u32) -> Out {
      let uv = vec2f(f32((idx << 1u) & 2u), f32(idx & 2u));
      return Out(vec4f(uv * 2f - 1f, 0f, 1f), uv);
    }
    @group(0) @binding(0) var pixels: texture_2d<f32>;
    @group(0) @binding(1) var filtering: sampler;
    @fragment fn shade(input: Out) -> @location(0) vec4f {
      return textureSample(pixels, filtering, input.uv);
    }`,
  noise: `
    fn hash(p: vec2f) -> f32 {
      let k = dot(p, vec2f(127.1f, 311.7f));
      return fract(sin(k) * 43758.5f);
    }
    fn noise(p: vec2f) -> f32 {
      let tile = floor(p);
      let w = smoothstep(vec2f(0f), vec2f(1f), fract(p));
      let dx = vec2f(1f, 0f);
      let dy = dx.yx;
      return mix(mix(hash(tile), hash(tile + dx), w.x),
                 mix(hash(tile + dy), hash(tile + dx + dy), w.x), w.y);
    }`,
  matrices: `
    struct Camera { model: mat4x4f, projection: mat4x4f, }
    @group(1) @binding(0) var<uniform> camera: Camera;
    @vertex fn transform(@location(0) p: vec3f) -> @builtin(position) vec4f {
      let mvp = camera.projection * camera.model;
      return mvp * vec4f(p, 1f);
    }`,
  continuing: `
    fn sumOdds(n: u32) -> u32 {
      var i = 0u;
      var total = 0u;
      loop {
        let term = i * 2u + 1u;
        total += term;
        continuing { i++; break if i >= n; }
      }
      return total;
    }`,
  channels: `
    fn channel(rgba: vec4f, key: u32) -> f32 {
      switch key {
        case 0u, 4u: { return rgba.r; }
        case 1u: { return rgba.g; }
        case 2u: { return rgba.b; }
        case default: { return rgba.a; }
      }
    }`,
  attributes: `
    struct Data {
      @align(16) normal: vec3f,
      @size(16) weight: f32,
    }
    struct Vertex {
      @builtin(position) @invariant pos: vec4f,
      @location(0) @interpolate(flat, either) material: u32,
    }
    @group(0) @binding(2) var<uniform> light: Data;
    @fragment fn illuminate(v: Vertex) -> @location(0) vec4f {
      if v.material == 0u { discard; }
      return vec4f(light.normal * light.weight, 1f);
    }`,
  pointers: `
    fn halve(p: ptr<function, u32>) {
      *p >>= 1u;
    }
    fn bits(n: u32) -> u32 {
      var remaining = n;
      var count = 0u;
      while remaining != 0u {
        count += remaining & 1u;
        halve(&remaining);
      }
      return count;
    }`,
  histogram: `
    @group(0) @binding(0) var<storage, read> values: array<u32>;
    @group(0) @binding(1) var<storage, read_write> bins: array<atomic<u32>, 256>;
    @compute @workgroup_size(32)
    fn accumulate(@builtin(global_invocation_id) gid: vec3u) {
      if gid.x < arrayLength(&values) {
        let idx = values[gid.x] & 255u;
        _ = atomicAdd(&bins[idx], 1u);
      }
    }`,
  blur: `
    @group(0) @binding(0) var src: texture_2d<f32>;
    @group(0) @binding(1) var dst: texture_storage_2d<rgba8unorm, write>;
    @compute @workgroup_size(8, 8)
    fn blur(@builtin(global_invocation_id) id: vec3u) {
      let p = vec2i(id.xy);
      if any(id.xy >= textureDimensions(src)) { return; }
      let d = vec2i(1i, 0i);
      let left = textureLoad(src, p - d, 0i);
      let right = textureLoad(src, p + d, 0i);
      textureStore(dst, p, (left + right) * 0.5f);
    }`,
  packing: `
    enable f16;
    fn encode(uv: vec2h, bias: vec2h) -> u32 {
      return bitcast<u32>(uv + bias);
    }
    fn decode(bits: u32) -> vec2f {
      return vec2f(bitcast<vec2h>(bits));
    }`,
  reduction: `
    var<workgroup> scratch: array<f32, 32>;
    @group(0) @binding(0) var<storage, read_write> sums: array<f32>;
    @compute @workgroup_size(32)
    fn reduce(@builtin(local_invocation_index) lane: u32) {
      scratch[lane] = sums[lane];
      workgroupBarrier();
      for (var stride = 16u; stride > 0u; stride >>= 1u) {
        if lane < stride { scratch[lane] += scratch[lane + stride]; }
        workgroupBarrier();
      }
      if lane == 0u { sums[0] = scratch[0]; }
    }`,
};

function normalized(source: string) {
  return source.replace(/[\s()]/g, '');
}

describe('WGSL round trips', () => {
  for (const [label, shader] of Object.entries(shaders)) {
    it(label, () => {
      const module = parseWgsl(shader);
      const { code } = flattenWgsl(module, createFlattenState('strict'));
      expect(normalized(code)).toBe(normalized(shader));
      expect(parseWgsl(code)).toStrictEqual(module);
    });
  }
});

function expr(source: string, scope?: ReadonlyMap<string, ir.Node>) {
  return parseRawExpr([ir.rawExprKind, ir.voidType, [source]], scope);
}

function body(source: string) {
  return (parseWgsl('fn test() {' + source + '}').roots[0] as ir.FnDecl)[4][1];
}

function literal(type: ir.TypeNode, x: number | boolean): ir.LiteralNode {
  return [ir.literalKind, type, x];
}

describe('declarations', () => {
  it('keeps directives, attributes and const assertions', () => {
    const { roots, enables } = parseWgsl(`
      enable f16, subgroups,;
      requires pointer_composite_access, unrestricted_pointer_parameters;
      diagnostic(off, vendor.rule,);
      @id(7) override size: u32 = 8;
      @compute @workgroup_size(size, 2, 1) fn work() {
        const_assert 2 < 3;
        @diagnostic(warning, derivative_uniformity) if true { return; }
      }
      const_assert true;
    `);
    expect(enables).toEqual(['f16', 'subgroups']);
    expect(roots[0]).toEqual([
      ir.directiveKind,
      'requires',
      ['pointer_composite_access', 'unrestricted_pointer_parameters'],
    ]);
    expect(roots[1]).toEqual([ir.directiveKind, 'diagnostic', ['off', 'vendor.rule']]);
    expect(roots[2]).toEqual([
      ir.overrideKind,
      ir.u32,
      'size',
      literal(ir.u32, 8),
      [[ir.attributeKind, 'id', [literal(ir.abstractInt, 7)]]],
    ]);
    const fn = roots[3] as ir.FnDecl;
    expect(fn[5]).toEqual([
      ir.compute,
      [
        ir.attributeKind,
        'workgroup_size',
        [roots[2], literal(ir.abstractInt, 2), literal(ir.abstractInt, 1)],
      ],
    ]);
    expect(fn[4][1][0]).toEqual([ir.constAssertKind, expr('2 < 3')]);
    expect(fn[4][1][1]).toEqual([
      ir.attributedStmtKind,
      [[ir.attributeKind, 'diagnostic', ['warning', 'derivative_uniformity']]],
      [ir.ifKind, literal(ir.bool, true), [ir.blockKind, [[ir.returnKind, undefined]]], undefined],
    ]);
    expect(roots[4]).toEqual([ir.constAssertKind, literal(ir.bool, true)]);
  });

  it('resolves forward types, aliases, calls and inferred globals by identity', () => {
    const roots = parseWgsl(`
      @must_use fn create(pos: Point) -> Particle { return make(pos, speed); }
      alias Point = vec2<f32>;
      const speed = rate * 2;
      fn make(p: Point, v: f32) -> Particle { return Particle(p, v); }
      struct Particle { @align(16) xy: Point, @size(16) velocity: f32, }
      const rate: f32 = 0.25;
    `).roots;
    const fn = roots[0] as ir.FnDecl;
    const call = (fn[4][1][0] as ir.ReturnNode)[1] as ir.CallNode;
    expect(roots[1]).toEqual([ir.aliasKind, [ir.vec2Kind, ir.f32], 'Point']);
    expect(fn[1]).toBe(roots[4]);
    expect(fn[3][0]![1]).toBe(roots[1]![1]);
    expect(fn[5]).toEqual([[ir.attributeKind, 'must_use', []]]);
    expect(call[0]).toBe(ir.callKind);
    expect(call[1]).toBe(roots[4]);
    expect(call[2]).toBe(roots[3]);
    expect(call[3][0]).toBe(fn[3][0]);
    expect(call[3][1]).toBe(roots[2]);
    expect(roots[2]).toEqual([
      ir.globalConstKind,
      ir.f32,
      'speed',
      [ir.binaryKind, ir.f32, '*', roots[5], literal(ir.f32, 2)],
    ]);
    expect(roots[4]).toEqual([
      ir.structKind,
      'Particle',
      [
        ['xy', [ir.vec2Kind, ir.f32], [[ir.alignKind, 16]]],
        ['velocity', ir.f32, [[ir.sizeKind, 16]]],
      ],
    ]);
  });

  it('handles array counts, nested templates, aliases, overrides and runtime arrays', () => {
    const roots = parseWgsl(`
      const n = 1 << 3;
      alias Row = array<vec2<u32>, n + 4>;
      var<private> matrix: array<Row, 2>;
      var<storage, read_write> table: array<array<vec2<u32>, 4>>;
      override capacity: u32;
      var<workgroup> data: array<atomic<i32>, capacity>;
      var<immediate> gain: f32;
      var<private> colors:array<vec4<f32>,1>=array(vec4f(0));
    `).roots;
    expect(roots[1]![1]).toEqual([ir.arrayKind, [ir.vec2Kind, ir.u32], 12]);
    expect(roots[2]![1]).toEqual([ir.arrayKind, roots[1]![1], 2]);
    expect(roots[3]).toEqual([
      ir.globalVarKind,
      [ir.arrayKind, [ir.arrayKind, [ir.vec2Kind, ir.u32], 4], 0],
      'table',
      'storage',
      'read_write',
      undefined,
      [],
    ]);
    expect(roots[5]![1]).toEqual([ir.arrayExprKind, [ir.atomicKind, ir.i32], roots[4]]);
    expect(roots[6]).toEqual([
      ir.globalVarKind,
      ir.f32,
      'gain',
      'immediate',
      undefined,
      undefined,
      [],
    ]);
    expect(roots[7]![1]).toEqual([ir.arrayKind, [ir.vec4Kind, ir.f32], 1]);
  });

  it('attaches entry point and resource attributes to their owners', () => {
    const { roots } = parseWgsl(shaders.fullscreen);
    expect((roots[1] as ir.FnDecl)[5]).toEqual([ir.vertex]);
    expect((roots[1] as ir.FnDecl)[3][0]).toEqual([
      ir.paramKind,
      ir.u32,
      'idx',
      [[ir.builtinKind, 'vertex_index']],
    ]);
    expect(roots[2]).toEqual([
      ir.globalVarKind,
      [ir.texture2dKind, ir.f32],
      'pixels',
      'handle',
      undefined,
      undefined,
      [
        [ir.groupKind, 0],
        [ir.bindingKind, 0],
      ],
    ]);
    expect((roots[4] as ir.FnDecl)[6]).toEqual([[ir.locationKind, 0]]);
    expect((parseWgsl(shaders.blur).roots[2] as ir.FnDecl)[5]).toEqual([
      ir.compute,
      [ir.workgroupSizeKind, 8, 8],
    ]);
  });
});

describe('expressions', () => {
  it.each([
    ['0', ir.abstractInt, 0],
    ['42i', ir.i32, 42],
    ['0xffu', ir.u32, 255],
    ['0xF', ir.abstractInt, 15],
    ['0XFAi', ir.i32, 250],
    ['.5', ir.abstractFloat, 0.5],
    ['2.', ir.abstractFloat, 2],
    ['5e-2', ir.abstractFloat, 0.05],
    ['01.0', ir.abstractFloat, 1],
    ['0.2E+2f', ir.f32, 20],
    ['5h', ir.f16, 5],
    ['0X.8P+1h', ir.f16, 1],
    ['0x1.f', ir.abstractFloat, 1.9375],
    ['0x1p4f', ir.f32, 16],
    ['0xF.P-1', ir.abstractFloat, 7.5],
    ['false', ir.bool, false],
    ['true', ir.bool, true],
  ] as const)('parses %s', (text, type, value) => {
    expect(expr(text)).toEqual(literal(type, value));
  });

  it('observes operator precedence, associativity, comments and template discovery', () => {
    expect(expr('8 - 3 - 1 * 2')).toEqual([
      ir.binaryKind,
      ir.abstractInt,
      '-',
      expr('8 - 3'),
      expr('1 * 2'),
    ]);
    expect(expr('a < b || c > d')).toEqual([
      ir.binaryKind,
      ir.bool,
      '||',
      expr('a < b'),
      expr('c > d'),
    ]);
    expect(expr('x >> 2')).toEqual([
      ir.binaryKind,
      ir.voidType,
      '>>',
      expr('x'),
      literal(ir.u32, 2),
    ]);
    expect(expr('!(a < b && b <= c)')).toEqual([
      ir.unaryKind,
      ir.bool,
      '!',
      expr('a < b && b <= c'),
    ]);
    expect(expr('~(0xfu & 2u)')).toEqual([ir.unaryKind, ir.u32, '~', expr('15u & 2u')]);
    expect(expr('array /* < /* */ > */ <i32, select(2, 4, a > b)>()')[1]).toEqual([
      ir.arrayExprKind,
      ir.i32,
      expr('select(2, 4, a > b)'),
    ]);
    expect(expr('bitcast<vec2<u32>>(vec2f(0))')).toEqual([
      ir.builtinCallKind,
      [ir.vec2Kind, ir.u32],
      'bitcast',
      [expr('vec2f(0)')],
    ]);
  });

  it('distinguishes swizzles and fields and types indexed values', () => {
    const roots = parseWgsl(`
      struct S { xy: vec4f }
      var<storage, read> data: array<S>;
      fn get() -> f32 { return data[2].xy.rg.y; }
    `).roots;
    const ret = (roots[2] as ir.FnDecl)[4][1][0] as ir.ReturnNode;
    expect(ret[1]).toEqual([
      ir.swizzleKind,
      ir.f32,
      [
        ir.swizzleKind,
        [ir.vec2Kind, ir.f32],
        [
          ir.memberKind,
          [ir.vec4Kind, ir.f32],
          [ir.indexKind, roots[0], roots[1], literal(ir.abstractInt, 2)],
          'xy',
        ],
        'rg',
      ],
      'y',
    ]);
  });

  it('uses contextual literal and constructor types without changing an abstract constant', () => {
    const [n, a, b, c, d, e] = body(
      'const n = 2; let a = n; let b = vec3(1, 2.5, 3); let c = array(1,2u); var d: f16 = 3; let e = n + 2u;',
    ) as ir.LocalDecl[];
    expect(n![1]).toBe(ir.abstractInt);
    expect(a![1]).toBe(ir.i32);
    expect(a![3]).toBe(n);
    expect(b![1]).toEqual([ir.vec3Kind, ir.f32]);
    expect(c![1]).toEqual([ir.arrayKind, ir.u32, 2]);
    expect(d![3]).toEqual(literal(ir.f16, 3));
    expect(e![1]).toBe(ir.u32);
    expect(expr('array<f32, 3>(1,2,3)')[1]).toEqual([ir.arrayKind, ir.f32, 3]);
  });

  it('types nonsquare products, vector comparisons and subscripting', () => {
    expect(expr('mat2x3f() * mat4x2f()')[1]).toEqual([ir.mat4x3Kind, ir.f32]);
    expect(expr('mat2x3h() * vec2h(1)')[1]).toEqual([ir.vec3Kind, ir.f16]);
    expect(expr('vec3f(1) * mat2x3f()')[1]).toEqual([ir.vec2Kind, ir.f32]);
    expect(expr('mat2x4<f32>()[0]')[1]).toEqual([ir.vec4Kind, ir.f32]);
    expect(expr('vec3(1u) <= vec3u(0)')[1]).toEqual([ir.vec3Kind, ir.bool]);
    expect(expr('2 * vec4h(1)')[1]).toEqual([ir.vec4Kind, ir.f16]);
    expect(expr('vec2f(0)[0]')[1]).toBe(ir.f32);
  });

  it('keeps unresolved names explicit and accepts a surrounding scope', () => {
    const v: ir.ParamDecl = [ir.paramKind, ir.f32, 'π', []];
    const fn: ir.FnDecl = [ir.fnKind, ir.f32, 'sin', [v], [ir.blockKind, []], [], []];
    const scope = new Map<string, ir.Node>([
      ['π', v],
      ['sin', fn],
    ]);
    expect(expr('sin(π)', scope)).toEqual([ir.callKind, ir.f32, fn, [v]]);
    expect(expr('foo(x)')).toEqual([
      ir.callKind,
      ir.voidType,
      [ir.externalNameKind, 'foo'],
      [[ir.externalValueKind, ir.voidType, [ir.externalNameKind, 'x']]],
    ]);
    expect(parseWgsl('var<private> value: Missing;').roots[0]![1]).toEqual([
      ir.externalNameKind,
      'Missing',
    ]);
    expect(parseWgsl('const τ = π * 2;', { scope }).roots[0]![1]).toBe(ir.f32);
  });
});

describe('builtin signatures', () => {
  it.each([
    ['abs(2i)', ir.i32],
    ['sin(1)', ir.abstractFloat],
    ['pow(2, 1h)', ir.f16],
    ['select(1, 2u, true)', ir.u32],
    ['all(vec2(true))', ir.bool],
    ['max(vec2(1), vec2h(1))', [ir.vec2Kind, ir.f16]],
    ['dot(vec3f(1),vec3f(2))', ir.f32],
    ['length(vec4h(0))', ir.f16],
    ['transpose(mat2x3h())', [ir.mat3x2Kind, ir.f16]],
    ['determinant(mat4x4f())', ir.f32],
    ['dpdxFine(vec4f(0))', [ir.vec4Kind, ir.f32]],
    ['frexp(vec2h(0)).exp', [ir.vec2Kind, ir.i32]],
    ['modf(1f).whole', ir.f32],
    ['pack4xI8(vec4i(0))', ir.u32],
    ['unpack4xU8(0u)', [ir.vec4Kind, ir.u32]],
    ['unpack2x16float(0u)', [ir.vec2Kind, ir.f32]],
    ['dot4I8Packed(1u,2u)', ir.i32],
    ['subgroupBallot(true)', [ir.vec4Kind, ir.u32]],
    ['subgroupElect()', ir.bool],
    ['quadBroadcast(vec4f(0),0u)', [ir.vec4Kind, ir.f32]],
    ['workgroupBarrier()', ir.voidType],
  ] as const)('types %s', (text, result) => {
    const node = expr(text);
    expect(node[1]).toEqual(result);
    expect(node[0]).toBe(text.includes(').') ? ir.memberKind : ir.builtinCallKind);
  });

  it('distinguishes depth, sampled, storage and external textures', () => {
    const types = parseWgsl(`
      var tex: texture_2d<i32>;
      var depth: texture_depth_cube;
      var store: texture_storage_3d<rgba8uint, read>;
      var linear: sampler;
      var shadow: sampler_comparison;
      var volume: texture_3d<f32>;
      var line: texture_1d<f32>;
      var ext: texture_external;
    `).roots as ir.GlobalVarDecl[];
    const scope = new Map(types.map((v) => [v[2]!, v]));
    const type = (value: string) => expr(value, scope)[1];
    expect(types[4]![1]).toBe(ir.samplerComparison);
    expect(type('textureDimensions(line)')).toBe(ir.u32);
    expect(type('textureDimensions(volume)')).toEqual([ir.vec3Kind, ir.u32]);
    expect(type('textureDimensions(depth)')).toEqual([ir.vec2Kind, ir.u32]);
    expect(type('textureSampleCompare(depth,shadow,vec3f(0),0)')).toBe(ir.f32);
    expect(type('textureGather(0,tex,linear,vec2f(0))')).toEqual([ir.vec4Kind, ir.i32]);
    expect(type('textureGatherCompare(depth,shadow,vec3f(1),0)')).toEqual([ir.vec4Kind, ir.f32]);
    expect(type('textureLoad(store,vec3i(0))')).toEqual([ir.vec4Kind, ir.u32]);
    expect(type('textureSampleBaseClampToEdge(ext,linear,vec2f(0))')).toEqual([
      ir.vec4Kind,
      ir.f32,
    ]);
  });

  it('retains the pointer address space and access mode through indexing and dereference', () => {
    const roots = parseWgsl(`
      var<storage, read_write> bins: array<atomic<i32>>;
      fn change(p: ptr<storage, array<atomic<i32>>, read_write>) {
        let q = &(*p)[0];
        let r = atomicCompareExchangeWeak(q, 1, 2);
        let old = r.old_value;
        let ok = r.exchanged;
        _ = atomicAdd(&bins[1], 1);
      }
    `).roots;
    const fn = roots[1] as ir.FnDecl;
    const [q, r, old, ok, add] = fn[4][1];
    const ptr: ir.PtrTypeNode = [ir.ptrKind, 'storage', [ir.atomicKind, ir.i32], 'read_write'];
    expect((q as ir.LetDecl)[1]).toEqual(ptr);
    expect((q as ir.LetDecl)[3]).toEqual([
      ir.addressOfKind,
      ptr,
      [ir.indexKind, ptr[2], [ir.derefKind, roots[0]![1], fn[3][0]], literal(ir.abstractInt, 0)],
    ]);
    expect((r as ir.LetDecl)[1]).toEqual([
      ir.intrinsicTypeKind,
      [
        ir.structKind,
        '__atomic_compare_exchange_result<i32>',
        [
          ['old_value', ir.i32, []],
          ['exchanged', ir.bool, []],
        ],
      ],
    ]);
    expect((old as ir.LetDecl)[1]).toBe(ir.i32);
    expect((ok as ir.LetDecl)[1]).toBe(ir.bool);
    const call = (add as ir.AssignNode)[3] as ir.BuiltinCallNode;
    expect(call[1]).toBe(ir.i32);
    expect(call[3][0]![1]).toEqual(ptr);
  });

  it('types buffer views from both the template and pointer argument', () => {
    const fn = parseWgsl(`
      fn view(b: ptr<storage, buffer<256>, read>) {
        let p = bufferView<vec4f>(b, 0);
        let a = bufferArrayView<array<u32>>(b, 0, 256);
      }
    `).roots[0] as ir.FnDecl;
    expect(fn[3][0]![1]).toEqual([ir.ptrKind, 'storage', [ir.bufferKind, 256], 'read']);
    expect((fn[4][1][0] as ir.LetDecl)[1]).toEqual([
      ir.ptrKind,
      'storage',
      [ir.vec4Kind, ir.f32],
      'read',
    ]);
    expect((fn[4][1][1] as ir.LetDecl)[1]).toEqual([
      ir.ptrKind,
      'storage',
      [ir.arrayKind, ir.u32, 0],
      'read',
    ]);
  });
});

describe('statements and scope', () => {
  it('shadows only after the initializer, and restores the outer scope', () => {
    const [x, nested, last] = body('let x = 1; { let x = x; _ = x; } _ = x;');
    const [shadow, use] = (nested as ir.BlockNode)[1];
    expect((shadow as ir.LetDecl)[3]).toBe(x);
    expect((use as ir.AssignNode)[3]).toBe(shadow);
    expect((last as ir.AssignNode)[3]).toBe(x);
  });

  it('shares loop locals with continuing and for locals with condition, update and body', () => {
    const [loop, forever, tail] = body(`
      for (var i = 3u; i != 0u; i--) {
        loop { let limit = i; continuing { break if limit > 2u; } }
      }
      for (;;) { break; }
      _ = i;
    `);
    const [, init, condition, update, block] = loop as ir.ForNode;
    expect((condition as ir.BinaryNode)[3]).toBe(init);
    expect(update).toEqual([ir.decrementKind, init]);
    const inner = block[1][0] as ir.LoopNode;
    const local = inner[1][1][0] as ir.LetDecl;
    expect(local[3]).toBe(init);
    expect(inner[2]).toEqual([
      ir.blockKind,
      [[ir.breakIfKind, [ir.binaryKind, ir.bool, '>', local, literal(ir.u32, 2)]]],
    ]);
    expect(forever).toEqual([
      ir.forKind,
      undefined,
      undefined,
      undefined,
      [ir.blockKind, [ir.breakStmt]],
    ]);
    expect((tail as ir.AssignNode)[3][0]).toBe(ir.externalValueKind);
  });

  it('parses all assignment operators, increment, decrement and phony assignment', () => {
    const ops = ['=', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '<<=', '>>='];
    const [v, ...stmts] = body(
      'var<function> v: u32;' + ops.map((op) => 'v ' + op + ' 2;').join('') + 'v++; v--; _ = v;',
    );
    expect(stmts).toEqual([
      ...ops.map((op) => [ir.assignKind, op, v, literal(ir.u32, 2)]),
      [ir.incrementKind, v],
      [ir.decrementKind, v],
      [ir.assignKind, '=', undefined, v],
    ]);
  });

  it('supports else-if, switch selector lists, nested blocks and optional colons', () => {
    const [stmt] = body(`
      if true { discard; } else if false { return; }
      else { switch 1u { case 1, 2, default, { { foo(); } } } }
    `);
    const other = (stmt as ir.IfNode)[3] as ir.IfNode;
    expect((stmt as ir.IfNode)[2]).toEqual([ir.blockKind, [ir.discardStmt]]);
    expect(other[0]).toBe(ir.ifKind);
    expect(other[2]).toEqual([ir.blockKind, [[ir.returnKind, undefined]]]);
    expect(other[3]).toEqual([
      ir.blockKind,
      [
        [
          ir.switchKind,
          literal(ir.u32, 1),
          [
            [
              [literal(ir.u32, 1), literal(ir.u32, 2), undefined],
              [ir.blockKind, [[ir.blockKind, [expr('foo()')]]]],
            ],
          ],
        ],
      ],
    ]);
  });
});

function raw(name: string | undefined, type: ir.TypeNode, before: string, ...after: ir.RawParts) {
  const parts: (string | ir.Node)[] = [before];
  const decl: ir.RawDecl = [ir.rawDeclKind, type, name, parts];
  parts.push(decl, ...after);
  return decl;
}

describe('holes and graph lowering', () => {
  it('keeps type, value and callee holes opaque', () => {
    const point: ir.StructTypeNode = [ir.structKind, 'Point', [['x', ir.f32, []]]];
    const fn: ir.FnDecl = [
      ir.fnKind,
      ir.f32,
      'read',
      [[ir.paramKind, point, 'p', []]],
      [ir.blockKind, []],
      [],
      [],
    ];
    const x: ir.LetDecl = [ir.letKind, ir.f32, 'x', literal(ir.f32, 1)];
    const node = parseRawExpr([
      ir.rawExprKind,
      ir.f32,
      [fn, '(', point, '(', x, '))'],
    ]) as ir.CallNode;
    expect(node[2]).toBe(fn);
    const ctor = node[3][0] as ir.ConstructNode;
    expect(ctor[1]).toBe(point);
    expect(ctor[2][0]).toBe(x);
    const parsed = parseWgsl(['fn f(p: ', point, ') -> ', ir.f32, ' { return ', fn, '(p); }'])
      .roots[0] as ir.FnDecl;
    expect(parsed[3][0]![1]).toBe(point);
    expect(parsed[1]).toBe(ir.f32);
    expect(parseRawStmt([ir.rawStmtKind, ['_ = ', x, ';']])).toEqual([
      ir.assignKind,
      '=',
      undefined,
      x,
    ]);
    expect(
      ir.kindOf(parseRawStmt([ir.rawStmtKind, ['let a = x; _ = a;']], new Map([['x', x]]))),
    ).toBe(ir.blockKind);
  });

  it('binds the declaration hole and preserves hints even for unnamed declarations', () => {
    const node = raw('scale', ir.f32, 'fn ', '(x: f32) -> f32 { return x * 2; }');
    const fn = parseRawDecl(node) as ir.FnDecl;
    expect(fn.slice(0, 3)).toEqual([ir.fnKind, ir.f32, 'scale']);
    expect(fn[4]).toEqual([
      ir.blockKind,
      [[ir.returnKind, [ir.binaryKind, ir.f32, '*', fn[3][0], literal(ir.f32, 2)]]],
    ]);
    expect(parseRawDecl(raw('Thing', ir.voidType, 'struct ', ' { v: u32 }'))).toEqual([
      ir.structKind,
      'Thing',
      [['v', ir.u32, []]],
    ]);
    expect(parseRawDecl(raw(undefined, ir.i32, 'const ', ': i32 = 3;'))).toEqual([
      ir.globalConstKind,
      ir.i32,
      undefined,
      literal(ir.i32, 3),
    ]);
    expect(parseRawDecl(raw('g', ir.f32, 'var<private> ', ': f32;'))).toEqual([
      ir.globalVarKind,
      ir.f32,
      'g',
      'private',
      undefined,
      undefined,
      [],
    ]);
    expect(() =>
      parseRawDecl([ir.rawDeclKind, ir.voidType, undefined, ['const a=1; const b=2;']]),
    ).toThrow('one declaration');
  });

  it.each(['min', 'max'])('lowers deep %s chains even with a raw innermost operand', (name) => {
    const x: ir.ParamDecl = [ir.paramKind, ir.f32, 'x', []];
    let value: ir.Expr = [ir.rawExprKind, ir.f32, [x]];
    for (let i = 1; i < 3000; i++) value = [ir.builtinCallKind, ir.f32, name, [value, x]];
    const f: ir.FnDecl = [
      ir.fnKind,
      ir.f32,
      'f',
      [x],
      [ir.blockKind, [[ir.returnKind, value]]],
      [],
      [],
    ];
    const input = { roots: [f], enables: [] };
    const lowered = lowerRaw(input);
    expect(lowerRaw(lowered)).toBe(lowered);
    const show = (m: ir.Module) => flattenWgsl(m, createFlattenState('strict')).code;
    expect(show(lowered)).toBe(show(input));
  });

  it.each(['break', 'continue', 'discard', 'return', 'x = 1u', 'workgroupBarrier()'])(
    'parses the void snippet %s with its caller-supplied terminator',
    (source) => {
      const stmt: ir.RawExprNode = [ir.rawExprKind, ir.voidType, [source]];
      const f: ir.FnDecl = [ir.fnKind, ir.voidType, 'f', [], [ir.blockKind, [stmt]], [], []];
      const [fn] = lowerRaw({ roots: [f], enables: [] }).roots as ir.FnDecl[];
      expect(fn![4][1]).toStrictEqual([parseRawStmt([ir.rawStmtKind, [source + ';']])]);
    },
  );

  it('lowers shared nested holes, statements, templates and already structured uses together', () => {
    const val = raw('value', ir.f32, 'const ', ': f32 = 1;');
    const fn = raw('f', ir.f32, 'fn ', '() -> f32 { return ', val, '; }');
    const call: ir.RawExprNode = [ir.rawExprKind, ir.f32, [fn, '()']];
    const use: ir.FnDecl = [
      ir.fnKind,
      ir.voidType,
      'main',
      [],
      [
        ir.blockKind,
        [
          [ir.rawStmtKind, ['_ = ', call, ';']],
          [ir.assignKind, '=', undefined, call],
          [ir.callKind, ir.f32, fn, []],
        ],
      ],
      [],
      [],
    ];
    const input = { roots: [use, fn, val], enables: [], template: ['// ', fn, call] };
    const lowered = lowerRaw(input);
    const [main, replaced, value] = lowered.roots;
    const [a, b, c] = (main as ir.FnDecl)[4][1];
    const parsed = (a as ir.AssignNode)[3] as ir.CallNode;
    expect(parsed[0]).toBe(ir.callKind);
    expect(parsed[2]).toBe(replaced);
    expect((b as ir.AssignNode)[3]).toBe(parsed);
    expect((c as ir.CallNode)[2]).toBe(replaced);
    expect(((replaced as ir.FnDecl)[4][1][0] as ir.ReturnNode)[1]).toBe(value);
    expect(lowered.template![1]).toBe(replaced);
    expect(lowered.template![2]).toBe(parsed);
    expect(fn[3][1]).toBe(fn);
    expect(use[4][1][0]).toEqual([ir.rawStmtKind, ['_ = ', call, ';']]);
    expect(lowerRaw(lowered)).toStrictEqual(lowered);
  });

  it('preserves cycles by pointing every back edge at the parsed function', () => {
    const parts: (string | ir.Node)[] = [];
    const a: ir.RawDecl = [ir.rawDeclKind, ir.voidType, 'a', parts];
    const b = raw('b', ir.voidType, 'fn ', '() { ', a, '(); }');
    parts.push('fn ', a, '() { ', b, '(); ', a, '(); }');
    const lowered = lowerRaw({ roots: [a, b], enables: [] });
    expect(lowerRaw(lowered)).toBe(lowered);
    const [left, right] = lowered.roots as ir.FnDecl[];
    const calls = left![4][1] as ir.CallNode[];
    expect(calls[0]![2]).toBe(right);
    expect(calls[1]![2]).toBe(left);
    expect((right![4][1][0] as ir.CallNode)[2]).toBe(left);
    expect(parts[1]).toBe(a);
  });

  it('expands a declaration fragment with multiple globals', () => {
    const node: ir.RawDecl = [
      ir.rawDeclKind,
      ir.voidType,
      undefined,
      ['enable f16; const a = 1h; const b = a;'],
    ];
    const result = lowerRaw({ roots: [node], enables: [] });
    expect(result.enables).toEqual(['f16']);
    expect(result.roots).toHaveLength(2);
    expect((result.roots[1] as ir.GlobalConstDecl)[3]).toBe(result.roots[0]);
  });
});

describe('syntax errors', () => {
  it.each([
    'x + y << z',
    'x << y + z',
    'a < b > c',
    'a == b != c',
    'a && b || c',
    'x & y ^ z',
    'x | y + z',
    'x >> y >> z',
    '1 +',
    '2 3',
    '2e+',
    '0x',
    '0x.pp',
    '01',
    'vec3f(1,,2)',
    'x[1',
    'a.',
    'a ? b : c',
    '1f + /* never closes',
    '0x1.fp-',
    '1.0u',
  ])('rejects %s', (source) => {
    expect(() => expr(source)).toThrow(/WGSL 1:\d+: expected/);
  });
  it.each([
    'let bad = 1;',
    'fn bad( { }',
    'fn f() { let x; }',
    'fn f() { 1; }',
    'fn f() { break if true; }',
    'fn f() { _ += 1; }',
    'fn f() { loop { continuing { break if true; foo(); } } }',
    'const a = 1; const a = 2;',
    'const a = b; const b = a;',
    'struct Empty {}',
    'struct A { a: f32 b: u32 }',
    'const valid = 1; garbage',
    'fn bad() { if true {}',
    'alias Bad = array<vec2<f32>;',
    'enable ;',
    'fn f() {} enable f16;',
    'const _ = 1;',
  ])('rejects the whole translation unit for %s', (source) => {
    expect(() => parseWgsl(source)).toThrow(/WGSL \d+:\d+: expected/);
  });
  it('reports line and column after comments, CRLF and non-ASCII identifiers', () => {
    expect(() => parseWgsl('fn f() {\r\n  // ᚠ\r\n  let 𐐀 = ;\r\n}')).toThrow(
      'WGSL 3:11: expected',
    );
  });
});

describe('integration cases', () => {
  function roundTrip(source: string) {
    const module = lowerWgsl({ roots: [], enables: [], template: [source] });
    const { code } = flattenWgsl(module, createFlattenState('strict'));
    const reparsed = parseWgsl(code);
    expect(reparsed).toStrictEqual(module);
    expect(flattenWgsl(reparsed, createFlattenState('strict')).code).toBe(code);
    return { roots: module.roots, code };
  }

  it('retains abstract bases in the graph and infers composite constructors in WGSL', () => {
    const { roots, code } = roundTrip(`
      const v = vec2(1,2);
      const a = array(1,2);
      const m = mat2x2(1,2,3,4);
      const b = array(v,vec2(4,5));
      const x = (m * vec2(2.,3.)).x;
      const y = array(vec2(1),vec2(2))[1].x;
    `);
    expect(roots.map((x) => ir.typeOf(x as ir.GlobalConstDecl))).toEqual([
      [ir.vec2Kind, ir.abstractInt],
      [ir.arrayKind, ir.abstractInt, 2],
      [ir.mat2x2Kind, ir.abstractFloat],
      [ir.arrayKind, [ir.vec2Kind, ir.abstractInt], 2],
      ir.abstractFloat,
      ir.abstractInt,
    ]);
    expect(code).toContain('const v = vec2(1, 2);');
    expect(code).toContain('const a = array(1, 2);');
    expect(code).toContain('const m = mat2x2(');
    expect(code).toContain('const b = array(v, vec2(4, 5));');
  });

  it('infers intrinsic result structs and materializes their fields in local bindings', () => {
    const { roots, code } = roundTrip(`
      const r = frexp(2.0);
      const t = modf(vec2(1.0,2.0));
      const x = t.fract.y;
      const e = r.exp;
      fn test() {
        const v = frexp(vec2(2.,4.));
        let k = v.exp;
        var m = modf(vec2(1.));
        let a = array(vec2(1), vec2(2));
        var b = mat2x2(1,2,3,4);
      }
    `);
    expect(code).toContain('const r = frexp(2.);');
    expect(code).toContain('const t = modf(vec2(');
    expect(code).not.toContain('__');
    expect(roots[2]![1]).toBe(ir.abstractFloat);
    expect(roots[3]![1]).toBe(ir.abstractInt);
    const locals = (roots[4] as ir.FnDecl)[4][1] as readonly ir.LocalDecl[];
    expect(locals[0]![1]).toEqual(expr('frexp(vec2(2.,4.))')[1]);
    expect(locals[1]![1]).toEqual([ir.vec2Kind, ir.i32]);
    expect(locals[2]![1]).toEqual(expr('modf(vec2f(1))')[1]);
    expect(locals[3]![1]).toEqual([ir.arrayKind, [ir.vec2Kind, ir.i32], 2]);
    expect(locals[4]![1]).toEqual([ir.mat2x2Kind, ir.f32]);
  });

  it('preserves distinct decimal and hexadecimal AbstractInt tokens through lowering', () => {
    const { code } = roundTrip(`
      const a = 9007199254740993;
      const_assert a != 9007199254740992;
      const_assert a == 0x20000000000001;
      const b = 9223372036854775807;
      const c: f32 = 9007199254740993;
    `);
    expect(code).toContain('const a = 9007199254740993;');
    expect(code).toContain('a != 9007199254740992');
    expect(code).toContain('a == 0x20000000000001');
    expect(code).toContain('const b = 9223372036854775807;');
    expect(code).toContain('const c: f32 = 9007199254740993;');
    expect(() => ir.literalValue(expr('9007199254740993') as ir.LiteralNode)).toThrow(
      /safe integer range/,
    );
  });

  it('keeps 32-bit boundaries, long decimals and subnormal hex floats', () => {
    const { code } = roundTrip(`
      const a = 0xffffffffu;
      const b: i32 = -2147483648;
      const c = 1.0000000596046447753906250001f;
      const d = 0x8p-1077;
      const e = 0x1.fffffffffffffp1023;
    `);
    expect(code).toContain('4294967295u');
    expect(code).toContain('-(2147483648)');
    expect(code).toContain('1.0000000596046447753906250001f');
    expect(expr('0x8p-1077')).toEqual(literal(ir.abstractFloat, Number.MIN_VALUE));
    expect(code).toContain('0x1.fffffffffffffp1023');
  });

  it('preserves local array annotations when materializing a shared abstract reference', () => {
    const { code } = roundTrip(`
      const a = array(1,2);
      fn test() { let b: array<f32,2> = a; var c: array<u32,2> = a; const d: array<i32,2> = a; }
    `);
    expect(code).toContain('let b: array<f32, 2> = a;');
    expect(code).toContain('var c: array<u32, 2> = a;');
    expect(code).toContain('const d: array<i32, 2> = a;');
  });

  it('keeps canonical decimal and exponential float spellings structurally equivalent', () => {
    roundTrip('const a = 0.000123456789012345; const b = vec2(9007199254740991, 0.5);');
  });

  it('uses integer lanes for abstract vectors nested in arrays on CPU targets', () => {
    const module = parseWgsl(`
      const a = array(vec2(1,2), vec2(3,4));
      fn test() -> i32 { return a[1].y; }
    `);
    const fn = module.roots[1] as ir.FnDecl;
    expect(compileJs(module).get(fn)()).toBe(4);
    expect(instantiateWasm(module).get(fn)()).toBe(4);
  });

  it('reports unsupported wide integers instead of silently rounding them on CPU targets', () => {
    const module = parseWgsl('fn test() -> bool { return 9007199254740993 != 9007199254740992; }');
    expect(() => compileJs(module)).toThrow(/safe integer range/);
    expect(() => instantiateWasm(module)).toThrow(/safe integer range/);
  });

  it('infers a common basis recursively for nested array elements', () => {
    const { roots } = roundTrip('const a = array(array(1), array(2.5)); fn test(){ let b = a; }');
    expect(roots[0]![1]).toEqual([ir.arrayKind, [ir.arrayKind, ir.abstractFloat, 1], 2]);
  });

  it('does not push an explicit integer conversion into a floating vector constructor', () => {
    const { code } = roundTrip('const a = vec2i(vec2(1.5,2.5));');
    expect(code).toContain('vec2i(vec2(1.5, 2.5))');
  });

  it('keeps inferred private initializers stable when the printed type becomes explicit', () => {
    roundTrip('var<private> a = 2 / 3; var<private> b = vec2(1) + vec2(2.);');
  });

  it('round-trips diagnostics, aliases, expression-sized arrays and external values', () => {
    const module = parseWgsl(`
      requires pointer_composite_access;
      diagnostic(off, derivative_uniformity);
      alias Color = vec4f;
      const lanes = 4;
      const_assert lanes > 1;
      @id(9) override width: u32 = 8u;
      var<workgroup> samples: array<f32, width>;
      @compute @workgroup_size(width)
      fn worker() {
        const_assert lanes == 4;
        @diagnostic(off, derivative_uniformity) if externalFlag { samples[0] = 1f; }
      }
    `);
    const { code } = flattenWgsl(module, createFlattenState('strict'));
    expect(parseWgsl(code)).toStrictEqual(module);
  });

  it('preserves local annotations on whole integer expressions through flattening', () => {
    const module = parseWgsl('fn half() -> f32 { let x: f32 = 3 / 2; return x; }');
    const { code } = flattenWgsl(module, createFlattenState('strict'));
    expect(parseWgsl(code)).toStrictEqual(module);
    expect(code).toContain('f32((3 / 2))');
  });

  it('accepts diagnostic controls at compound-statement boundaries', () => {
    const [branch, loop] = body(`
      if true @diagnostic(off, derivative_uniformity) { return; }
      loop @diagnostic(off, derivative_uniformity) {
        continuing @diagnostic(off, derivative_uniformity) { break if true; }
      }
    `);
    expect((branch as ir.IfNode)[2][1][0]).toMatchObject({ 0: ir.attributedStmtKind });
    expect(loop).toMatchObject({ 0: ir.attributedStmtKind, 2: { 0: ir.loopKind } });
  });

  it('retains declaration order through empty, directive-only and multiple-declaration fragments', () => {
    const make = (text: string): ir.RawDecl => [ir.rawDeclKind, ir.voidType, undefined, [text]];
    const roots = [
      make('/* nothing */'),
      make('enable f16;'),
      make('const a=1; const b=a;'),
      make('const c=2;'),
    ];
    expect(lowerRaw({ roots, enables: [] })).toStrictEqual(
      parseWgsl('enable f16; const a=1; const b=a; const c=2;'),
    );
  });
});

it('preserves zero-width dependencies from raw TypeGPU function headers and tgpu.declare', () => {
  const declaration: ir.RawDecl = [
    ir.rawDeclKind,
    ir.voidType,
    undefined,
    ['var<private> factor: f32;'],
  ];
  const other = raw('other', ir.f32, 'fn ', '() -> f32 { return 1f; }');
  const fn = raw(
    undefined,
    ir.f32,
    'fn ',
    [ir.useKind, declaration],
    [ir.useKind, other],
    '() -> f32 { ',
    declaration,
    ' return factor * ',
    other,
    '(); }',
  );
  const direct = parseRawDecl(fn) as ir.FnDecl;
  expect(direct[4][1].slice(0, 2)).toEqual([
    [ir.useKind, declaration],
    [ir.useKind, other],
  ]);
  const lowered = lowerRaw({ roots: [fn], enables: [] });
  const body = (lowered.roots[0] as ir.FnDecl)[4][1];
  expect(body[0]).toEqual([
    ir.useKind,
    [ir.globalVarKind, ir.f32, 'factor', 'private', undefined, undefined, []],
  ]);
  const product = (body[2] as ir.ReturnNode)[1] as ir.BinaryNode;
  expect(product[3]).toBe((body[0] as ir.UseNode)[1]);
  const call = product[4] as ir.CallNode;
  expect(call[2]).toBe((body[1] as ir.UseNode)[1]);
  expect(call[2][0]).toBe(ir.fnKind);
  expect(flattenWgsl(lowered, createFlattenState('strict')).code).toContain(
    'var<private> factor: f32;',
  );
});

it('parses extension attributes, subgroup_size and blend_src', () => {
  const [fn] = parseWgsl(
    '@extension @vendor(1, 2) @subgroup_size(32) fn f() -> @blend_src(0) vec4f { return vec4f(0); }',
  ).roots as ir.FnDecl[];
  expect(fn![5]).toEqual([
    [ir.attributeKind, 'extension', []],
    [ir.attributeKind, 'vendor', [literal(ir.abstractInt, 1), literal(ir.abstractInt, 2)]],
    [ir.attributeKind, 'subgroup_size', [literal(ir.abstractInt, 32)]],
  ]);
  expect(fn![6]).toEqual([[ir.attributeKind, 'blend_src', [literal(ir.abstractInt, 0)]]]);
});

it('resolves expression holes in the lexical scope at each occurrence', () => {
  const x: ir.RawExprNode = [ir.rawExprKind, ir.f32, ['x']];
  const f = raw(
    'f',
    ir.f32,
    'fn ',
    '(x: f32) -> f32 { { let x = ',
    x,
    '; _ = ',
    x,
    '; } return ',
    x,
    '; }',
  );
  const direct = parseRawDecl(f) as ir.FnDecl;
  expect((direct[4][1].at(-1) as ir.ReturnNode)[1]).toBe(x);
  const fn = lowerRaw({ roots: [f], enables: [] }).roots[0] as ir.FnDecl;
  const [nested, ret] = fn[4][1];
  const [local, assign] = (nested as ir.BlockNode)[1];
  expect((local as ir.LetDecl)[3]).toBe(fn[3][0]);
  expect((assign as ir.AssignNode)[3]).toBe(local);
  expect((ret as ir.ReturnNode)[1]).toBe(fn[3][0]);
});
