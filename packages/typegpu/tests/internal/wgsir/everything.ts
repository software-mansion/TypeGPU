// A module that reaches every kind of the IR, valid WGSL once printed
import * as ir from '../../../src/wgsir/index.ts';
import {
  af,
  ai,
  assign,
  bin,
  block,
  builtin,
  call,
  constDecl,
  construct,
  exprStmt,
  f,
  fn,
  globalConst,
  i,
  index,
  letDecl,
  lit,
  member,
  param,
  privateVar,
  ret,
  struct,
  swizzle,
  u,
  un,
  varDecl,
  vec2f,
  vec3f,
  vec3u,
  vec4f,
  yes,
} from './build.ts';

const vec4h = [ir.vec4Kind, ir.f16] as const;
const vec3b = [ir.vec3Kind, ir.bool] as const;

// Declared by raw code, referenced by external names and values
const prelude: ir.RawDecl = [
  ir.rawDeclKind,
  ir.voidType,
  undefined,
  'wgsl',
  ['struct Light {\n  color: vec3f,\n}\n\nconst exposure = 2.0;'],
];
const light: ir.ExternalNameNode = [ir.externalNameKind, 'Light'];
const exposure: ir.ExternalValueNode = [ir.externalValueKind, ir.abstractFloat, 'exposure'];

const twice: ir.RawDecl = [
  ir.rawDeclKind,
  ir.f32,
  'twice',
  'wgsl',
  ['fn ', ir.rawSelf, '(a: f32) -> f32 {\n  return a * 2.0;\n}'],
];
const rawConst: ir.RawDecl = [
  ir.rawDeclKind,
  ir.u32,
  'magic',
  'wgsl',
  ['const ', ir.rawSelf, ' = 42u;'],
];

const color: ir.AliasDecl = [ir.aliasKind, vec3f, 'Color'];

const inner = struct('Inner', [
  ['a', ir.f32, [[ir.sizeKind, 16]]],
  ['b', vec3f, [[ir.alignKind, 16]]],
  ['h', vec4h],
]);
const particle = struct('Particle', [
  ['pos', vec3f],
  ['inner', inner],
  ['weights', [ir.arrayKind, ir.f32, 4]],
]);

const pi = globalConst(ir.abstractFloat, 'PI', af(Math.PI));
const scale = globalConst(ir.f32, 'SCALE', af(0.5));
const big = globalConst(ir.abstractInt, 'BIG', ai(9007199254740993n));
const minI64 = globalConst(ir.abstractInt, 'MIN_I64', ai(-(2n ** 63n)));
const blockSize: ir.OverrideDecl = [ir.overrideKind, ir.u32, 'blockSize', u(64), [[ir.idKind, 0]]];
const gain: ir.OverrideDecl = [ir.overrideKind, ir.f32, 'gain', undefined, []];

const matrices = [
  ir.mat2x2Kind,
  ir.mat2x3Kind,
  ir.mat2x4Kind,
  ir.mat3x2Kind,
  ir.mat3x3Kind,
  ir.mat3x4Kind,
  ir.mat4x2Kind,
  ir.mat4x3Kind,
  ir.mat4x4Kind,
].map((kind) => privateVar([kind, ir.f32] as ir.MatrixTypeNode, 'm'));
const halfMatrix = privateVar([ir.mat2x2Kind, ir.f16], 'mh');
const counter = privateVar(ir.i32, 'counter', i(0));
const flags = privateVar(vec3b, 'flags');
const tile: ir.GlobalVarDecl = [
  ir.globalVarKind,
  [ir.arrayKind, ir.f32, blockSize],
  'tile',
  undefined,
  [],
  'workgroup',
  undefined,
];
const hits: ir.GlobalVarDecl = [
  ir.globalVarKind,
  [ir.atomicKind, ir.u32],
  'hits',
  undefined,
  [],
  'workgroup',
  undefined,
];
const pushed: ir.GlobalVarDecl = [
  ir.globalVarKind,
  ir.f32,
  'pushed',
  undefined,
  [],
  'immediate',
  undefined,
];

