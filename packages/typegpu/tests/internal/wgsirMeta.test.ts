import { describe, expect, it } from 'vitest';
import * as ir from '../../src/wgsir/index.ts';
import {
  assertValidModule,
  assertValidNode,
  forEachChild,
  type Kind,
  LAYOUT,
  mapChildren,
} from '../../src/wgsir/meta.ts';
import { sourceOf, withSource } from '../../src/wgsir/source.ts';
import { entryPointOf } from '../../src/wgsir/entryIo.ts';

const vec3f = [ir.vec3Kind, ir.f32] as const;
const vec4f = [ir.vec4Kind, ir.f32] as const;
const one: ir.LiteralNode = [ir.literalKind, ir.f32, 1];
const two: ir.LiteralNode = [ir.literalKind, ir.f32, 2];
const zeroI: ir.LiteralNode = [ir.literalKind, ir.i32, 0];
const n: ir.LiteralNode = [ir.literalKind, ir.i32, 8];
const yes: ir.LiteralNode = [ir.literalKind, ir.bool, true];
const capacity: ir.OverrideDecl = [
  ir.overrideKind,
  ir.u32,
  'capacity',
  undefined,
  [[ir.idKind, 0]],
];
const boid: ir.StructTypeNode = [
  ir.structKind,
  'Boid',
  [
    ['pos', vec3f, []],
    ['vel', vec3f, [[ir.alignKind, 16]]],
  ],
];
const x: ir.ParamDecl = [ir.paramKind, ir.f32, 'x', []];
const i: ir.VarDecl = [ir.varKind, ir.i32, 'i', zeroI];
const emptyBlock: ir.BlockNode = [ir.blockKind, []];
const ifStmt: ir.IfNode = [ir.ifKind, yes, emptyBlock, undefined];
const clause: ir.CaseClauseNode = [ir.caseClauseKind, true, [], emptyBlock];
const sum: ir.BinaryNode = [ir.binaryKind, ir.f32, '+', x, one];
const addFn: ir.FnDecl = [
  ir.fnKind,
  ir.f32,
  'add',
  [x],
  [ir.blockKind, [[ir.returnKind, sum]]],
  [],
  [],
];
const rawFn: ir.RawDecl = [
  ir.rawDeclKind,
  ir.f32,
  'twice',
  'wgsl',
  ['fn ', ir.rawSelf, '(a: f32) -> f32 { return a * 2; }'],
];
const group: ir.GroupAttributeNode = [ir.groupKind, undefined];
const binding: ir.BindingAttributeNode = [ir.bindingKind, undefined];
const boids: ir.GlobalVarDecl = [
  ir.globalVarKind,
  [ir.arrayKind, boid, 0],
  'boids',
  undefined,
  [group, binding],
  'storage',
  'read_write',
];

