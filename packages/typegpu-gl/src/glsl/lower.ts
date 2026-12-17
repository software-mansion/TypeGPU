import { isGlobalDecl, Rewriter, wgsir as ir, wgsirTyping as typing } from 'typegpu/~internal';

/**
 * GLSL-only lowerings that need declarations of their own, so the printer can't do them:
 * floating point `%`, the 4x8 packing builtins, and the Y flip of textures that WebGL rendered to.
 * Everything they add is created once per process (or per texture), so that two flattenings into
 * one state (a linker's requests) emit it once.
 */

const vec2f: ir.VectorTypeNode = [ir.vec2Kind, ir.f32];
const vec2i: ir.VectorTypeNode = [ir.vec2Kind, ir.i32];
const vec2u: ir.VectorTypeNode = [ir.vec2Kind, ir.u32];
const vec4f: ir.VectorTypeNode = [ir.vec4Kind, ir.f32];
const vec4i: ir.VectorTypeNode = [ir.vec4Kind, ir.i32];
const vec4u: ir.VectorTypeNode = [ir.vec4Kind, ir.u32];

/** Raw parts of the helpers, which reserve no names: their identifiers are all local or builtin */
export const helperParts = new Set<ir.RawParts>();

function helper(type: ir.TypeNode, name: string, signature: string, body: string): ir.RawDecl {
  const parts: ir.RawParts = [
    `${signature.slice(0, signature.indexOf(' '))} `,
    ir.rawSelf,
    `${signature.slice(signature.indexOf(' ') + 1)} {\n${body
      .trim()
      .split('\n')
      .map((line) => `  ${line.trim()}`)
      .join('\n')}\n}`,
  ];
  helperParts.add(parts);
  return [ir.rawDeclKind, type, name, 'glsl', parts];
}

const bytesOf = 'uvec4 b = uvec4(v, v >> 8u, v >> 16u, v >> 24u) & 255u;';
const packBytes = 'return b.x | (b.y << 8u) | (b.z << 16u) | (b.w << 24u);';

const packing: Record<string, ir.RawDecl> = {
  // WGSL specifies floor(x + 0.5), GLSL's round leaves ties to the implementation
  pack4x8unorm: helper(
    ir.u32,
    'pack4x8unorm',
    'uint (vec4 v)',
    `uvec4 b = uvec4(floor(clamp(v, 0.0, 1.0) * 255.0 + 0.5));\n${packBytes}`,
  ),
  pack4x8snorm: helper(
    ir.u32,
    'pack4x8snorm',
    'uint (vec4 v)',
    `uvec4 b = uvec4(ivec4(floor(clamp(v, -1.0, 1.0) * 127.0 + 0.5))) & 255u;\n${packBytes}`,
  ),
  pack4xI8: helper(
    ir.u32,
    'pack4xI8',
    'uint (ivec4 v)',
    `uvec4 b = uvec4(v) & 255u;\n${packBytes}`,
  ),
  pack4xU8: helper(ir.u32, 'pack4xU8', 'uint (uvec4 v)', `uvec4 b = v & 255u;\n${packBytes}`),
  pack4xI8Clamp: helper(
    ir.u32,
    'pack4xI8Clamp',
    'uint (ivec4 v)',
    `uvec4 b = uvec4(clamp(v, -128, 127)) & 255u;\n${packBytes}`,
  ),
  pack4xU8Clamp: helper(
    ir.u32,
    'pack4xU8Clamp',
    'uint (uvec4 v)',
    `uvec4 b = min(v, uvec4(255u));\n${packBytes}`,
  ),
  unpack4x8unorm: helper(
    vec4f,
    'unpack4x8unorm',
    'vec4 (uint v)',
    `${bytesOf}\nreturn vec4(b) / 255.0;`,
  ),
  unpack4x8snorm: helper(
    vec4f,
    'unpack4x8snorm',
    'vec4 (uint v)',
    `${bytesOf}\nreturn max(vec4(ivec4(b ^ 128u) - 128) / 127.0, -1.0);`,
  ),
  unpack4xI8: helper(
    vec4i,
    'unpack4xI8',
    'ivec4 (uint v)',
    `${bytesOf}\nreturn ivec4(b ^ 128u) - 128;`,
  ),
  unpack4xU8: helper(vec4u, 'unpack4xU8', 'uvec4 (uint v)', `${bytesOf}\nreturn b;`),
};

/** `flip ? vec2(c.x, 1.0 - c.y) : c` */
// v1's name and text, as v1 generated it from `std.select`
const flipCoords = helper(
  vec2f,
  'flipYConditionally',
  'vec2 (vec2 coords, bool flip)',
  'return mix(coords, vec2(coords.x, (1.0 - coords.y)), bvec2(flip));',
);
const flipTexel = helper(
  vec2i,
  'flipTexelY',
  'ivec2 (ivec2 c, int height, bool flip)',
  'return flip ? ivec2(c.x, height - 1 - c.y) : c;',
);
const flipOffset = helper(
  vec2i,
  'flipOffsetY',
  'ivec2 (ivec2 o, bool flip)',
  'return flip ? ivec2(o.x, -o.y) : o;',
);

function typeKey(t: ir.TypeNode): string {
  return typeof t === 'number' ? `${t}` : `${t[0]}:${t[1] as number}`;
}

const remainders = new Map<string, ir.FnDecl>();

