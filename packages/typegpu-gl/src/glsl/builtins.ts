import { wgsir } from 'typegpu/~internal';
import type { GlslFlattener } from './flattener.ts';
import { Helper, isDataTexture, unsupported } from './helper.ts';
import {
  countLeadingZeros,
  countOneBits,
  countTrailingZeros,
  extractBits,
  insertBits,
  packing,
  reverseBits,
} from './polyfills.ts';

type Lowering = (fl: GlslFlattener, type: wgsir.TypeNode, args: readonly wgsir.Expr[]) => string;

/**
 * Every WGSL builtin function, and how it becomes GLSL ES 3.00: the same function, a renamed one,
 * an inline rewrite, a call to a helper emitted on demand (polyfill), or an error. A builtin that
 * isn't in the table can't be lowered, so no WGSL-only call can end up in the output.
 */
const table = new Map<string, Lowering>();

/** Arguments, with abstract numbers taking the scalar type of `expected` */
function argList(fl: GlslFlattener, args: readonly wgsir.Expr[], expected?: wgsir.TypeNode) {
  return args.map((arg) => fl.expr(arg, expected)).join(', ');
}

function call(glslName: string): Lowering {
  return (fl, type, args) => `${glslName}(${argList(fl, args, type)})`;
}

for (const name of `acos acosh asin asinh atan atanh ceil clamp cos cosh cross degrees determinant
  distance exp exp2 floor fract fwidth length log log2 max min mix normalize pow radians reflect refract
  sin sinh smoothstep sqrt step tan tanh transpose trunc`.split(/\s+/)) {
  table.set(name, call(name));
}

for (const [wgsl, glsl] of Object.entries({
  atan2: 'atan',
  inverseSqrt: 'inversesqrt',
  // WGSL rounds half to even, GLSL's `round` leaves ties up to the implementation
  round: 'roundEven',
  faceForward: 'faceforward',
  dpdx: 'dFdx',
  dpdxCoarse: 'dFdx',
  dpdxFine: 'dFdx',
  dpdy: 'dFdy',
  dpdyCoarse: 'dFdy',
  dpdyFine: 'dFdy',
  fwidthCoarse: 'fwidth',
  fwidthFine: 'fwidth',
  pack2x16snorm: 'packSnorm2x16',
  pack2x16unorm: 'packUnorm2x16',
  pack2x16float: 'packHalf2x16',
  unpack2x16snorm: 'unpackSnorm2x16',
  unpack2x16unorm: 'unpackUnorm2x16',
  unpack2x16float: 'unpackHalf2x16',
})) {
  table.set(wgsl, call(glsl));
}

const scalarOf = (type: wgsir.TypeNode) => wgsir.getScalarBasis(type);
const isUnsigned = (type: wgsir.TypeNode) => scalarOf(type) === wgsir.u32;
const isScalar = (type: wgsir.TypeNode) => typeof type === 'number';
const isIntegerScalarType = (type: wgsir.TypeNode) => {
  const scalar = scalarOf(type);
  return scalar === wgsir.i32 || scalar === wgsir.u32;
};
const vectorSize = (type: wgsir.TypeNode) =>
  wgsir.isVectorType(type) ? type[0] - wgsir.vec2Kind + 2 : 1;