/** One valid node per kind. Typed so that a new kind without an example is a type error. */
const examples: Record<Kind, unknown> = {
  [ir.abstractInt]: ir.abstractInt,
  [ir.abstractFloat]: ir.abstractFloat,
  [ir.f32]: ir.f32,
  [ir.i32]: ir.i32,
  [ir.u32]: ir.u32,
  [ir.f16]: ir.f16,
  [ir.bool]: ir.bool,
  [ir.voidType]: ir.voidType,
  [ir.unknownType]: ir.unknownType,
  [ir.unresolvedType]: ir.unresolvedType,
  [ir.vec2Kind]: [ir.vec2Kind, ir.abstractInt],
  [ir.vec3Kind]: vec3f,
  [ir.vec4Kind]: [ir.vec4Kind, ir.u32],
  [ir.mat2x2Kind]: [ir.mat2x2Kind, ir.abstractFloat],
  [ir.mat2x3Kind]: [ir.mat2x3Kind, ir.f32],
  [ir.mat2x4Kind]: [ir.mat2x4Kind, ir.f32],
  [ir.mat3x2Kind]: [ir.mat3x2Kind, ir.f32],
  [ir.mat3x3Kind]: [ir.mat3x3Kind, ir.f16],
  [ir.mat3x4Kind]: [ir.mat3x4Kind, ir.f32],
  [ir.mat4x2Kind]: [ir.mat4x2Kind, ir.f32],
  [ir.mat4x3Kind]: [ir.mat4x3Kind, ir.f32],
  [ir.mat4x4Kind]: [ir.mat4x4Kind, ir.f32],
  [ir.structKind]: boid,
  [ir.arrayKind]: [ir.arrayKind, ir.f32, capacity],
  [ir.atomicKind]: [ir.atomicKind, ir.u32],
  [ir.ptrKind]: [ir.ptrKind, 'function', ir.f32, 'read_write'],
  [ir.externalNameKind]: [ir.externalNameKind, 'LightSource'],
  [ir.intrinsicTypeKind]: [
    ir.intrinsicTypeKind,
    [
      ir.structKind,
      '__frexp_result_f32',
      [
        ['fract', ir.f32, []],
        ['exp', ir.i32, []],
      ],
    ],
  ],
  [ir.bufferKind]: [ir.bufferKind, 1024],
  [ir.texture1dKind]: [ir.texture1dKind, ir.f32],
  [ir.texture2dKind]: [ir.texture2dKind, ir.f32],
  [ir.texture2dArrayKind]: [ir.texture2dArrayKind, ir.i32],
  [ir.texture3dKind]: [ir.texture3dKind, ir.f32],
  [ir.textureCubeKind]: [ir.textureCubeKind, ir.f32],
  [ir.textureCubeArrayKind]: [ir.textureCubeArrayKind, ir.f32],
  [ir.textureMultisampled2dKind]: [ir.textureMultisampled2dKind, ir.u32],
  [ir.textureDepth2d]: ir.textureDepth2d,
  [ir.textureDepth2dArray]: ir.textureDepth2dArray,
  [ir.textureDepthCube]: ir.textureDepthCube,
  [ir.textureDepthCubeArray]: ir.textureDepthCubeArray,
  [ir.textureDepthMultisampled2d]: ir.textureDepthMultisampled2d,
  [ir.textureExternal]: ir.textureExternal,
  [ir.textureStorage1dKind]: [ir.textureStorage1dKind, 'r32float', 'write'],
  [ir.textureStorage2dKind]: [ir.textureStorage2dKind, 'rgba8unorm', 'write'],
  [ir.textureStorage2dArrayKind]: [ir.textureStorage2dArrayKind, 'rgba8unorm', 'read'],
  [ir.textureStorage3dKind]: [ir.textureStorage3dKind, 'r32uint', 'read_write'],
  [ir.sampler]: ir.sampler,
  [ir.samplerComparison]: ir.samplerComparison,

  [ir.alignKind]: [ir.alignKind, 16],
  [ir.sizeKind]: [
    ir.sizeKind,
    [ir.globalConstKind, ir.abstractInt, 'SIZE', [ir.literalKind, ir.abstractInt, 32]],
  ],
  [ir.locationKind]: [ir.locationKind, 0],
  [ir.interpolateKind]: [ir.interpolateKind, 'flat', 'either'],
  [ir.builtinKind]: [ir.builtinKind, 'position'],
  [ir.invariant]: ir.invariant,
  [ir.groupKind]: [ir.groupKind, 0],
  [ir.bindingKind]: [ir.bindingKind, 2],
  [ir.idKind]: [ir.idKind, 3],
  [ir.blendSrcKind]: [ir.blendSrcKind, 1],
  [ir.subgroupSizeKind]: [ir.subgroupSizeKind, 32],
  [ir.workgroupSizeKind]: [ir.workgroupSizeKind, 8, capacity, 1],
  [ir.diagnosticKind]: [ir.diagnosticKind, 'off', 'derivative_uniformity'],
  [ir.mustUse]: ir.mustUse,
  [ir.vertex]: ir.vertex,
  [ir.fragment]: ir.fragment,
  [ir.compute]: ir.compute,

  [ir.literalKind]: [ir.literalKind, ir.abstractInt, 9007199254740993n],
  [ir.constructKind]: [
    ir.constructKind,
    [ir.vec2Kind, ir.abstractInt],
    [
      [ir.literalKind, ir.abstractInt, 1],
      [ir.literalKind, ir.abstractInt, 2],
    ],
  ],
  [ir.unaryKind]: [ir.unaryKind, [ir.ptrKind, 'function', ir.i32, 'read_write'], '&', i],
  [ir.binaryKind]: sum,
  [ir.callKind]: [ir.callKind, ir.f32, addFn, [one]],
  [ir.builtinCallKind]: [ir.builtinCallKind, ir.u32, 'bitcast', [one]],
  [ir.memberKind]: [ir.memberKind, vec3f, [ir.indexKind, boid, boids, zeroI], 'pos'],
  [ir.swizzleKind]: [ir.swizzleKind, [ir.vec2Kind, ir.f32], [ir.constructKind, vec3f, []], 'xy'],
  [ir.indexKind]: [ir.indexKind, boid, boids, zeroI],
  [ir.rawExprKind]: [ir.rawExprKind, ir.f32, 'wgsl', ['my_fn(', x, ')']],
  [ir.externalValueKind]: [ir.externalValueKind, ir.f32, 'time'],
  [ir.paramKind]: x,
  [ir.overrideKind]: capacity,
  [ir.globalVarKind]: boids,
  [ir.globalConstKind]: [
    ir.globalConstKind,
    ir.abstractFloat,
    'PI',
    [ir.literalKind, ir.abstractFloat, Math.PI],
  ],
  [ir.letKind]: [ir.letKind, ir.f32, 'y', sum],
  [ir.varKind]: i,
  [ir.constKind]: [ir.constKind, ir.i32, 'n', n],

  [ir.blockKind]: [ir.blockKind, [i, [ir.incDecKind, '++', i]]],
  [ir.assignKind]: [ir.assignKind, '+=', i, n],
  [ir.incDecKind]: [ir.incDecKind, '--', i],
  [ir.ifKind]: [ir.ifKind, yes, emptyBlock, ifStmt],
  [ir.switchKind]: [ir.switchKind, n, [[ir.caseClauseKind, false, [zeroI], emptyBlock], clause]],
  [ir.loopKind]: [ir.loopKind, emptyBlock, [ir.blockKind, [[ir.breakIfKind, yes]]]],
  [ir.forKind]: [
    ir.forKind,
    i,
    [ir.binaryKind, ir.bool, '<', i, n],
    [ir.incDecKind, '++', i],
    [ir.blockKind, [ir.breakStmt, ir.continueStmt]],
  ],
  [ir.whileKind]: [ir.whileKind, yes, [ir.blockKind, [ir.discardStmt]]],
  [ir.breakStmt]: ir.breakStmt,
  [ir.breakIfKind]: [ir.breakIfKind, yes],
  [ir.continueStmt]: ir.continueStmt,
  [ir.returnKind]: [ir.returnKind, undefined],
  [ir.discardStmt]: ir.discardStmt,
  [ir.exprStmtKind]: [ir.exprStmtKind, [ir.callKind, ir.f32, addFn, [two]]],
  [ir.constAssertKind]: [ir.constAssertKind, yes],
  [ir.attributedStmtKind]: [
    ir.attributedStmtKind,
    [[ir.diagnosticKind, 'off', 'derivative_uniformity']],
    ifStmt,
  ],
  [ir.commentKind]: [ir.commentKind, 'unrolled iteration #0'],
  [ir.useKind]: [ir.useKind, rawFn],
  [ir.rawStmtKind]: [
    ir.rawStmtKind,
    'glsl',
    ['gl_Position = ', [ir.constructKind, vec4f, []], ';'],
  ],
  [ir.caseClauseKind]: clause,

  [ir.fnKind]: addFn,
  [ir.rawDeclKind]: rawFn,
  [ir.aliasKind]: [ir.aliasKind, vec3f, 'Color'],
  [ir.enableKind]: [ir.enableKind, 'f16'],
  [ir.requiresKind]: [ir.requiresKind, 'pointer_composite_access'],
  [ir.rawSelf]: ir.rawSelf,
};