// Group 0 numbers come from the module's table, group 1 is spelled in the nodes
const group0: ir.GroupAttributeNode = [ir.groupKind, undefined];
const bindingOf = new Map<ir.GroupAttributeNode | ir.BindingAttributeNode, number>([[group0, 0]]);
let nextBinding = 0;
function resource(
  type: ir.TypeNode,
  hint: string,
  space: 'storage' | 'uniform' | 'handle',
  access?: ir.AccessMode,
): ir.GlobalVarDecl {
  const binding: ir.BindingAttributeNode = [ir.bindingKind, undefined];
  bindingOf.set(binding, nextBinding++);
  return [ir.globalVarKind, type, hint, undefined, [group0, binding], space, access];
}
const particles = resource([ir.arrayKind, particle, 0], 'particles', 'storage', 'read_write');
const lightUniform = resource(light, 'light', 'uniform');
const textures = [
  [ir.texture1dKind, ir.f32],
  [ir.texture2dKind, ir.f32],
  [ir.texture2dArrayKind, ir.i32],
  [ir.texture3dKind, ir.u32],
  [ir.textureCubeKind, ir.f32],
  [ir.textureCubeArrayKind, ir.f32],
  [ir.textureMultisampled2dKind, ir.f32],
  ir.textureDepth2d,
  ir.textureDepth2dArray,
  ir.textureDepthCube,
  ir.textureDepthCubeArray,
  ir.textureDepthMultisampled2d,
  ir.textureExternal,
  [ir.textureStorage1dKind, 'rgba8unorm', 'write'],
  [ir.textureStorage2dKind, 'r32float', 'read_write'],
  [ir.textureStorage2dArrayKind, 'rgba8unorm', 'read'],
  [ir.textureStorage3dKind, 'rgba16float', 'write'],
  ir.sampler,
  ir.samplerComparison,
].map((type) => resource(type as ir.TypeNode, 'tex', 'handle'));
const fixedBinding: ir.GlobalVarDecl = [
  ir.globalVarKind,
  ir.u32,
  'fixed',
  undefined,
  [
    [ir.groupKind, 1],
    [ir.bindingKind, 0],
  ],
  'uniform',
  undefined,
];

const ptrF32: ir.PtrTypeNode = [ir.ptrKind, 'function', ir.f32, 'read_write'];
const p = param(ptrF32, 'p');
const deref = un(ir.f32, '*', p);
const bump = fn(ir.f32, 'bump', [p], [assign('+=', deref, f(1)), ret(deref)]);

const x = param(ir.f32, 'x');
const square = fn(ir.f32, 'square', [x], [ret(bin(ir.f32, '*', x, x))], [ir.mustUse]);
const y = param(ir.f32, 'y');
const log = fn(ir.f32, 'log', [y], [ret(y)]);
const touch = fn(ir.voidType, 'touch', [], [assign('+=', counter, i(1))]);

const frexpResult: ir.IntrinsicTypeNode = [
  ir.intrinsicTypeKind,
  struct('__frexp_result_f32', [
    ['fract', ir.f32],
    ['exp', ir.i32],
  ]),
];

const li = param(ir.u32, 'li', [[ir.builtinKind, 'local_invocation_index']]);
const gid = param(vec3u, 'gid', [[ir.builtinKind, 'global_invocation_id']]);

