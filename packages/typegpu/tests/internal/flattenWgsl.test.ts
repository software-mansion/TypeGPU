import { describe, expect, it } from 'vitest';
import * as W from '../../src/wgsir/index.ts';
import { flattenWgsl, stringifyType, wgslTarget } from '../../src/wgsir/flattenWgsl.ts';
import { createFlattenState, type FlattenState } from '../../src/wgsir/target.ts';

// -- Builders, so that the IR below stays readable

const vec3f: W.VectorTypeNode = [W.vec3Kind, W.f32];
const lit = (type: W.TypeNode, value: number | boolean): W.LiteralNode => [
  W.literalKind,
  type,
  value,
];
const u = (value: number) => lit(W.u32, value);
const f = (value: number) => lit(W.f32, value);
const bin = (op: W.BinaryOperator, lhs: W.Expr, rhs: W.Expr, type: W.TypeNode = W.bool) =>
  [W.binaryKind, type, op, lhs, rhs] as W.BinaryNode;
const block = (...statements: W.Stmt[]): W.BlockNode => [W.blockKind, statements];
const let_ = (type: W.TypeNode, name: string | undefined, init: W.Expr): W.LetDecl => [
  W.letKind,
  type,
  name,
  init,
];
const var_ = (type: W.TypeNode, name: string | undefined, init?: W.Expr): W.VarDecl => [
  W.varKind,
  type,
  name,
  init,
];
const param = (
  type: W.TypeNode,
  name: string | undefined,
  attributes: W.AttributeNode[] = [],
): W.ParamDecl => [W.paramKind, type, name, attributes];
const assign = (
  lhs: W.Expr | undefined,
  rhs: W.Expr,
  op: W.AssignmentOperator = '=',
): W.AssignNode => [W.assignKind, op, lhs, rhs];
const struct = (name: string | undefined, members: [string, W.TypeNode][]): W.StructTypeNode => [
  W.structKind,
  name,
  members.map(([key, type]) => [key, type, []]),
];
const globalConst = (
  type: W.TypeNode,
  name: string | undefined,
  init: W.Expr,
): W.GlobalConstDecl => [W.globalConstKind, type, name, init];
const call = (callee: W.FnDecl | W.RawDecl, args: W.Expr[] = [], type: W.TypeNode = W.voidType) =>
  [W.callKind, type, callee, args] as W.CallNode;

function fn(
  name: string | undefined,
  params: W.ParamDecl[],
  statements: W.Stmt[],
  options: {
    returnType?: W.TypeNode;
    attributes?: W.AttributeNode[];
    returnAttributes?: W.AttributeNode[];
  } = {},
): W.FnDecl {
  return [
    W.fnKind,
    options.returnType ?? W.voidType,
    name,
    params,
    block(...statements),
    options.attributes ?? [],
    options.returnAttributes ?? [],
  ];
}

function flatten(roots: W.GlobalDecl[], state: FlattenState = createFlattenState('strict')) {
  return flattenWgsl({ roots, enables: [] }, state).code;
}