const kindExports = Object.entries(ir).filter(
  ([name, value]) => typeof value === 'number' && !name.startsWith('TAG_'),
) as [string, number][];

describe('kind table', () => {
  it('has an entry for every kind, and kinds are unique', () => {
    for (const [name, kind] of kindExports) {
      expect(LAYOUT[kind], name).toBeTypeOf('string');
    }
    expect(new Set(kindExports.map(([, kind]) => kind)).size).toBe(kindExports.length);
    expect(Object.keys(LAYOUT).length).toBe(kindExports.length);
  });

  it('gives bare-number kinds an empty layout', () => {
    for (const [, kind] of kindExports) {
      const example = examples[kind as Kind];
      expect(typeof example === 'number', `kind ${kind}`).toBe(LAYOUT[kind] === '');
    }
  });

  it('puts every kind in the category its tag says', () => {
    for (const [name, kind] of kindExports) {
      const node = examples[kind as Kind] as ir.IRNode;
      expect(ir.kindOf(node), name).toBe(kind);
      if (kind < ir.TAG_ATTRIBUTE) {
        expect(ir.isType(node), name).toBe(true);
      } else if (kind < ir.TAG_EXPR) {
        expect(ir.isAttribute(node), name).toBe(true);
      } else if (kind < ir.TAG_STMT) {
        expect(ir.isExpr(node), name).toBe(true);
      }
    }
  });
});