// GLSL has no `abs(uint)`, and the absolute value of an unsigned number is itself
table.set('abs', (fl, type, args) =>
  isUnsigned(type) ? fl.expr(args[0] as wgsir.Expr) : `abs(${argList(fl, args, type)})`,
);
table.set('sign', (fl, type, args) => {
  if (!isUnsigned(type)) {
    return `sign(${argList(fl, args, type)})`;
  }
  const x = fl.expr(args[0] as wgsir.Expr);
  const name = fl.typeName(type);
  return isScalar(type) ? `uint((${x} != 0u))` : `${name}(notEqual(${x}, ${name}(0u)))`;
});
// GLSL's `all` and `any` only take vectors, and for a single bool they're the bool itself
for (const name of ['all', 'any']) {
  table.set(name, (fl, _type, args) => {
    const arg = args[0] as wgsir.Expr;
    return isScalar(wgsir.typeOf(arg)) ? fl.expr(arg) : `${name}(${fl.expr(arg)})`;
  });
}
// GLSL's `dot` only takes float vectors
table.set('dot', (fl, type, args) => {
  if (!isIntegerScalarType(type)) {
    return `dot(${argList(fl, args, type)})`;
  }
  const vector = wgsir.typeOf(args[0] as wgsir.Expr);
  const V = fl.typeName(vector);
  const T = fl.typeName(type);
  const helper = fl.helper(`dot:${V}`, () => {
    const products = ['x', 'y', 'z', 'w']
      .slice(0, vectorSize(vector))
      .map((c) => `(a.${c} * b.${c})`);
    return new Helper(
      'dot',
      (name) => `${T} ${name}(${V} a, ${V} b) {\n  return (${products.join(' + ')});\n}`,
    );
  });
  return `${fl.nameOf(helper)}(${argList(fl, args, type)})`;
});
table.set('saturate', (fl, type, args) => `clamp(${argList(fl, args, type)}, 0.0, 1.0)`);
table.set('fma', (fl, type, args) => {
  const [a, b, c] = args.map((arg) => fl.expr(arg, type));
  return `((${a} * ${b}) + ${c})`;
});
table.set('ldexp', (fl, type, args) => {
  const [x, e] = args as [wgsir.Expr, wgsir.Expr];
  return `(${fl.expr(x, type)} * exp2(${fl.typeName(type)}(${fl.expr(e)})))`;
});

table.set('quantizeToF16', (fl, type, args) => {
  const x = fl.expr(args[0] as wgsir.Expr, type);
  if (isScalar(type)) {
    return `unpackHalf2x16(packHalf2x16(vec2(${x}, 0.0))).x`;
  }
  const T = fl.typeName(type);
  const helper = fl.helper(`quantizeToF16:${T}`, () => {
    const components = ['x', 'y', 'z', 'w']
      .slice(0, vectorSize(type))
      .map((c) => `unpackHalf2x16(packHalf2x16(vec2(x.${c}, 0.0))).x`);
    return new Helper(
      'quantizeToF16',
      (name) => `${T} ${name}(${T} x) {\n  return ${T}(${components.join(', ')});\n}`,
    );
  });
  return `${fl.nameOf(helper)}(${x})`;
});

for (const [name, [returnType, paramType, body]] of Object.entries(packing)) {
  table.set(name, (fl, _type, args) => {
    const helper = fl.helper(
      name,
      () =>
        new Helper(name, (fnName) => `${returnType} ${fnName}(${paramType} value) {\n  ${body}\n}`),
    );
    return `${fl.nameOf(helper)}(${argList(fl, args)})`;
  });
}

/**
 * Bit builtins work on `uint`s internally. `T` is the type of the argument and the result
 * (`firstLeadingBit` and the like return the type of their argument too).
 */
function bitHelper(
  fl: GlslFlattener,
  name: string,
  type: wgsir.TypeNode,
  body: (U: string, unsignedType: wgsir.TypeNode) => string,
): Helper {
  const T = fl.typeName(type);
  const U = isScalar(type) ? 'uint' : `uvec${vectorSize(type)}`;
  return fl.helper(`${name}:${T}`, () => {
    if (isUnsigned(type)) {
      return new Helper(name, (fnName) => `${T} ${fnName}(${T} x) {\n  ${body(U, type)}\n}`);
    }
    // The signed variant runs the unsigned one on the same bits
    const unsigned = bitHelper(fl, name, unsignedOf(type), body);
    return new Helper(
      name,
      (fnName, fl) =>
        `${T} ${fnName}(${T} x) {\n  return ${T}(${fl.nameOf(unsigned)}(${U}(x)));\n}`,
    );
  });
}

function unsignedOf(type: wgsir.TypeNode): wgsir.TypeNode {
  return isScalar(type) ? wgsir.u32 : [(type as wgsir.VectorTypeNode)[0], wgsir.u32];
}

function popcountOf(fl: GlslFlattener, type: wgsir.TypeNode): string {
  return fl.nameOf(bitHelper(fl, 'countOneBits', unsignedOf(type), countOneBits));
}

function bitCall(
  name: string,
  body: (fl: GlslFlattener, unsignedType: wgsir.TypeNode, U: string) => string,
): Lowering {
  return (fl, type, args) => {
    const helper = bitHelper(fl, name, type, (U, unsignedType) => body(fl, unsignedType, U));
    return `${fl.nameOf(helper)}(${argList(fl, args, type)})`;
  };
}