const a = letDecl(
  ir.f32,
  'a',
  swizzle(ir.f32, member(vec3f, index(particle, particles, swizzle(ir.u32, gid, 'x')), 'pos'), 'x'),
);
const acc = varDecl(ir.f32, 'acc');
const local = varDecl(ir.f32, 'local', f(1));
const k = constDecl(ir.abstractInt, 'k', ai(3));
const n = varDecl(ir.i32, 'n', i(0));
const j = varDecl(ir.i32, 'j', i(0));
const bits = letDecl(ir.u32, 'bits', builtin(ir.u32, 'bitcast', [acc]));
const r = letDecl(frexpResult, 'r', builtin(frexpResult, 'frexp', [acc]));
const scoped = letDecl(ir.f32, 'scoped', acc);
const v2 = letDecl(vec2f, 'v2', construct([ir.vec2Kind, ir.abstractInt], [ai(1), ai(2)]));
const arr = letDecl(
  [ir.arrayKind, ir.f32, 2],
  'arr',
  construct([ir.arrayKind, ir.abstractFloat, 2], [af(1.5), af(2)]),
);
const zero = letDecl([ir.mat3x3Kind, ir.f32], 'zero', construct([ir.mat3x3Kind, ir.f32]));
const made = letDecl(
  particle,
  'made',
  construct(particle, [
    construct(vec3f, [f(1), f(2), f(3)]),
    construct(inner, [f(0), construct(vec3f), construct(vec4h)]),
    construct([ir.arrayKind, ir.f32, 4]),
  ]),
);
const ints = letDecl(ir.i32, 'ints', i(7));
const ops = (['+', '-', '*', '/', '%'] as const).map((op) =>
  assign('=', n, bin(ir.i32, op, n, ints)),
);
const bitOps = (['&', '|', '^'] as const).map((op) => assign('=', n, bin(ir.i32, op, n, ints)));
const shifts = (['<<', '>>'] as const).map((op) => assign('=', n, bin(ir.i32, op, n, u(1))));
const compare = (['==', '!=', '<', '<=', '>', '>='] as const).map((op) =>
  exprStmt(bin(ir.bool, op, n, ints)),
);
const logical = (['&&', '||'] as const).map((op) =>
  exprStmt(bin(ir.bool, op, bin(ir.bool, '<', n, ints), un(ir.bool, '!', yes))),
);

const main = fn(
  ir.voidType,
  'main',
  [li, gid],
  [
    [ir.commentKind, 'every statement'],
    a,
    acc,
    local,
    k,
    n,
    assign('=', acc, call(ir.f32, bump, [un(ptrF32, '&', local)])),
    assign('+=', acc, bin(ir.f32, '*', a, pi)),
    [ir.incDecKind, '++', n],
    [ir.incDecKind, '--', n],
    [
      ir.ifKind,
      bin(ir.bool, '>', acc, f(1)),
      block(assign('=', acc, un(ir.f32, '-', acc))),
      [ir.ifKind, bin(ir.bool, '<', acc, f(-1)), block(), block(assign('*=', acc, scale))],
    ],
    [
      ir.switchKind,
      n,
      [
        [ir.caseClauseKind, false, [i(1), i(2)], block(ir.breakStmt)],
        [ir.caseClauseKind, true, [i(3)], block()],
      ],
    ],
    [
      ir.loopKind,
      block(
        [ir.ifKind, bin(ir.bool, '>', n, i(4)), block(ir.breakStmt), undefined],
        assign('+=', n, i(1)),
      ),
      block([ir.incDecKind, '++', n], [ir.breakIfKind, bin(ir.bool, '>', n, i(10))]),
    ],
    [
      ir.forKind,
      j,
      bin(ir.bool, '<', j, i(4)),
      [ir.incDecKind, '++', j],
      block(
        [ir.ifKind, bin(ir.bool, '==', j, i(2)), block(ir.continueStmt), undefined],
        assign('+=', acc, construct(ir.f32, [j])),
      ),
    ],
    [ir.whileKind, bin(ir.bool, '<', n, i(20)), block(assign('=', n, bin(ir.i32, '+', n, i(1))))],
    exprStmt(call(ir.voidType, touch)),
    exprStmt(call(ir.f32, square, [acc])),
    exprStmt(call(ir.f32, log, [acc])),
    exprStmt(
      builtin(ir.u32, 'atomicAdd', [
        un([ir.ptrKind, 'workgroup', [ir.atomicKind, ir.u32], 'read_write'], '&', hits),
        u(1),
      ]),
    ),
    exprStmt(bin(ir.i32, '+', n, i(1))),
    bits,
    r,
    assign('=', acc, member(ir.f32, r, 'fract')),
    [ir.constAssertKind, bin(ir.bool, '>', k, ai(2))],
    block(scoped, exprStmt(call(ir.f32, twice, [scoped]))),
    [ir.useKind, rawConst],
    [ir.rawStmtKind, 'wgsl', [acc, ' = ', call(ir.f32, twice, [acc]), ' + f32(', rawConst, ');']],
    assign('+=', acc, [ir.rawExprKind, ir.f32, 'wgsl', ['f32(', bits, ')']]),
    assign('+=', acc, bin(ir.f32, '*', acc, exposure)),
    assign('=', n, un(ir.i32, '~', n)),
    v2,
    arr,
    zero,
    made,
    ints,
    ...ops,
    ...bitOps,
    ...shifts,
    ...compare,
    ...logical,
    assign('=', index(ir.f32, tile, u(0)), bin(ir.f32, '*', acc, gain)),
    assign('+=', acc, construct(ir.f32, [lit(ir.f16, 0.5)])),
    exprStmt(member(vec3f, lightUniform, 'color')),
    exprStmt(fixedBinding),
    exprStmt(pushed),
    exprStmt(swizzle(ir.bool, flags, 'x')),
    exprStmt(bin(ir.abstractInt, '/', big, ai(4294967296))),
    exprStmt(bin(ir.abstractInt, '/', minI64, ai(4294967296))),
    ...matrices.map((m) => exprStmt(m)),
    exprStmt(halfMatrix),
    ...textures.map((t) => [ir.useKind, t] as ir.UseNode),
    ret(),
  ],
  [
    ir.compute,
    [ir.workgroupSizeKind, blockSize, 1, 1],
    [ir.diagnosticKind, 'off', 'derivative_uniformity'],
  ],
);