describe('assertValidNode', () => {
  it.each(kindExports)('accepts the example of %s', (_, kind) => {
    // rawSelf is only valid among the parts of a raw declaration
    const node = kind === ir.rawSelf ? rawFn : examples[kind as Kind];
    if (kind === ir.unknownType) {
      // Only exists during generation
      expect(() => assertValidNode(node)).toThrow(/not known yet/);
      return;
    }
    expect(() => assertValidNode(node)).not.toThrow();
  });

  it('keeps the type of every expression at index 1', () => {
    for (const [name, kind] of kindExports) {
      const node = examples[kind as Kind] as ir.IRNode;
      if (ir.isExpr(node)) {
        expect(ir.isType(ir.typeOf(node)), name).toBe(true);
      }
    }
  });

  const malformed: [string, unknown, RegExp][] = [
    ['an unknown kind', [9999, ir.f32], /not a node/],
    ['a bare kind as a tuple', [ir.f32], /bare number/],
    ['a tuple kind as a bare number', ir.vec3Kind, /is a tuple/],
    ['a vector without a component type', [ir.vec3Kind], /component type|required/],
    ['a matrix of integers', [ir.mat2x2Kind, ir.i32], /float component/],
    ['an expression without a type', [ir.literalKind, 1.5], /type/],
    ['a statement as an operand', [ir.binaryKind, ir.f32, '+', one, ir.breakStmt], /expression/],
    ['an unknown operator', [ir.binaryKind, ir.f32, '**', one, two], /binary operator/],
    ['a node in a data slot', [ir.memberKind, vec3f, boids, one], /expected data|name/],
    ['too many slots', [ir.returnKind, one, one], /at most/],
    ['a missing required child', [ir.whileKind, yes, undefined], /required/],
    ['a non-block body', [ir.whileKind, yes, ir.breakStmt], /block/],
    ['a bool literal holding a number', [ir.literalKind, ir.bool, 1], /boolean/],
    ['a rounded wide integer', [ir.literalKind, ir.abstractInt, 2 ** 60], /integer/],
    ['a safe integer as a bigint', [ir.literalKind, ir.abstractInt, 5n], /must be a number/],
    ['an out of range u32', [ir.literalKind, ir.u32, -1], /u32/],
    ['a non-finite float', [ir.literalKind, ir.f32, Number.NaN], /finite/],
    ['an invalid swizzle', [ir.swizzleKind, ir.f32, x, 'xr'], /swizzle/],
    ['a raw node without a language', [ir.rawExprKind, ir.f32, undefined, ['x']], /language/],
    [
      'rawSelf outside a raw declaration',
      [ir.rawExprKind, ir.f32, 'wgsl', [ir.rawSelf]],
      /rawSelf/,
    ],
    [
      'a storage variable without access',
      [ir.globalVarKind, ir.f32, 'v', undefined, [], 'storage', undefined],
      /access/,
    ],
    [
      'a private variable with access',
      [ir.globalVarKind, ir.f32, 'v', undefined, [], 'private', 'read'],
      /access/,
    ],
    ['a struct member without attributes', [ir.structKind, 'S', [['a', ir.f32]]], /struct member/],
    ['a callee that is not a function', [ir.callKind, ir.f32, x, []], /function/],
    ['a case clause without a selector', [ir.caseClauseKind, false, [], emptyBlock], /selector/],
    ['an align without a value', [ir.alignKind, undefined], /required/],
    ['a workgroup size with one dimension', [ir.workgroupSizeKind, 64], /required/],
    ['a negative buffer size', [ir.bufferKind, -1], /non-negative/],
    ['an oversized abstract int', [ir.literalKind, ir.abstractInt, 2n ** 63n], /64 bits/],
    ['an oversized float', [ir.literalKind, ir.f32, 1e40], /range/],
    ['an oversized half', [ir.literalKind, ir.f16, 65505], /range/],
    ['a negative array count', [ir.arrayKind, ir.f32, -1], /non-negative/],
    ['an attribute in a statement list', [ir.blockKind, [ir.invariant]], /statement/],
    [
      'a deeply nested problem',
      [
        ir.blockKind,
        [[ir.returnKind, [ir.unaryKind, ir.f32, '-', [ir.literalKind, ir.f32, Infinity]]]],
      ],
      /node\[1\]\[0\]\[1\]\[3\]: a float literal/,
    ],
  ];

  it.each(malformed)('rejects %s', (_, node, message) => {
    expect(() => assertValidNode(node)).toThrow(message);
  });
});