table.set(
  'countOneBits',
  bitCall('countOneBits', (_fl, _type, U) => countOneBits(U)),
);
table.set(
  'reverseBits',
  bitCall('reverseBits', (_fl, _type, U) => reverseBits(U)),
);
table.set(
  'countLeadingZeros',
  bitCall('countLeadingZeros', (fl, type, U) => countLeadingZeros(U, popcountOf(fl, type))),
);
table.set(
  'countTrailingZeros',
  bitCall('countTrailingZeros', (fl, type) => countTrailingZeros(popcountOf(fl, type))),
);
// The index of the lowest set bit, or all ones (-1) when there's none: the count of trailing
// zeros is 32 then, so OR-ing it with the mask of zero components gives all ones
table.set(
  'firstTrailingBit',
  bitCall('firstTrailingBit', (fl, type, U) => {
    const zero = isScalar(type) ? 'uint((x == 0u))' : `${U}(equal(x, ${U}(0u)))`;
    return `return ${countTrailingZerosOf(fl, type)}(x) | (${zero} * 0xFFFFFFFFu);`;
  }),
);
// The index of the highest set bit, or all ones (-1) when there's none, which is what
// `31 - clz(0)` wraps around to. For signed numbers, WGSL looks for the highest bit that differs
// from the sign bit, which is the highest set bit of `x ^ (x >> 31)` (arithmetic shift).
table.set('firstLeadingBit', (fl, type, args) => {
  const T = fl.typeName(type);
  const U = isScalar(type) ? 'uint' : `uvec${vectorSize(type)}`;
  const unsignedType = unsignedOf(type);
  const helper = fl.helper(
    `firstLeadingBit:${T}`,
    () =>
      new Helper('firstLeadingBit', (name, fl) => {
        const clz = countLeadingZerosOf(fl, unsignedType);
        const bits = isUnsigned(type) ? 'x' : `${U}(x ^ (x >> 31))`;
        return `${T} ${name}(${T} x) {\n  return ${T}(31u - ${clz}(${bits}));\n}`;
      }),
  );
  return `${fl.nameOf(helper)}(${argList(fl, args, type)})`;
});

function countLeadingZerosOf(fl: GlslFlattener, type: wgsir.TypeNode): string {
  return fl.nameOf(
    bitHelper(fl, 'countLeadingZeros', type, (U) => countLeadingZeros(U, popcountOf(fl, type))),
  );
}

function countTrailingZerosOf(fl: GlslFlattener, type: wgsir.TypeNode): string {
  return fl.nameOf(
    bitHelper(fl, 'countTrailingZeros', type, () => countTrailingZeros(popcountOf(fl, type))),
  );
}

table.set('extractBits', (fl, type, args) => {
  const T = fl.typeName(type);
  const helper = fl.helper(
    `extractBits:${T}`,
    () =>
      new Helper(
        'extractBits',
        (name) => `${T} ${name}(${T} e, uint offset, uint count) {\n  ${extractBits(T)}\n}`,
      ),
  );
  const [e, offset, count] = args as [wgsir.Expr, wgsir.Expr, wgsir.Expr];
  return `${fl.nameOf(helper)}(${fl.expr(e, type)}, ${fl.expr(offset, wgsir.u32)}, ${fl.expr(count, wgsir.u32)})`;
});

table.set('insertBits', (fl, type, args) => {
  const T = fl.typeName(type);
  const helper = fl.helper(
    `insertBits:${T}`,
    () =>
      new Helper(
        'insertBits',
        (name) =>
          `${T} ${name}(${T} e, ${T} newbits, uint offset, uint count) {\n  ${insertBits(T)}\n}`,
      ),
  );
  const [e, newbits, offset, count] = args as [wgsir.Expr, wgsir.Expr, wgsir.Expr, wgsir.Expr];
  return `${fl.nameOf(helper)}(${fl.expr(e, type)}, ${fl.expr(newbits, type)}, ${fl.expr(offset, wgsir.u32)}, ${fl.expr(count, wgsir.u32)})`;
});