/** WGSL's `%` on floats truncates, GLSL's `mod` floors: `x - y * trunc(x / y)` */
function remainder(lhs: ir.TypeNode, rhs: ir.TypeNode, result: ir.TypeNode): ir.FnDecl {
  const component = typing.componentOf(result) as ir.TypeNode;
  const concrete = (t: ir.TypeNode): ir.TypeNode =>
    !typing.isAbstract(t)
      ? t
      : typeof t === 'number'
        ? component
        : ([t[0], component] as ir.TypeNode);
  const x: ir.ParamDecl = [ir.paramKind, concrete(lhs), 'x', []];
  const y: ir.ParamDecl = [ir.paramKind, concrete(rhs), 'y', []];
  const key = `${typeKey(x[1])}|${typeKey(y[1])}`;
  let fn = remainders.get(key);
  if (!fn) {
    const t = concrete(result);
    const quotient: ir.ExprNode = [ir.builtinCallKind, t, 'trunc', [[ir.binaryKind, t, '/', x, y]]];
    const value: ir.ExprNode = [ir.binaryKind, t, '-', x, [ir.binaryKind, t, '*', y, quotient]];
    fn = [ir.fnKind, t, 'remainder', [x, y], [ir.blockKind, [[ir.returnKind, value]]], [], []];
    remainders.set(key, fn);
  }
  return fn;
}

function isFloat(t: ir.TypeNode): boolean {
  const component = typing.componentOf(t);
  return component !== undefined && typing.isFloatScalar(component);
}

/** The uniform that says whether a texture holds rows bottom-up (rendered to by WebGL) */
const flips = new WeakMap<ir.GlobalVarDecl, ir.GlobalVarDecl>();

export function flipOf(texture: ir.GlobalVarDecl): ir.GlobalVarDecl {
  let flip = flips.get(texture);
  if (!flip) {
    flip = [
      ir.globalVarKind,
      ir.bool,
      `${texture[2] ?? 'texture'}_flipY`,
      undefined,
      [],
      'uniform',
      undefined,
    ];
    flips.set(texture, flip);
  }
  return flip;
}

function isFlippable(texture: ir.ExprNode): texture is ir.GlobalVarDecl {
  return (
    texture[0] === ir.globalVarKind &&
    typeof texture[1] === 'object' &&
    (texture[1][0] === ir.texture2dKind || texture[1][0] === ir.texture2dArrayKind)
  );
}

/** Where a sampling call takes its offset (after the sampler was dropped), by WGSL name */
const offsetIndex: Record<string, number> = {
  textureSample: 2,
  textureSampleBias: 3,
  textureSampleLevel: 3,
  textureSampleGrad: 4,
};

function lowerBuiltin(node: ir.BuiltinCallNode): ir.ExprNode {
  const [, type, name, args] = node;
  const packed = packing[name];
  if (packed) {
    return [ir.callKind, type, packed, args];
  }
  const texture = args[0];
  if (texture === undefined || !isFlippable(texture)) {
    return node;
  }
  const flip = flipOf(texture);
  const array = (texture[1] as ir.SampledTextureTypeNode)[0] === ir.texture2dArrayKind ? 1 : 0;
  if (name === 'textureLoad') {
    const coords = args[1] as ir.ExprNode;
    const level = args[2 + array] ?? [ir.literalKind, ir.i32, 0];
    const size: ir.ExprNode = [ir.builtinCallKind, vec2u, 'textureDimensions', [texture, level]];
    const height: ir.ExprNode = [ir.constructKind, ir.i32, [[ir.swizzleKind, ir.u32, size, 'y']]];
    const flipped: ir.ExprNode = [
      ir.callKind,
      vec2i,
      flipTexel,
      [
        typing.typesEqual(coords[1], vec2i) ? coords : [ir.constructKind, vec2i, [coords]],
        height,
        flip,
      ],
    ];
    return [ir.builtinCallKind, type, name, args.map((arg, i) => (i === 1 ? flipped : arg))];
  }
  const at = offsetIndex[name];
  if (at === undefined) {
    return node;
  }
  return [
    ir.builtinCallKind,
    type,
    name,
    args.map((arg, i): ir.ExprNode => {
      if (i === 1) return [ir.callKind, vec2f, flipCoords, [arg, flip]];
      if (i === at + array) return [ir.callKind, vec2i, flipOffset, [arg, flip]];
      return arg;
    }),
  ];
}

/** Floating point `%`, the 4x8 packing builtins and texture flips. Run after `pairTextureSamplers`. */
export function lowerGlslBuiltins(module: ir.Module): {
  module: ir.Module;
  copies: ReadonlyMap<ir.RootNode, ir.RootNode>;
} {
  const rewriter = new Rewriter({
    pre: (node) => (isGlobalDecl(node) && node[0] !== ir.fnKind ? node : undefined),
    post(node, mapped) {
      switch (node[0]) {
        case ir.binaryKind: {
          const [, type, op, lhs, rhs] = mapped as ir.BinaryNode;
          return op === '%' && isFloat(type)
            ? [ir.callKind, type, remainder(lhs[1], rhs[1], type), [lhs, rhs]]
            : mapped;
        }
        case ir.assignKind: {
          const [, op, lhs, rhs] = mapped as ir.AssignNode;
          return op === '%=' && isFloat(lhs[1])
            ? [
                ir.assignKind,
                '=',
                lhs,
                [ir.callKind, lhs[1], remainder(lhs[1], rhs[1], lhs[1]), [lhs, rhs]],
              ]
            : mapped;
        }
        case ir.builtinCallKind:
          return lowerBuiltin(mapped as ir.BuiltinCallNode);
      }
      return mapped;
    },
  });
  return { module: rewriter.module(module), copies: rewriter.declarations() };
}