describe('assertValidModule', () => {
  const main: ir.FnDecl = [
    ir.fnKind,
    ir.voidType,
    'main',
    [],
    [ir.blockKind, [[ir.exprStmtKind, [ir.indexKind, boid, boids, zeroI]]]],
    [ir.compute, [ir.workgroupSizeKind, 1, 1, 1]],
    [],
  ];

  it('accepts a module with its bindings', () => {
    expect(() =>
      assertValidModule({
        directives: [
          [ir.enableKind, 'f16'],
          [ir.diagnosticKind, 'off', 'derivative_uniformity'],
        ],
        roots: [main, [ir.constAssertKind, yes], boid],
        bindings: new Map<ir.GroupAttributeNode | ir.BindingAttributeNode, number>([
          [group, 0],
          [binding, 1],
        ]),
      }),
    ).not.toThrow();
  });

  it('rejects a reachable binding without a number', () => {
    expect(() =>
      assertValidModule({ directives: [], roots: [main], bindings: new Map([[group, 0]]) }),
    ).toThrow(/no index/);
  });

  it('accepts repeated directives and rejects non-root roots', () => {
    // WGSL: a redundant enable directive is ok, so are diagnostic filters that don't conflict
    expect(() =>
      assertValidModule({
        directives: [
          [ir.enableKind, 'f16'],
          [ir.enableKind, 'f16'],
          [ir.diagnosticKind, 'off', 'derivative_uniformity'],
          [ir.diagnosticKind, 'off', 'derivative_uniformity'],
        ],
        roots: [],
      }),
    ).not.toThrow();
    expect(() =>
      assertValidModule({ directives: [], roots: [x as unknown as ir.RootNode] }),
    ).toThrow(/root/);
  });

  it('needs group and binding numbers only for WGSL', () => {
    const tint: ir.GlobalVarDecl = [
      ir.globalVarKind,
      vec4f,
      'tint',
      undefined,
      [],
      'uniform',
      undefined,
    ];
    const read: ir.FnDecl = [
      ir.fnKind,
      vec4f,
      'read',
      [],
      [ir.blockKind, [[ir.returnKind, tint]]],
      [],
      [],
    ];
    const module = { directives: [], roots: [read] };
    expect(() => assertValidModule(module, 'glsl')).not.toThrow();
    expect(() => assertValidModule(module)).toThrow(/group/);
  });

  it('accepts use and attribute holes in raw code', () => {
    const user: ir.RawDecl = [
      ir.rawDeclKind,
      ir.f32,
      'user',
      'wgsl',
      [
        'fn ',
        ir.rawSelf,
        '(',
        [ir.locationKind, 0],
        ' a: f32) -> f32 { return ',
        [ir.useKind, rawFn],
        '(a); }',
      ],
    ];
    expect(() => assertValidModule({ directives: [], roots: [user] })).not.toThrow();
  });

  it('only assigns through raw snippets declared as writable references', () => {
    const write = (target: ir.RawExprNode) => {
      const assign: ir.AssignNode = [
        ir.assignKind,
        '=',
        [ir.swizzleKind, ir.f32, target, 'x'],
        one,
      ];
      assertValidModule({
        directives: [],
        roots: [[ir.fnKind, ir.voidType, 'f', [], [ir.blockKind, [assign]], [], []]],
      });
    };
    const raw = [ir.rawExprKind, vec3f, 'wgsl', ['varyings.normal']] as const;
    expect(() => write([...raw, 'private', 'read_write'])).not.toThrow();
    expect(() => write([...raw, 'storage', 'read_write'])).not.toThrow();
    expect(() => write([...raw, 'storage', 'read'])).toThrow(/read-only/);
    expect(() => write([...raw, 'uniform', 'read_write'])).toThrow(/access mode/);
    expect(() => write(raw)).toThrow(/only a variable/);
  });

  describe('swizzle assignment', () => {
    const v: ir.VarDecl = [ir.varKind, vec3f, 'v', [ir.constructKind, vec3f, []]];
    const pair = [ir.constructKind, [ir.vec2Kind, ir.f32], []] as const;
    const moduleOf = (assign: ir.AssignNode): ir.Module => ({
      directives: [],
      roots: [[ir.fnKind, ir.voidType, 'f', [], [ir.blockKind, [v, assign]], [], []]],
    });

    it('accepts = with distinct components', () => {
      expect(() =>
        assertValidModule(moduleOf([ir.assignKind, '=', [ir.swizzleKind, pair[1], v, 'zx'], pair])),
      ).not.toThrow();
    });

    it('rejects compound assignment and repeated components', () => {
      expect(() =>
        assertValidModule(
          moduleOf([ir.assignKind, '+=', [ir.swizzleKind, pair[1], v, 'xy'], pair]),
        ),
      ).toThrow(/swizzle/);
      expect(() =>
        assertValidModule(moduleOf([ir.assignKind, '=', [ir.swizzleKind, pair[1], v, 'xx'], pair])),
      ).toThrow(/swizzle/);
    });
  });

  it('passes a pointer to a larger buffer for a smaller one', () => {
    const buffer = (size: number): ir.TypeNode => [ir.bufferKind, size];
    const ptr = (size: number): ir.PtrTypeNode => [
      ir.ptrKind,
      'storage',
      buffer(size),
      'read_write',
    ];
    const p: ir.ParamDecl = [ir.paramKind, ptr(16), 'p', []];
    const take: ir.FnDecl = [ir.fnKind, ir.voidType, 'take', [p], emptyBlock, [], []];
    const bytes = (size: number): ir.GlobalVarDecl => [
      ir.globalVarKind,
      buffer(size),
      'bytes',
      undefined,
      [group, binding],
      'storage',
      'read_write',
    ];
    const moduleOf = (size: number): ir.Module => {
      const global = bytes(size);
      const call: ir.CallNode = [
        ir.callKind,
        ir.voidType,
        take,
        [[ir.unaryKind, ptr(size), '&', global]],
      ];
      return {
        directives: [],
        roots: [
          [ir.fnKind, ir.voidType, 'f', [], [ir.blockKind, [[ir.exprStmtKind, call]]], [], []],
        ],
        bindings: new Map<ir.GroupAttributeNode | ir.BindingAttributeNode, number>([
          [group, 0],
          [binding, 0],
        ]),
      };
    };
    expect(() => assertValidModule(moduleOf(32))).not.toThrow();
    expect(() => assertValidModule(moduleOf(8))).toThrow(/doesn't convert/);
  });
});

describe('forEachChild', () => {
  it('visits children in tuple order, skipping data, numbers in value slots and raw text', () => {
    const visited: unknown[] = [];
    forEachChild(examples[ir.rawExprKind] as ir.IRNode, (child) => visited.push(child));
    expect(visited).toStrictEqual([ir.f32, x]);

    visited.length = 0;
    forEachChild([ir.workgroupSizeKind, 8, capacity, 1], (child) => visited.push(child));
    expect(visited).toStrictEqual([capacity]);

    visited.length = 0;
    forEachChild(boid, (child) => visited.push(child));
    expect(visited).toStrictEqual([vec3f, vec3f, [ir.alignKind, 16]]);

    visited.length = 0;
    forEachChild(examples[ir.forKind] as ir.IRNode, (child) => visited.push(ir.kindOf(child)));
    expect(visited).toStrictEqual([ir.varKind, ir.binaryKind, ir.incDecKind, ir.blockKind]);
  });

  it('does nothing for bare nodes', () => {
    let count = 0;
    forEachChild(ir.f32, () => count++);
    expect(count).toBe(0);
  });
});

describe('mapChildren', () => {
  it('returns the same node when nothing changed', () => {
    for (const [, kind] of kindExports) {
      const node = examples[kind as Kind] as ir.Node;
      expect(mapChildren(node, (child) => child)).toBe(node);
    }
  });

  it('copies only the path that changed', () => {
    const block = examples[ir.blockKind] as ir.BlockNode;
    const j: ir.VarDecl = [ir.varKind, ir.i32, 'j', zeroI];
    const mapped = mapChildren(block, (child) =>
      ir.kindOf(child) === ir.incDecKind ? [ir.incDecKind, '++', j] : child,
    );
    expect(mapped).not.toBe(block);
    expect(mapped[1][0]).toBe(block[1][0]);
    expect(mapped[1][1]).toStrictEqual([ir.incDecKind, '++', j]);
  });

  it('maps struct member types and keeps raw text', () => {
    const f16Boid = mapChildren(boid, (child) => (child === vec3f ? [ir.vec3Kind, ir.f16] : child));
    expect(f16Boid[2][0]?.[1]).toStrictEqual([ir.vec3Kind, ir.f16]);
    expect(f16Boid[2][1]?.[2]).toBe(boid[2][1]?.[2]);

    const raw = examples[ir.rawExprKind] as ir.RawExprNode;
    const renamed = mapChildren(raw, (child) => (child === x ? one : child));
    expect(renamed[3]).toStrictEqual(['my_fn(', one, ')']);
  });

  it('keeps the source reference of the original', () => {
    const node = withSource([ir.letKind, ir.f32, 'y', one] as ir.LetDecl, { label: 'main' });
    const mapped = mapChildren(node, (child) => (child === one ? two : child));
    expect(sourceOf(mapped)).toStrictEqual({ label: 'main' });
    expect(sourceOf(one)).toBeUndefined();
    expect(sourceOf(ir.f32)).toBeUndefined();
  });
});

describe('entryPointOf', () => {
  it('reads inputs from parameters and struct members, and outputs from the return type', () => {
    const position: ir.AttributeNode = [ir.builtinKind, 'position'];
    const uvAttrs: ir.AttributeNode[] = [[ir.locationKind, 0]];
    const VertexIn: ir.StructTypeNode = [
      ir.structKind,
      'VertexIn',
      [['uv', [ir.vec2Kind, ir.f32], uvAttrs]],
    ];
    const index: ir.ParamDecl = [ir.paramKind, ir.u32, 'vid', [[ir.builtinKind, 'vertex_index']]];
    const input: ir.ParamDecl = [ir.paramKind, VertexIn, 'in', []];
    const main: ir.FnDecl = [
      ir.fnKind,
      vec4f,
      'main',
      [index, input],
      [ir.blockKind, [[ir.returnKind, [ir.constructKind, vec4f, []]]]],
      [ir.vertex],
      [position],
    ];
    assertValidNode(main);

    const entry = entryPointOf(main);
    expect(entry?.stage).toBe(ir.vertex);
    expect(entry?.inputs).toStrictEqual([
      { type: ir.u32, attributes: index[3], param: index, member: undefined },
      { type: [ir.vec2Kind, ir.f32], attributes: uvAttrs, param: input, member: 'uv' },
    ]);
    expect(entry?.outputs).toStrictEqual([
      { type: vec4f, attributes: [position], param: undefined, member: undefined },
    ]);
    expect(entryPointOf(main)).toBe(entry);
    expect(entryPointOf(addFn)).toBeUndefined();
  });
});