// The products of four bytes fit in a float exactly (4 * 255 * 255 < 2^24)
table.set('dot4U8Packed', (fl, _type, args) => {
  const helper = fl.helper(
    'dot4U8Packed',
    () =>
      new Helper(
        'dot4U8Packed',
        (name) => `uint ${name}(uint a, uint b) {
  uvec4 shifts = uvec4(0u, 8u, 16u, 24u);
  vec4 x = vec4((uvec4(a) >> shifts) & 255u);
  vec4 y = vec4((uvec4(b) >> shifts) & 255u);
  return uint(dot(x, y));
}`,
      ),
  );
  return `${fl.nameOf(helper)}(${argList(fl, args, wgsir.u32)})`;
});
table.set('dot4I8Packed', (fl, _type, args) => {
  const helper = fl.helper(
    'dot4I8Packed',
    () =>
      new Helper(
        'dot4I8Packed',
        (name) => `int ${name}(uint a, uint b) {
  uvec4 shifts = uvec4(24u, 16u, 8u, 0u);
  vec4 x = vec4(ivec4(uvec4(a) << shifts) >> 24);
  vec4 y = vec4(ivec4(uvec4(b) << shifts) >> 24);
  return int(dot(x, y));
}`,
      ),
  );
  return `${fl.nameOf(helper)}(${argList(fl, args, wgsir.u32)})`;
});

/**
 * `frexp` and `modf` return structs. GLSL has no predeclared ones, so the struct (the IR's
 * intrinsic type) is declared like any other, and a helper fills it in.
 */
table.set('modf', (fl, type, args) => {
  const S = fl.typeName(type);
  const struct = (type as wgsir.IntrinsicTypeNode)[1] as wgsir.StructTypeNode;
  const T = fl.typeName(struct[2][0]?.[1] as wgsir.TypeNode);
  const helper = fl.helper(
    `modf:${S}`,
    () =>
      new Helper('modf', (name, fl) => {
        const fract = fl.memberName(struct, 'fract');
        const whole = fl.memberName(struct, 'whole');
        return `${S} ${name}(${T} x) {\n  ${S} r;\n  r.${fract} = modf(x, r.${whole});\n  return r;\n}`;
      }),
  );
  return `${fl.nameOf(helper)}(${argList(fl, args, struct[2][0]?.[1])})`;
});

table.set('frexp', (fl, type, args) => {
  const S = fl.typeName(type);
  const struct = (type as wgsir.IntrinsicTypeNode)[1] as wgsir.StructTypeNode;
  const fractType = struct[2][0]?.[1] as wgsir.TypeNode;
  const T = fl.typeName(fractType);
  const I = isScalar(fractType) ? 'int' : `ivec${vectorSize(fractType)}`;
  const B = isScalar(fractType) ? 'bool' : `bvec${vectorSize(fractType)}`;
  const ge = isScalar(fractType)
    ? (a: string, b: string) => `(${a} >= ${b})`
    : (a: string, b: string) => `greaterThanEqual(${a}, ${b})`;
  const lt = isScalar(fractType)
    ? (a: string, b: string) => `(${a} < ${b})`
    : (a: string, b: string) => `lessThan(${a}, ${b})`;
  const eq = isScalar(fractType)
    ? (a: string, b: string) => `(${a} == ${b})`
    : (a: string, b: string) => `equal(${a}, ${b})`;
  const helper = fl.helper(
    `frexp:${S}`,
    () =>
      // log2 is the exponent up to rounding, so the result is nudged by one step either way. The
      // scaling is split in two, since 2^-e alone isn't representable for the largest exponents.
      new Helper(
        'frexp',
        (name) => `${S} ${name}(${T} x) {
  ${I} e = ${I}(floor(log2(abs(x)))) + 1;
  ${T} f = (x * exp2(${T}(-(e / 2)))) * exp2(${T}((e / 2) - e));
  ${B} big = ${ge('abs(f)', `${T}(1.0)`)};
  f = mix(f, f * 0.5, big);
  e = e + ${I}(big);
  ${B} small = ${lt('abs(f)', `${T}(0.5)`)};
  f = mix(f, f * 2.0, small);
  e = e - ${I}(small);
  ${B} zero = ${eq('x', `${T}(0.0)`)};
  return ${S}(mix(f, ${T}(0.0), zero), ${I}(mix(${T}(e), ${T}(0.0), zero)));
}`,
      ),
  );
  return `${fl.nameOf(helper)}(${argList(fl, args, fractType)})`;
});