const vi = param(ir.u32, 'vi', [[ir.builtinKind, 'vertex_index']]);
const id = param(ir.u32, 'id', [
  [ir.locationKind, 0],
  [ir.interpolateKind, 'flat'],
]);
const vs = fn(
  vec4f,
  'vs',
  [vi, id],
  [ret(construct(vec4f, [construct(ir.f32, [vi]), construct(ir.f32, [id]), f(0), f(1)]))],
  [ir.vertex],
  [[ir.builtinKind, 'position'], ir.invariant],
);

const fsOut = struct('FsOut', [
  [
    'color',
    vec4f,
    [
      [ir.locationKind, 0],
      [ir.blendSrcKind, 0],
    ],
  ],
  [
    'blend',
    vec4f,
    [
      [ir.locationKind, 0],
      [ir.blendSrcKind, 1],
    ],
  ],
]);
const uv = param(vec2f, 'uv', [
  [ir.locationKind, 0],
  [ir.interpolateKind, 'perspective', 'center'],
]);
const fs = fn(
  fsOut,
  'fs',
  [uv],
  [
    [
      ir.ifKind,
      bin(ir.bool, '<', swizzle(ir.f32, uv, 'x'), f(0)),
      block(ir.discardStmt),
      undefined,
    ],
    ret(construct(fsOut, [construct(vec4f, [uv, f(0), f(1)]), construct(vec4f)])),
  ],
  [ir.fragment],
);

const assertion: ir.ConstAssertNode = [ir.constAssertKind, bin(ir.bool, '>', pi, ai(3))];

export const everything: ir.Module = {
  directives: [
    [ir.enableKind, 'f16'],
    [ir.requiresKind, 'pointer_composite_access'],
    [ir.diagnosticKind, 'off', 'derivative_uniformity'],
  ],
  roots: [prelude, color, main, vs, fs, assertion, minI64, big],
  bindings: bindingOf,
};