describe('flattenWgsl', () => {
  it('is exposed as the WGSL target', () => {
    expect(wgslTarget.languageKey).toBe('wgsl');
    expect(wgslTarget.flatten).toBe(flattenWgsl);
  });

  describe('types', () => {
    it('spells out every type', () => {
      const Boid = struct('Boid', []);
      const cases: [W.TypeNode, string][] = [
        [W.f32, 'f32'],
        [W.i32, 'i32'],
        [W.u32, 'u32'],
        [W.f16, 'f16'],
        [W.bool, 'bool'],
        [W.abstractInt, 'abstractInt'],
        [W.abstractFloat, 'abstractFloat'],
        [W.voidType, 'void'],
        [[W.vec2Kind, W.f32], 'vec2f'],
        [[W.vec3Kind, W.f16], 'vec3h'],
        [[W.vec4Kind, W.i32], 'vec4i'],
        [[W.vec2Kind, W.u32], 'vec2u'],
        [[W.vec3Kind, W.bool], 'vec3<bool>'],
        [[W.vec4Kind], 'vec4'],
        [[W.mat2x2Kind, W.f32], 'mat2x2f'],
        [[W.mat2x3Kind, W.f32], 'mat2x3f'],
        [[W.mat3x4Kind, W.f16], 'mat3x4h'],
        [[W.mat4x2Kind, W.f32], 'mat4x2f'],
        [[W.mat4x4Kind, W.f32], 'mat4x4f'],
        [[W.arrayKind, W.f32, 4], 'array<f32, 4>'],
        [[W.arrayKind, Boid, 0], 'array<Boid>'],
        [[W.atomicKind, W.u32], 'atomic<u32>'],
        [[W.ptrKind, 'storage', W.f32, 'read'], 'ptr<storage, f32, read>'],
        [[W.ptrKind, 'storage', W.f32, 'read_write'], 'ptr<storage, f32, read_write>'],
        [[W.ptrKind, 'function', vec3f, 'read_write'], 'ptr<function, vec3f>'],
        [[W.ptrKind, 'private', W.u32, 'read_write'], 'ptr<private, u32>'],
        [Boid, 'Boid'],
        [struct(undefined, []), '<unnamed>'],
        [[W.externalNameKind, 'LightSource'], 'LightSource'],
        [[W.intrinsicTypeKind, struct('__frexp_result_f32', [])], '__frexp_result_f32'],
        [[W.bufferKind, 0], 'buffer'],
        [[W.bufferKind, 64], 'buffer<64>'],
        [[W.texture1dKind, W.f32], 'texture_1d<f32>'],
        [[W.texture2dKind, W.f32], 'texture_2d<f32>'],
        [[W.texture2dArrayKind, W.i32], 'texture_2d_array<i32>'],
        [[W.texture3dKind, W.u32], 'texture_3d<u32>'],
        [[W.textureCubeKind, W.f32], 'texture_cube<f32>'],
        [[W.textureCubeArrayKind, W.f32], 'texture_cube_array<f32>'],
        [[W.textureMultisampled2dKind, W.u32], 'texture_multisampled_2d<u32>'],
        [W.textureDepth2d, 'texture_depth_2d'],
        [W.textureDepth2dArray, 'texture_depth_2d_array'],
        [W.textureDepthCube, 'texture_depth_cube'],
        [W.textureDepthCubeArray, 'texture_depth_cube_array'],
        [W.textureDepthMultisampled2d, 'texture_depth_multisampled_2d'],
        [W.textureExternal, 'texture_external'],
        [[W.textureStorage1dKind, 'r32float', 'read'], 'texture_storage_1d<r32float, read>'],
        [[W.textureStorage2dKind, 'rgba8unorm', 'write'], 'texture_storage_2d<rgba8unorm, write>'],
        [
          [W.textureStorage2dArrayKind, 'rgba16float', 'read_write'],
          'texture_storage_2d_array<rgba16float, read_write>',
        ],
        [[W.textureStorage3dKind, 'r32uint', 'write'], 'texture_storage_3d<r32uint, write>'],
        [W.sampler, 'sampler'],
        [W.samplerComparison, 'sampler_comparison'],
      ];

      for (const [type, expected] of cases) {
        expect(stringifyType(type)).toBe(expected);
      }

      // Flattened types are spelled the same, except for the ones that don't exist in WGSL
      // (structs get their own declaration, covered separately)
      for (const [type, expected] of cases) {
        if (
          type === W.abstractInt ||
          type === W.abstractFloat ||
          type === W.voidType ||
          expected.includes('Boid') ||
          (typeof type === 'object' &&
            (type[0] === W.intrinsicTypeKind || type[0] === W.structKind))
        ) {
          continue;
        }
        const decl: W.GlobalVarDecl = [
          W.globalVarKind,
          type,
          'x',
          'private',
          undefined,
          undefined,
          [],
        ];
        expect(flatten([decl])).toBe(`var<private> x: ${expected};`);
      }
    });

    it('emits structs with attributes, after the structs they depend on', () => {
      const Inner = struct('Inner', [['a', W.f32]]);
      const Boid: W.StructTypeNode = [
        W.structKind,
        'Boid',
        [
          ['pos', vec3f, [[W.alignKind, 16]]],
          ['inner', Inner, []],
          ['list', [W.arrayKind, Inner, 4], [[W.sizeKind, 64]]],
          [
            'color',
            vec3f,
            [
              [W.locationKind, 0],
              [W.interpolateKind, 'flat', 'either'],
            ],
          ],
          ['uv', vec3f, [[W.interpolateKind, 'linear']]],
          ['position', [W.vec4Kind, W.f32], [[W.builtinKind, 'position'], W.invariant]],
          ['rest', [W.arrayKind, W.u32, 0], []],
        ],
      ];

      const result = flattenWgsl({ roots: [Boid], enables: [] }, createFlattenState('strict'));
      expect(result.code).toMatchInlineSnapshot(`
        "struct Inner {
          a: f32,
        }

        struct Boid {
          @align(16) pos: vec3f,
          inner: Inner,
          @size(64) list: array<Inner, 4>,
          @location(0) @interpolate(flat, either) color: vec3f,
          @interpolate(linear) uv: vec3f,
          @builtin(position) @invariant position: vec4f,
          rest: array<u32>,
        }"
      `);
      expect(result.declarations.map((d) => d.name)).toStrictEqual(['Inner', 'Boid']);
    });

    it('throws when a type that has no WGSL spelling has to be spelled out', () => {
      const FrexpResult: W.IntrinsicTypeNode = [
        W.intrinsicTypeKind,
        struct('__frexp_result_f32', [
          ['fract', W.f32],
          ['exp', W.i32],
        ]),
      ];

      expect(() =>
        flatten([[W.globalVarKind, FrexpResult, 'r', 'private', undefined, undefined, []]]),
      ).toThrowErrorMatchingInlineSnapshot(
        `[Error: The type '__frexp_result_f32' cannot be spelled out in WGSL, it can only be inferred (e.g. 'let r = frexp(x);')]`,
      );
      expect(() =>
        flatten([[W.globalVarKind, W.abstractInt, 'c', 'private', undefined, undefined, []]]),
      ).toThrow('abstractInt has no representation in WGSL');

      // Inferred from the initializer, so it's never spelled out
      const x = param(W.f32, 'x');
      const main = fn(
        'main',
        [x],
        [let_(FrexpResult, 'r', [W.builtinCallKind, FrexpResult, 'frexp', [x]])],
      );
      expect(flatten([main])).toMatchInlineSnapshot(`
        "fn main(x: f32) {
          let r = frexp(x);
        }"
      `);
    });

    it('needs the f16 extension for buffer sizes that are not a multiple of 4', () => {
      const scratch: W.GlobalVarDecl = [
        W.globalVarKind,
        [W.bufferKind, 6],
        'scratch',
        'workgroup',
        undefined,
        undefined,
        [],
      ];

      expect(() => flatten([scratch])).toThrowErrorMatchingInlineSnapshot(
        `[Error: d.buffer(6) needs the 'f16' extension, without it buffer sizes have to be a multiple of 4.]`,
      );
      expect(flattenWgsl({ roots: [scratch], enables: ['f16'] }, createFlattenState('strict')).code)
        .toMatchInlineSnapshot(`
        "enable f16;

        var<workgroup> scratch: buffer<6>;"
      `);
    });
  });

  describe('global declarations', () => {
    it('declares variables, constants and overrides', () => {
      const group0: W.GroupAttributeNode = [W.groupKind, 0];
      const group1: W.GroupAttributeNode = [W.groupKind, 1];
      const roots: W.GlobalDecl[] = [
        [
          W.globalVarKind,
          vec3f,
          'uni',
          'uniform',
          undefined,
          undefined,
          [group0, [W.bindingKind, 0]],
        ],
        [
          W.globalVarKind,
          [W.arrayKind, W.f32, 0],
          'values',
          'storage',
          'read',
          undefined,
          [group0, [W.bindingKind, 1]],
        ],
        [
          W.globalVarKind,
          [W.arrayKind, W.f32, 0],
          'result',
          'storage',
          'read_write',
          undefined,
          [group0, [W.bindingKind, 2]],
        ],
        [W.globalVarKind, W.f32, 'counter', 'private', undefined, f(0), []],
        [W.globalVarKind, [W.arrayKind, W.u32, 64], 'tile', 'workgroup', undefined, undefined, []],
        [W.globalVarKind, W.u32, 'imm', 'immediate', undefined, undefined, []],
        [
          W.globalVarKind,
          [W.texture2dKind, W.f32],
          'tex',
          'handle',
          undefined,
          undefined,
          [group1, [W.bindingKind, 0]],
        ],
        [
          W.globalVarKind,
          W.sampler,
          'samp',
          undefined,
          undefined,
          undefined,
          [group1, [W.bindingKind, 1]],
        ],
        globalConst(W.f32, 'PI', f(3.14)),
        [W.overrideKind, W.f32, 'gain', f(1), []],
        [W.overrideKind, W.u32, 'count', undefined, []],
      ];

      expect(flatten(roots)).toMatchInlineSnapshot(`
        "@group(0) @binding(0) var<uniform> uni: vec3f;

        @group(0) @binding(1) var<storage, read> values: array<f32>;

        @group(0) @binding(2) var<storage, read_write> result: array<f32>;

        var<private> counter: f32 = 0f;

        var<workgroup> tile: array<u32, 64>;

        var<immediate> imm: u32;

        @group(1) @binding(0) var tex: texture_2d<f32>;

        @group(1) @binding(1) var samp: sampler;

        const PI: f32 = 3.14f;

        override gain: f32 = 1f;

        override count: u32;"
      `);
    });

    it('declares the module-scope constructs of parsed WGSL', () => {
      const capacity: W.OverrideDecl = [
        W.overrideKind,
        W.u32,
        'capacity',
        u(16),
        [[W.attributeKind, 'id', [lit(W.abstractInt, 0)]]],
      ];
      const n = globalConst(W.abstractInt, 'N', lit(W.abstractInt, 4));
      const half = globalConst(W.abstractFloat, 'HALF', lit(W.abstractFloat, 0.5));
      const items: W.GlobalVarDecl = [
        W.globalVarKind,
        [W.arrayExprKind, W.f32, capacity],
        'items',
        'workgroup',
        undefined,
        undefined,
        [],
      ];
      const x = param(W.f32, 'x');
      const id = fn(
        'id',
        [x],
        [
          [
            W.returnKind,
            [
              W.binaryKind,
              W.bool,
              '<',
              x,
              [W.externalValueKind, W.f32, [W.externalNameKind, 'LIMIT']],
              true,
            ],
          ],
        ],
        { returnType: W.bool, attributes: [[W.attributeKind, 'must_use', []]] },
      );

      const result = flattenWgsl(
        {
          roots: [
            [
              W.directiveKind,
              'requires',
              ['readonly_and_readwrite_storage_textures', 'packed_4x8_integer_dot_product'],
            ],
            [W.directiveKind, 'diagnostic', ['off', 'derivative_uniformity']],
            [W.aliasKind, vec3f, 'Color'],
            n,
            half,
            items,
            [W.constAssertKind, bin('>', n, lit(W.abstractInt, 0))],
            id,
          ],
          enables: [],
        },
        createFlattenState('strict'),
      );

      expect(result.code).toMatchInlineSnapshot(`
        "requires readonly_and_readwrite_storage_textures, packed_4x8_integer_dot_product;

        diagnostic(off, derivative_uniformity);

        alias Color = vec3f;

        const N = 4;

        const HALF = 0.5;

        @id(0) override capacity: u32 = 16u;

        var<workgroup> items: array<f32, capacity>;

        const_assert (N > 0);

        @must_use fn id(x: f32) -> bool {
          return x < LIMIT;
        }"
      `);
      expect(result.declarations.map((d) => d.name)).toStrictEqual([
        undefined,
        undefined,
        'Color',
        'N',
        'HALF',
        'capacity',
        'items',
        undefined,
        'id',
      ]);
    });

    it('throws on bind group indices that were never assigned', () => {
      const decl: W.GlobalVarDecl = [
        W.globalVarKind,
        W.f32,
        'x',
        'uniform',
        undefined,
        undefined,
        [
          [W.groupKind, -1],
          [W.bindingKind, 0],
        ],
      ];
      expect(() => flatten([decl])).toThrow('bind group index');
    });

    it('declares functions with attributes', () => {
      const pos = param([W.vec4Kind, W.f32], 'pos', [[W.builtinKind, 'position']]);
      const uv = param([W.vec2Kind, W.f32], 'uv', [[W.locationKind, 0]]);
      const frag = fn('main', [pos, uv], [[W.returnKind, pos]], {
        returnType: [W.vec4Kind, W.f32],
        attributes: [W.fragment],
        returnAttributes: [[W.locationKind, 0]],
      });
      const compute = fn('cs', [], [], {
        attributes: [W.compute, [W.workgroupSizeKind, 8, 8]],
      });
      const compute3d = fn('cs3', [], [], {
        attributes: [W.compute, [W.workgroupSizeKind, 4, 4, 4]],
      });
      const compute1d = fn('cs1', [], [], { attributes: [W.compute, [W.workgroupSizeKind, 64]] });
      const vert = fn('vs', [], [], { attributes: [W.vertex] });

      expect(flatten([frag, compute, compute3d, compute1d, vert])).toMatchInlineSnapshot(`
        "@fragment fn main(@builtin(position) pos: vec4f, @location(0) uv: vec2f) -> @location(0) vec4f {
          return pos;
        }

        @compute @workgroup_size(8, 8) fn cs() {}

        @compute @workgroup_size(4, 4, 4) fn cs3() {}

        @compute @workgroup_size(64) fn cs1() {}

        @vertex fn vs() {}"
      `);
    });

    it('drops a trailing `return;` from function bodies', () => {
      const x = param(W.bool, 'x');
      const main = fn(
        'main',
        [x],
        [[W.ifKind, x, block([W.returnKind]), undefined], [W.returnKind]],
      );
      const empty = fn('empty', [], [[W.returnKind]]);

      expect(flatten([main, empty])).toMatchInlineSnapshot(`
        "fn main(x: bool) {
          if (x) {
            return;
          }
        }

        fn empty() {}"
      `);
    });
  });

  describe('expressions', () => {
    it('spells literals like the old generator did', () => {
      const literals: [W.TypeNode, number | boolean, string][] = [
        [W.abstractInt, 1, '1'],
        [W.abstractInt, -12, '-12'],
        [W.abstractFloat, 1, '1.'],
        [W.abstractFloat, 1.5, '1.5'],
        [W.f32, 1, '1f'],
        [W.f32, 0.1, '0.1f'],
        [W.f32, 1e-7, '1e-7f'],
        [W.f32, 1234567890000, '1234567890000f'],
        [W.f32, 1e20, '1e+20f'],
        [W.f16, 0.5, '0.5h'],
        [W.i32, -3, '-3i'],
        [W.u32, 2, '2u'],
        [W.bool, true, 'true'],
        [W.bool, false, 'false'],
      ];

      const main = fn(
        'main',
        [],
        literals.map(([type, value], i) => let_(type, `a${i}`, lit(type, value))),
      );

      expect(flatten([main])).toBe(
        `fn main() {\n${literals.map(([, , spelled], i) => `  let a${i} = ${spelled};\n`).join('')}}`,
      );
    });

    it('throws on literals that are not finite', () => {
      expect(() => flatten([globalConst(W.f32, 'x', f(Number.POSITIVE_INFINITY))])).toThrow(
        "Value 'Infinity' (f32) cannot be resolved due to WGSL's Finite Math Assumption",
      );
    });

    it('flattens every kind of expression', () => {
      const a = param(W.f32, 'a');
      const v = param(vec3f, 'v');
      const fnPtr: W.PtrTypeNode = [W.ptrKind, 'function', W.f32, 'read_write'];
      const p = param(fnPtr, 'p');
      const c = let_(vec3f, 'c', [W.constructKind, vec3f, [a, f(1), f(2)]]);
      const main = fn(
        'main',
        [a, v, p],
        [
          c,
          let_(W.f32, 'neg', [W.unaryKind, W.f32, '-', a]),
          let_(W.bool, 'not', [W.unaryKind, W.bool, '!', bin('>', a, f(0))]),
          let_(W.u32, 'inv', [W.unaryKind, W.u32, '~', u(1)]),
          let_(W.f32, 'sum', bin('*', bin('+', a, f(1), W.f32), a, W.f32)),
          let_(W.bool, 'logic', bin('&&', bin('>', a, f(0)), bin('<', a, f(1)))),
          let_(W.bool, 'either', bin('||', bin('==', a, f(0)), bin('!=', a, f(1)))),
          let_(W.u32, 'bits', bin('<<', bin('&', u(1), u(3), W.u32), u(2), W.u32)),
          let_(W.f32, 's', [W.builtinCallKind, W.f32, 'sin', [a]]),
          let_(W.f32, 'mx', [W.builtinCallKind, W.f32, 'max', [a, f(1)]]),
          let_(W.u32, 'b', [W.builtinCallKind, W.u32, 'bitcast', [a]]),
          let_([W.vec2Kind, W.f32], 'sw', [W.swizzleKind, [W.vec2Kind, W.f32], v, 'xy']),
          let_(W.f32, 'el', [W.indexKind, W.f32, v, lit(W.i32, 1)]),
          let_(W.f32, 'd', [W.derefKind, W.f32, p]),
          let_(fnPtr, 'r', [W.addressOfKind, fnPtr, c]),
          let_(W.f32, 'raw', [W.rawExprKind, W.f32, ['myExternal(', a, ', ', vec3f, ')']]),
          [W.returnKind, [W.memberKind, W.f32, [W.rawExprKind, vec3f, ['someStruct']], 'x']],
        ],
        { returnType: W.f32 },
      );

      expect(flatten([main])).toMatchInlineSnapshot(`
        "fn main(a: f32, v: vec3f, p: ptr<function, f32>) -> f32 {
          let c = vec3f(a, 1f, 2f);
          let neg = -(a);
          let not = !((a > 0f));
          let inv = ~1u;
          let sum = ((a + 1f) * a);
          let logic = ((a > 0f) && (a < 1f));
          let either = ((a == 0f) || (a != 1f));
          let bits = ((1u & 3u) << 2u);
          let s = sin(a);
          let mx = max(a, 1f);
          let b = bitcast<u32>(a);
          let sw = v.xy;
          let el = v[1i];
          let d = (*p);
          let r = (&c);
          let raw = myExternal(a, vec3f);
          return someStruct.x;
        }"
      `);
    });

    it('calls functions, emitting them on demand', () => {
      const x = param(W.f32, 'x');
      const double = fn('double', [x], [[W.returnKind, bin('*', x, f(2), W.f32)]], {
        returnType: W.f32,
      });
      const y = param(W.f32, 'y');
      const half = fn('half', [y], [[W.returnKind, bin('/', y, f(2), W.f32)]], {
        returnType: W.f32,
      });
      const main = fn('main', [], [call(double, [call(half, [f(1)], W.f32)], W.f32)]);

      expect(flatten([main])).toMatchInlineSnapshot(`
        "fn half(y: f32) -> f32 {
          return (y / 2f);
        }

        fn double(x: f32) -> f32 {
          return (x * 2f);
        }

        fn main() {
          double(half(1f));
        }"
      `);
    });
  });

  describe('statements', () => {
    it('flattens every kind of statement', () => {
      const n = param(W.u32, 'n');
      const x = var_(W.u32, 'x', u(0));
      const i = var_(W.u32, 'i', u(0));
      const y = let_(W.u32, 'y', x);
      const rawFn: W.RawDecl = [W.rawDeclKind, W.voidType, undefined, ['fn rawFn(v: u32) {}']];

      const main = fn(
        'main',
        [n],
        [
          x,
          var_(W.f32, 'uninit'),
          [W.constKind, W.u32, 'k', u(3)],
          assign(x, u(1), '+='),
          [W.incrementKind, x],
          [W.decrementKind, x],
          assign(undefined, n),
          [W.ifKind, bin('>', x, u(1)), block(assign(x, u(2))), block(assign(x, u(3)))],
          [W.ifKind, bin('==', x, u(0)), block(), block()],
          [
            W.ifKind,
            bin('==', x, u(1)),
            block([W.returnKind]),
            // A JS `else if`, as the generator shapes it
            block([W.ifKind, bin('==', x, u(2)), block(W.discardStmt), undefined]),
          ],
          [
            W.ifKind,
            bin('==', x, u(3)),
            block(W.discardStmt),
            // A WGSL `else if`
            [W.ifKind, bin('==', x, u(4)), block(W.discardStmt), block(W.discardStmt)],
          ],
          [W.constAssertKind, bin('>', u(1), u(0))],
          [
            W.attributedStmtKind,
            [[W.attributeKind, 'diagnostic', ['off', 'derivative_uniformity']]],
            [W.ifKind, bin('>', x, u(0)), block(W.discardStmt), undefined],
          ],
          [W.attributedStmtKind, [], block()],
          [W.forKind, i, bin('<', i, n), [W.incrementKind, i], block(W.continueStmt)],
          [W.forKind, undefined, undefined, undefined, block(W.breakStmt)],
          [W.whileKind, bin('<', x, u(10)), block()],
          [W.loopKind, block([W.incrementKind, x]), block([W.breakIfKind, bin('>', x, u(5))])],
          [W.loopKind, block(), undefined],
          block(y),
          block(),
          [W.commentKind, 'a comment'],
          W.blankLineStmt,
          [W.useKind, rawFn],
          [W.rawStmtKind, ['rawFn(', x, ');']],
          [
            W.switchKind,
            x,
            [
              [[u(0), u(1)], block(assign(x, u(1)), W.breakStmt)],
              // Statements that emit nothing still take up a line in cases
              [[u(2)], block([W.useKind, rawFn])],
              [[undefined], block()],
            ],
          ],
          [
            W.switchKind,
            n,
            [
              [[u(0)], block()],
              [[undefined, u(1)], block(assign(x, u(2)))],
            ],
          ],
          [W.returnKind],
        ],
      );

      expect(flatten([main])).toMatchInlineSnapshot(`
        "fn rawFn(v: u32) {}

        fn main(n: u32) {
          var x = 0u;
          var uninit: f32;
          const k = 3u;
          x += 1u;
          x++;
          x--;
          _ = n;
          if ((x > 1u)) {
            x = 2u;
          }
          else {
            x = 3u;
          }
          if ((x == 0u)) {}
          if ((x == 1u)) {
            return;
          }
          else {
            if ((x == 2u)) {
              discard;
            }
          }
          if ((x == 3u)) {
            discard;
          }
          else if ((x == 4u)) {
            discard;
          }
          else {
            discard;
          }
          const_assert (1u > 0u);
          @diagnostic(off, derivative_uniformity) if ((x > 0u)) {
            discard;
          }
          for (var i = 0u; (i < n); i++) {
            continue;
          }
          for (; ; ) {
            break;
          }
          while ((x < 10u)) {}
          loop {
            x++;
            continuing {
              break if (x > 5u);
            }
          }
          loop {}
          {
            let y = x;
          }
          // a comment

          rawFn(x);
          switch x {
            case 0u, 1u: {
              x = 1u;
              break;
            }
            case 2u: {

            }
            case default: {

            }
          }
          switch n {
            case 0u: {

            }
            case default, 1u: {
              x = 2u;
            }
          }
        }"
      `);
    });

    it('flattens statements in raw code without indentation and without the semicolon', () => {
      const x = var_(W.u32, 'x', u(0));
      const main = fn(
        'main',
        [],
        [x, [W.rawStmtKind, ['for (;;) { ', assign(x, u(1)), '; break; }']]],
      );

      expect(flatten([main])).toMatchInlineSnapshot(`
        "fn main() {
          var x = 0u;
          for (;;) { x = 1u; break; }
        }"
      `);
    });
  });

  describe('naming', () => {
    it('gives clashing global declarations unique names', () => {
      const roots: W.GlobalDecl[] = [
        struct('Boid', [['a', W.f32]]),
        struct('Boid', [['b', W.f32]]),
        globalConst(W.f32, 'var', f(1)),
        globalConst(W.f32, 'sin', f(1)),
        globalConst(W.f32, 'my-const', f(1)),
        globalConst(W.f32, '__x', f(1)),
        globalConst(W.f32, undefined, f(1)),
        globalConst(W.f32, 'Boid', f(1)),
      ];

      const result = flattenWgsl({ roots, enables: [] }, createFlattenState('strict'));
      expect(result.declarations.map((d) => d.name)).toStrictEqual([
        'Boid',
        'Boid_1',
        'var_1',
        'sin_1',
        'myconst',
        'item',
        'item_1',
        'Boid_2',
      ]);
    });

    it('gives locals their hint, unless it is taken', () => {
      const x = globalConst(W.f32, 'x', f(1));
      const a = param(W.f32, 'a');
      const main = fn(
        'main',
        [a],
        [
          // `x` is named after the local, since references to globals are deferred
          let_(W.f32, 'b', x),
          let_(W.f32, 'x', f(2)),
          let_(W.f32, 'a', f(3)),
          let_(W.f32, 'loop', f(4)),
          let_(W.f32, 'sin', f(5)),
          let_(W.f32, 'not valid', f(6)),
          let_(W.f32, undefined, f(7)),
          let_(W.f32, 'y', f(8)),
          block(let_(W.f32, 'y', f(9))),
          block(let_(W.f32, 'z', f(10))),
          block(let_(W.f32, 'z', f(11))),
          let_(W.f32, 'main', f(12)),
        ],
      );

      expect(flatten([main])).toMatchInlineSnapshot(`
        "const x: f32 = 1f;

        fn main(a: f32) {
          let b = x;
          let x_1 = 2f;
          let a_1 = 3f;
          let loop_1 = 4f;
          let sin_1 = 5f;
          let not_valid = 6f;
          let item = 7f;
          let y = 8f;
          {
            let y_1 = 9f;
          }
          {
            let z = 10f;
          }
          {
            let z = 11f;
          }
          let main_1 = 12f;
        }"
      `);
    });

    it('avoids the locals of every function being flattened when naming globals', () => {
      const helper = fn('helper', [], [let_(W.f32, 'tmp', f(1))]);
      const tmp = globalConst(W.f32, 'tmp', f(2));
      const user = fn('user', [], [let_(W.f32, 'value', tmp)]);
      const main = fn(
        'main',
        [],
        [
          let_(W.f32, 'tmp', f(0)),
          let_(W.f32, 'helper', f(0)),
          // Locals of other functions don't clash
          call(helper),
          let_(W.f32, 'value', f(0)),
          call(user),
        ],
      );

      expect(flatten([main])).toMatchInlineSnapshot(`
        "fn helper_1() {
          let tmp = 1f;
        }

        const tmp_1: f32 = 2f;

        fn user() {
          let value = tmp_1;
        }

        fn main() {
          let tmp = 0f;
          let helper = 0f;
          helper_1();
          let value = 0f;
          user();
        }"
      `);
    });

    it('defers references to globals in calls, constructors and local declarations', () => {
      // Mirrors the resolution of `d.buffer` in tests/wgslBuffer.test.ts
      const meshVar: W.GlobalVarDecl = [
        W.globalVarKind,
        [W.bufferKind, 0],
        'mesh',
        'storage',
        'read',
        undefined,
        [
          [W.groupKind, 1],
          [W.bindingKind, 0],
        ],
      ];
      const scratch: W.GlobalVarDecl = [
        W.globalVarKind,
        [W.bufferKind, 1024],
        'scratch',
        'workgroup',
        undefined,
        undefined,
        [],
      ];
      const packet: W.GlobalVarDecl = [
        W.globalVarKind,
        [W.bufferKind, 256],
        'packet',
        'storage',
        'read_write',
        undefined,
        [
          [W.groupKind, 0],
          [W.bindingKind, 0],
        ],
      ];
      const storagePtr = (inner: W.TypeNode, access: W.AccessMode): W.PtrTypeNode => [
        W.ptrKind,
        'storage',
        inner,
        access,
      ];
      const fill = fn('fill', [param(storagePtr([W.bufferKind, 0], 'read_write'), '_arg_0')], []);
      const main = fn(
        'main',
        [],
        [
          let_(storagePtr([W.bufferKind, 0], 'read'), 'mesh', [
            W.addressOfKind,
            storagePtr([W.bufferKind, 0], 'read'),
            meshVar,
          ]),
          let_([W.ptrKind, 'workgroup', [W.bufferKind, 1024], 'read_write'], 'local', [
            W.addressOfKind,
            [W.ptrKind, 'workgroup', [W.bufferKind, 1024], 'read_write'],
            scratch,
          ]),
          call(fill, [[W.addressOfKind, storagePtr([W.bufferKind, 256], 'read_write'), packet]]),
        ],
        { attributes: [W.compute, [W.workgroupSizeKind, 1]] },
      );

      expect(flatten([main])).toMatchInlineSnapshot(`
        "@group(1) @binding(0) var<storage, read> mesh_1: buffer;

        var<workgroup> scratch: buffer<1024>;

        fn fill(_arg_0: ptr<storage, buffer, read_write>) {}

        @group(0) @binding(0) var<storage, read_write> packet: buffer<256>;

        @compute @workgroup_size(1) fn main() {
          let mesh = (&mesh_1);
          let local = (&scratch);
          fill((&packet));
        }"
      `);
    });

    it('defers references to globals in every operation that combines operands', () => {
      const vec3i: W.VectorTypeNode = [W.vec3Kind, W.i32];
      const getter = (name: string) =>
        fn(name, [], [[W.returnKind, lit(W.i32, 0)]], { returnType: W.i32 });
      const [getA, getB, getC] = [getter('getA'), getter('getB'), getter('getC')];
      const source = globalConst(vec3i, 'source', [W.constructKind, vec3i, []]);
      const k = globalConst(W.i32, 'k', lit(W.i32, 1));
      const m = globalConst(W.i32, 'm', lit(W.i32, 2));
      const main = fn(
        'main',
        [],
        [
          let_(W.i32, 'el', [
            W.indexKind,
            W.i32,
            [W.swizzleKind, vec3i, source, 'zyx'],
            call(getA, [], W.i32),
          ]),
          let_(W.i32, 'sum', bin('+', k, call(getB, [], W.i32), W.i32)),
          let_(W.i32, 'mx', [W.builtinCallKind, W.i32, 'max', [m, call(getC, [], W.i32)]]),
        ],
      );

      const result = flattenWgsl({ roots: [main], enables: [] }, createFlattenState('strict'));
      expect(result.declarations.map((d) => d.name)).toStrictEqual([
        'getA',
        'source',
        'getB',
        'k',
        'getC',
        'm',
        'main',
      ]);
      expect(result.declarations.at(-1)?.code).toMatchInlineSnapshot(`
        "fn main() {
          let el = source.zyx[getA()];
          let sum = (k + getB());
          let mx = max(m, getC());
        }"
      `);
    });

    it('names deferred arguments after the constructed struct', () => {
      const pos = globalConst(vec3f, 'pos', [W.constructKind, vec3f, [f(1), f(2), f(3)]]);
      const Boid = struct('Boid', [
        ['pos', vec3f],
        ['vel', vec3f],
      ]);
      const main = fn(
        'main',
        [],
        [let_(Boid, 'b', [W.constructKind, Boid, [pos, [W.constructKind, vec3f, []]]])],
      );

      expect(flatten([main])).toMatchInlineSnapshot(`
        "struct Boid {
          pos: vec3f,
          vel: vec3f,
        }

        const pos: vec3f = vec3f(1f, 2f, 3f);

        fn main() {
          let b = Boid(pos, vec3f());
        }"
      `);
    });

    it('uses a suffix counter shared by the whole flattening with the random strategy', () => {
      const Boid = struct('Boid', [['a', W.f32]]);
      const b = param(Boid, 'b');
      const main = fn('main', [b], [let_(W.f32, 'x', f(1)), block(let_(W.f32, 'x', f(2)))]);

      expect(flatten([main], createFlattenState('random'))).toMatchInlineSnapshot(`
        "struct Boid_2 {
          a: f32,
        }

        fn main_0(b: Boid_2) {
          let x = 1f;
          {
            let x_1 = 2f;
          }
        }"
      `);
    });
  });

  describe('order of declarations', () => {
    it('emits dependencies of the body before parameter and return types', () => {
      const Param = struct('Param', [['a', W.f32]]);
      const Ret = struct('Ret', [['a', W.f32]]);
      const Local = struct('Local', [['a', W.f32]]);
      const helper = fn('helper', [], []);
      const p = param(Param, 'p');
      const main = fn(
        'main',
        [p],
        [
          let_(Local, 'l', [W.constructKind, Local, [f(1)]]),
          call(helper),
          [W.returnKind, [W.constructKind, Ret, [f(1)]]],
        ],
        { returnType: Ret },
      );

      const result = flattenWgsl({ roots: [main], enables: [] }, createFlattenState('strict'));
      expect(result.declarations.map((d) => d.name)).toStrictEqual([
        'Local',
        'helper',
        'Ret',
        'Param',
        'main',
      ]);
    });

    it('emits every declaration once', () => {
      const Boid = struct('Boid', [['a', W.f32]]);
      const b = param(Boid, 'b');
      const helper = fn('helper', [b], []);
      const c = param(Boid, 'c');
      const main = fn('main', [c], [call(helper, [c]), call(helper, [c])]);

      expect(flatten([main, helper, Boid])).toMatchInlineSnapshot(`
        "struct Boid {
          a: f32,
        }

        fn helper(b: Boid) {}

        fn main(c: Boid) {
          helper(c);
          helper(c);
        }"
      `);
    });
  });

  describe('raw declarations', () => {
    it('names raw declarations that reference themselves', () => {
      const Boid = struct('Boid', [['a', W.f32]]);
      const parts: (string | W.Node)[] = [];
      const make: W.RawDecl = [W.rawDeclKind, Boid, 'make', parts];
      parts.push('fn ', make, '() -> ', Boid, ' { return ', Boid, '(1); }');

      const uses: W.RawDecl = [
        W.rawDeclKind,
        W.voidType,
        'ignored',
        ['// uses ', make, ' and ', [W.externalNameKind, 'External']],
      ];

      const result = flattenWgsl(
        { roots: [uses, struct('make', [])], enables: [] },
        createFlattenState('strict'),
      );
      expect(result.code).toMatchInlineSnapshot(`
        "struct Boid {
          a: f32,
        }

        fn make() -> Boid { return Boid(1); }

        // uses make and External

        struct make_1 {
        }"
      `);
      expect(result.declarations.map((d) => d.name)).toStrictEqual([
        'Boid',
        'make',
        undefined,
        'make_1',
      ]);
    });

    it('calls raw functions', () => {
      const parts: (string | W.Node)[] = [];
      const add: W.RawDecl = [W.rawDeclKind, W.f32, 'add', parts];
      parts.push('fn ', add, '(a: f32, b: f32) -> f32 { return a + b; }');
      const main = fn('main', [], [call(add, [f(1), f(2)], W.f32)]);

      expect(flatten([main])).toMatchInlineSnapshot(`
        "fn add(a: f32, b: f32) -> f32 { return a + b; }

        fn main() {
          add(1f, 2f);
        }"
      `);
    });
  });

  describe('modules', () => {
    it('keeps naming state across flattenings', () => {
      const state = createFlattenState('strict');
      const Boid = struct('Boid', [['a', W.f32]]);

      const first = flattenWgsl({ roots: [Boid], enables: [] }, state);
      expect(first.declarations).toStrictEqual([
        { name: 'Boid', code: 'struct Boid {\n  a: f32,\n}' },
      ]);
      expect(state.names.get(Boid)).toBe('Boid');

      const b = param(Boid, 'b');
      const main = fn('main', [b], [let_(W.f32, 'Boid', f(1))]);
      const second = flattenWgsl({ roots: [main, struct('Boid', [])], enables: [] }, state);
      expect(second.code).toMatchInlineSnapshot(`
        "fn main(b: Boid) {
          let Boid_1 = 1f;
        }

        struct Boid_1 {
        }"
      `);
      expect(second.declarations.map((d) => d.name)).toStrictEqual(['main', 'Boid_1']);
      expect([...state.takenGlobalNames]).toStrictEqual(['Boid', 'main', 'Boid_1']);
    });

    it('prepends enables and appends the template', () => {
      const Boid = struct('Boid', [['a', W.f32]]);
      const Other = struct('Other', [['b', W.f16]]);
      const result = flattenWgsl(
        {
          roots: [Boid],
          enables: ['f16', 'subgroups'],
          template: ['\nfn main() { var b: ', Boid, ' = ', Other, '(); }'],
        },
        createFlattenState('strict'),
      );

      expect(result.code).toMatchInlineSnapshot(`
        "enable f16;
        enable subgroups;

        struct Boid {
          a: f32,
        }

        struct Other {
          b: f16,
        }
        fn main() { var b: Boid = Other(); }"
      `);
      expect(result.declarations.map((d) => d.name)).toStrictEqual(['Boid', 'Other']);
    });

    it('flattens a module with only a template', () => {
      const Boid = struct('Boid', [['a', W.f32]]);
      const result = flattenWgsl(
        { roots: [], enables: [], template: ['fn foo() { var v: ', Boid, '; }'] },
        createFlattenState('strict'),
      );
      expect(result.code).toMatchInlineSnapshot(`
        "struct Boid {
          a: f32,
        }fn foo() { var v: Boid; }"
      `);
    });

    it('flattens an empty module', () => {
      expect(flattenWgsl({ roots: [], enables: [] }, createFlattenState('strict'))).toStrictEqual({
        code: '',
        declarations: [],
      });
    });
  });
});