table.set('select', (fl, type, args) => {
  const [falseValue, trueValue, condition] = args as [wgsir.Expr, wgsir.Expr, wgsir.Expr];
  const f = fl.expr(falseValue, type);
  const t = fl.expr(trueValue, type);
  const c = fl.expr(condition);
  const scalarCondition = isScalar(wgsir.typeOf(condition));
  const floatVector =
    wgsir.isVectorType(type) && (scalarOf(type) === wgsir.f32 || scalarOf(type) === wgsir.f16);
  if (floatVector) {
    // `mix` with a boolean vector picks components, and evaluates both sides like WGSL does
    return `mix(${f}, ${t}, ${scalarCondition ? `bvec${vectorSize(type)}(${c})` : c})`;
  }
  if (scalarCondition) {
    return `(${c} ? ${t} : ${f})`;
  }
  if (isScalar(type)) {
    throw new Error('GLSL select() with scalar branches requires a scalar boolean condition');
  }
  // ES 3.00's `mix` only picks between float vectors, other vectors are picked component-wise
  const T = fl.typeName(type);
  const helper = fl.helper(`select:${T}`, () => {
    const components = ['x', 'y', 'z', 'w']
      .slice(0, vectorSize(type))
      .map((i) => `(c.${i} ? t.${i} : f.${i})`);
    return new Helper(
      'select',
      (name) =>
        `${T} ${name}(${T} f, ${T} t, bvec${vectorSize(type)} c) {\n  return ${T}(${components.join(', ')});\n}`,
    );
  });
  return `${fl.nameOf(helper)}(${f}, ${t}, ${c})`;
});

table.set('bitcast', (fl, type, args) => {
  const arg = args[0] as wgsir.Expr;
  const code = fl.expr(arg, type);
  const from = scalarOf(wgsir.typeOf(arg));
  const to = scalarOf(type);
  if (from === to) {
    return code;
  }
  if (from === wgsir.f32 && to === wgsir.u32) return `floatBitsToUint(${code})`;
  if (from === wgsir.f32 && to === wgsir.i32) return `floatBitsToInt(${code})`;
  if (from === wgsir.u32 && to === wgsir.f32) return `uintBitsToFloat(${code})`;
  if (from === wgsir.i32 && to === wgsir.f32) return `intBitsToFloat(${code})`;
  // Converting between int and uint keeps the bits as they are
  if (from === wgsir.i32 && to === wgsir.u32) return `${fl.typeName(type)}(${code})`;
  if (from === wgsir.u32 && to === wgsir.i32) return `${fl.typeName(type)}(${code})`;
  return unsupported('bitcast between types of different sizes');
});

table.set('arrayLength', (_fl, _type, args) => {
  const pointer = wgsir.typeOf(args[0] as wgsir.Expr);
  const array = typeof pointer === 'object' && pointer[0] === wgsir.ptrKind ? pointer[2] : pointer;
  if (typeof array === 'object' && array[0] === wgsir.arrayKind && array[2] !== 0) {
    return `${array[2]}u`;
  }
  return unsupported('runtime-sized arrays');
});

// ---------------------------------------------------------------------------------------------
// Textures
// ---------------------------------------------------------------------------------------------

function textureKind(texture: wgsir.Expr): number {
  const type = wgsir.typeOf(texture);
  return typeof type === 'number' ? type : type[0];
}

function isArrayed(kind: number) {
  return kind === wgsir.texture2dArrayKind || kind === wgsir.textureDepth2dArray;
}

function isDepth(kind: number) {
  return kind >= wgsir.textureDepth2d && kind <= wgsir.textureDepthMultisampled2d;
}

function checkSampled(kind: number, name: string) {
  const supported =
    kind === wgsir.texture2dKind ||
    kind === wgsir.texture2dArrayKind ||
    kind === wgsir.texture3dKind ||
    kind === wgsir.textureCubeKind ||
    kind === wgsir.textureDepth2d ||
    kind === wgsir.textureDepth2dArray ||
    kind === wgsir.textureDepthCube;
  if (!supported) {
    unsupported(`${name} on this kind of texture`);
  }
}

function asFloat(fl: GlslFlattener, expr: wgsir.Expr): string {
  const type = wgsir.typeOf(expr);
  return type === wgsir.f32 || type === wgsir.abstractInt || type === wgsir.abstractFloat
    ? fl.expr(expr, wgsir.f32)
    : `float(${fl.expr(expr)})`;
}

function asInt(fl: GlslFlattener, expr: wgsir.Expr): string {
  const type = wgsir.typeOf(expr);
  if (type === wgsir.i32 || type === wgsir.abstractInt) {
    return fl.expr(expr, wgsir.i32);
  }
  if (wgsir.isVectorType(type)) {
    return scalarOf(type) === wgsir.i32
      ? fl.expr(expr)
      : `ivec${vectorSize(type)}(${fl.expr(expr)})`;
  }
  return `int(${fl.expr(expr)})`;
}

/**
 * Textures that WebGL rendered to are stored bottom-up. The root tells the shader whether that's
 * the case through a uniform next to each 2D texture, and the coordinates are flipped to match.
 */
function flipUniform(fl: GlslFlattener, texture: wgsir.Expr): string | undefined {
  const info = fl.textures.get(texture);
  const kind = textureKind(texture);
  if (
    info === undefined ||
    (kind !== wgsir.texture2dKind && kind !== wgsir.texture2dArrayKind) ||
    // Only ever uploaded, rows top-down
    isDataTexture(texture)
  ) {
    return undefined;
  }
  const helper = fl.helper(
    info,
    () => new Helper(`${info.name}_flipY`, (name) => `uniform bool ${name};`),
  );
  info.flipName = fl.nameOf(helper);
  return info.flipName;
}

function flippedCoords(fl: GlslFlattener, texture: wgsir.Expr, coords: string): string {
  const flip = flipUniform(fl, texture);
  if (flip === undefined) {
    return coords;
  }
  const helper = fl.helper(
    'flipYConditionally',
    () =>
      new Helper(
        'flipYConditionally',
        (name) => `vec2 ${name}(vec2 coords, bool flip) {
  return mix(coords, vec2(coords.x, (1.0 - coords.y)), bvec2(flip));
}`,
      ),
  );
  return `${fl.nameOf(helper)}(${coords}, ${flip})`;
}

/** `texture()` and friends take array layers as the last coordinate */
function sampleCoords(
  fl: GlslFlattener,
  kind: number,
  args: readonly wgsir.Expr[],
  texture: wgsir.Expr,
) {
  const coords = flippedCoords(fl, texture, fl.expr(args[2] as wgsir.Expr, wgsir.f32));
  if (isArrayed(kind)) {
    return { coords: `vec3(${coords}, ${fl.expr(args[3] as wgsir.Expr)})`, rest: args.slice(4) };
  }
  return { coords, rest: args.slice(3) };
}

function sampling(name: string, glslName: string, extra: number): Lowering {
  return (fl, _type, args) => {
    const [texture, sampler] = args as [wgsir.Expr, wgsir.Expr];
    const kind = textureKind(texture);
    checkSampled(kind, name);
    const textureName = fl.sampledTexture(texture, sampler);
    const { coords, rest } = sampleCoords(fl, kind, args, texture);
    const params = rest
      .slice(0, extra)
      .map((arg) => (name === 'textureSampleGrad' ? fl.expr(arg, wgsir.f32) : asFloat(fl, arg)));
    // The offset comes last in WGSL, and so it does in GLSL, except that the bias goes after it
    const offset = rest[extra];
    const withOffset = (offsetCode: string) =>
      name === 'textureSampleBias'
        ? `${glslName}Offset(${[textureName, coords, offsetCode, ...params].join(', ')})`
        : `${glslName}Offset(${[textureName, coords, ...params, offsetCode].join(', ')})`;
    let call: string;
    if (offset === undefined) {
      call = `${glslName}(${[textureName, coords, ...params].join(', ')})`;
    } else {
      const offsetCode = fl.expr(offset);
      const flip = flipUniform(fl, texture);
      // In a flipped texture, rows go the other way. Offsets have to be constant expressions, so
      // the flip picks between two calls, rather than flipping the offset.
      call =
        flip === undefined
          ? withOffset(offsetCode)
          : `(${flip} ? ${withOffset(`(${offsetCode} * ivec2(1, -1))`)} : ${withOffset(offsetCode)})`;
    }
    return isDepth(kind) ? `${call}.x` : call;
  };
}

table.set('textureSample', sampling('textureSample', 'texture', 0));
table.set('textureSampleBias', sampling('textureSampleBias', 'texture', 1));
table.set('textureSampleLevel', sampling('textureSampleLevel', 'textureLod', 1));
table.set('textureSampleGrad', sampling('textureSampleGrad', 'textureGrad', 2));

table.set('textureLoad', (fl, _type, args) => {
  const texture = args[0] as wgsir.Expr;
  const kind = textureKind(texture);
  checkSampled(kind, 'textureLoad');
  const textureName = fl.expr(texture);
  let coords = asInt(fl, args[1] as wgsir.Expr);
  const level = asInt(fl, args[isArrayed(kind) ? 3 : 2] as wgsir.Expr);
  const flip = flipUniform(fl, texture);
  if (flip !== undefined) {
    const helper = fl.helper(
      'flipTexelYConditionally',
      () =>
        new Helper(
          'flipTexelYConditionally',
          (name) => `ivec2 ${name}(ivec2 coords, ivec2 size, bool flip) {
  return (flip ? ivec2(coords.x, ((size.y - 1) - coords.y)) : coords);
}`,
        ),
    );
    coords = `${fl.nameOf(helper)}(${coords}, textureSize(${textureName}, ${level}).xy, ${flip})`;
  }
  if (isArrayed(kind)) {
    coords = `ivec3(${coords}, ${asInt(fl, args[2] as wgsir.Expr)})`;
  }
  const call = `texelFetch(${textureName}, ${coords}, ${level})`;
  return isDepth(kind) ? `${call}.x` : call;
});

table.set('textureDimensions', (fl, type, args) => {
  const texture = args[0] as wgsir.Expr;
  const kind = textureKind(texture);
  checkSampled(kind, 'textureDimensions');
  const level = args[1] === undefined ? '0' : asInt(fl, args[1]);
  const size = `textureSize(${fl.expr(texture)}, ${level})`;
  // Arrays have their layer count as the last component, and cubes are two-dimensional
  return kind === wgsir.texture3dKind
    ? `${fl.typeName(type)}(${size})`
    : `${fl.typeName(type)}(${isArrayed(kind) ? `${size}.xy` : size})`;
});

table.set('textureNumLayers', (fl, _type, args) => {
  const texture = args[0] as wgsir.Expr;
  if (!isArrayed(textureKind(texture))) {
    unsupported('textureNumLayers on this kind of texture');
  }
  return `uint(textureSize(${fl.expr(texture)}, 0).z)`;
});

const unsupportedBuiltins: Record<string, string> = {
  textureStore: 'GLSL ES 3.00 has no storage textures',
  textureGather: 'GLSL ES 3.00 has no texture gathers',
  textureGatherCompare: 'GLSL ES 3.00 has no texture gathers',
  textureSampleCompare: 'depth comparison sampling is not implemented yet',
  textureSampleCompareLevel: 'depth comparison sampling is not implemented yet',
  textureSampleBaseClampToEdge: 'external textures are not available in WebGL',
  textureNumLevels: 'GLSL ES 3.00 can not query the number of mip levels',
  textureNumSamples: 'WebGL has no multisampled textures',
  workgroupBarrier: 'WebGL has no compute shaders',
  storageBarrier: 'WebGL has no compute shaders',
  textureBarrier: 'WebGL has no compute shaders',
  workgroupUniformLoad: 'WebGL has no compute shaders',
};

export function builtinCall(fl: GlslFlattener, node: wgsir.BuiltinCallNode): string {
  const [, type, name, args] = node;
  const lowering = table.get(name);
  if (lowering !== undefined) {
    return lowering(fl, type, args);
  }
  if (name.startsWith('atomic')) {
    return unsupported(name, 'WebGL has no atomics');
  }
  if (name.startsWith('subgroup') || name.startsWith('quad')) {
    return unsupported(name, 'WebGL has no subgroup operations');
  }
  return unsupported(name, unsupportedBuiltins[name]);
}
