import {
  describeIrNode,
  sourceOf,
  wgsir as ir,
  wgsirTyping as typing,
  type IoVariable,
  type NamingRules,
  type PrintContext,
  type Printer,
} from 'typegpu/~internal';
import { DEV } from '../env.ts';
import { WebGLFallbackUnsupportedError } from '../errors.ts';
import { glslBase, isReservedInGlsl } from './names.ts';

export type GlslStage = 'vertex' | 'fragment';

/** What the GLSL lowering passes found, for the printer */
export interface GlslModuleInfo {
  /** Entry functions after lowering, each printed as `void main()` */
  readonly entries: ReadonlyMap<ir.FnDecl, string>;
  readonly io: ReadonlyMap<ir.GlobalVarDecl, IoVariable>;
  /** Parameters passed by reference (`inout`) */
  readonly byReference: ReadonlySet<ir.ParamDecl>;
}

function fail(message: string, at: ir.IRNode | undefined, ctx: PrintContext): never {
  const source = (at && sourceOf(at)) ?? sourceOf(ctx.decl);
  const where = source ? ` (${source.label})` : '';
  throw new Error(`${message}, in ${describeIrNode(ctx.decl)}${where}`);
}

function unsupported(operation: string, reason?: string): never {
  throw new WebGLFallbackUnsupportedError(operation, reason);
}

// ---------------------------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------------------------

const matrixNames = [
  'mat2',
  'mat2x3',
  'mat2x4',
  'mat3x2',
  'mat3',
  'mat3x4',
  'mat4x2',
  'mat4x3',
  'mat4',
];

function scalarName(t: ir.TypeNode): string | undefined {
  switch (t) {
    case ir.f32:
    case ir.f16:
    case ir.abstractFloat:
      return 'float';
    case ir.i32:
    case ir.abstractInt:
      return 'int';
    case ir.u32:
      return 'uint';
    case ir.bool:
      return 'bool';
  }
  return undefined;
}

function vectorPrefix(component: ir.TypeNode): string {
  switch (component) {
    case ir.i32:
    case ir.abstractInt:
      return 'ivec';
    case ir.u32:
      return 'uvec';
    case ir.bool:
      return 'bvec';
  }
  return 'vec';
}

function samplerPrefix(sampleType: ir.TypeNode): string {
  return sampleType === ir.i32 ? 'i' : sampleType === ir.u32 ? 'u' : '';
}

/** The type without its array dimensions, e.g. `float` for `float[2][3]` */
function baseType(t: ir.TypeNode, ctx: PrintContext, at?: ir.IRNode): string {
  if (typeof t === 'number') {
    const scalar = scalarName(t);
    if (scalar !== undefined) {
      return scalar;
    }
    switch (t) {
      case ir.voidType:
        return 'void';
      case ir.textureDepth2d:
        return 'sampler2DShadow';
      case ir.textureDepth2dArray:
        return 'sampler2DArrayShadow';
      case ir.textureDepthCube:
        return 'samplerCubeShadow';
      case ir.sampler:
      case ir.samplerComparison:
        return fail("Samplers by themselves aren't represented in GLSL", at, ctx);
    }
    return fail(`The type ${t} can't be spelled out in GLSL`, at, ctx);
  }
  const kind = t[0];
  if (kind >= ir.vec2Kind && kind <= ir.vec4Kind) {
    return `${vectorPrefix(t[1] as ir.TypeNode)}${kind - ir.vec2Kind + 2}`;
  }
  if (kind >= ir.mat2x2Kind && kind <= ir.mat4x4Kind) {
    return matrixNames[kind - ir.mat2x2Kind] as string;
  }
  switch (kind) {
    case ir.structKind:
      return ctx.name(t);
    case ir.arrayKind:
      return baseType(t[1], ctx, at);
    case ir.texture2dKind:
      return `${samplerPrefix(t[1] as ir.TypeNode)}sampler2D`;
    case ir.texture2dArrayKind:
      return `${samplerPrefix(t[1] as ir.TypeNode)}sampler2DArray`;
    case ir.texture3dKind:
      return `${samplerPrefix(t[1] as ir.TypeNode)}sampler3D`;
    case ir.textureCubeKind:
      return `${samplerPrefix(t[1] as ir.TypeNode)}samplerCube`;
    case ir.externalNameKind:
      return t[1];
    case ir.ptrKind:
      return fail('Pointers have no GLSL spelling', at, ctx);
    case ir.atomicKind:
      return unsupported('atomics');
  }
  return fail(`The type of kind ${kind} can't be spelled out in GLSL`, at, ctx);
}

/** `[2][3]` for `array<array<f32, 3>, 2>` */
function arraySuffix(t: ir.TypeNode, ctx: PrintContext, at?: ir.IRNode): string {
  let suffix = '';
  let current = t;
  while (typeof current === 'object' && current[0] === ir.arrayKind) {
    const count = current[2];
    if (count === 0) {
      unsupported('runtime-sized arrays');
    }
    suffix += `[${typeof count === 'number' ? count : expr(count, ctx)}]`;
    current = current[1];
  }
  void at;
  return suffix;
}

/** A type in a position without a name, e.g. a constructor or a return type: `float[2]` */
function type(t: ir.TypeNode, ctx: PrintContext, at?: ir.IRNode): string {
  return `${baseType(t, ctx, at)}${arraySuffix(t, ctx, at)}`;
}

/** A declared name with its type: `float values[4]` */
function declarator(t: ir.TypeNode, name: string, ctx: PrintContext, at?: ir.IRNode): string {
  return `${baseType(t, ctx, at)} ${name}${arraySuffix(t, ctx, at)}`;
}

// ---------------------------------------------------------------------------------------------
// Literals and zero values
// ---------------------------------------------------------------------------------------------

/** GLSL floats need a `.` or an exponent, nothing converts an `int` to a `float` implicitly */
function float(value: number): string {
  if (!Number.isFinite(value)) {
    throw new Error(`Value '${value}' is not representable in GLSL.`);
  }
  const decimal = Number.isInteger(value) && Math.abs(value) < 1e21 ? `${value}.0` : `${value}`;
  const exponential = value.toExponential();
  return exponential.length < decimal.length ? exponential : decimal;
}

/** `scalar` is the type the literal is printed as (an abstract literal takes its context's) */
function literal(value: number | bigint | boolean, scalar: ir.TypeNode): string {
  if (typeof value === 'boolean') {
    return value ? 'true' : 'false';
  }
  const number = Number(value);
  switch (scalar) {
    case ir.u32:
      return `${number}u`;
    case ir.i32:
    case ir.abstractInt:
      if (!Number.isInteger(number) || number < -2147483648 || number > 4294967295) {
        throw new Error(`Value '${value}' is not representable as a GLSL int.`);
      }
      // The literal is the positive number negated, and 2147483648 doesn't fit in an int
      return number === -2147483648 ? '(-2147483647 - 1)' : `${number}`;
    case ir.bool:
      return number !== 0 ? 'true' : 'false';
  }
  return Object.is(number, -0) ? '-0.0' : float(number);
}

function zero(t: ir.TypeNode, ctx: PrintContext, at?: ir.IRNode): string {
  const scalar = typing.componentOf(t);
  if (typeof t === 'number') {
    return literal(0, t);
  }
  const kind = t[0];
  if (kind >= ir.vec2Kind && kind <= ir.mat4x4Kind && scalar !== undefined) {
    // Vector and matrix constructors convert their arguments
    return `${type(t, ctx, at)}(${scalar === ir.bool ? 'false' : '0'})`;
  }
  if (kind === ir.structKind) {
    return `${ctx.name(t)}(${t[2].map(([, member]) => zero(member, ctx, at)).join(', ')})`;
  }
  if (kind === ir.arrayKind && typeof t[2] === 'number') {
    const element = zero(t[1], ctx, at);
    return `${type(t, ctx, at)}(${Array.from({ length: t[2] }, () => element).join(', ')})`;
  }
  return fail(`The zero value of this type has no GLSL spelling`, at, ctx);
}

// ---------------------------------------------------------------------------------------------
// Expressions
//
// Parentheses come from GLSL's (C's) precedence levels. An operand whose level is lower than its
// position allows is parenthesized. Abstract values take the type their context expects, since
// GLSL converts nothing implicitly (`float x = 1;` is an error).
// ---------------------------------------------------------------------------------------------

const PRIMARY = 17;
const UNARY = 15;
const TERNARY = 3;

const binaryLevels: Record<string, number> = {
  '*': 14,
  '/': 14,
  '%': 14,
  '+': 13,
  '-': 13,
  '<<': 12,
  '>>': 12,
  '<': 11,
  '<=': 11,
  '>': 11,
  '>=': 11,
  '==': 10,
  '!=': 10,
  '&': 9,
  '^': 8,
  '|': 7,
  '&&': 6,
  '||': 4,
};

const vectorComparisons: Record<string, string> = {
  '==': 'equal',
  '!=': 'notEqual',
  '<': 'lessThan',
  '<=': 'lessThanEqual',
  '>': 'greaterThan',
  '>=': 'greaterThanEqual',
};

/** A printed expression and its precedence level */
interface Printed {
  readonly text: string;
  readonly level: number;
}

function isNegativeLiteral(node: ir.ExprNode): boolean {
  if (node[0] !== ir.literalKind) return false;
  const value = node[2];
  return typeof value !== 'boolean' && (value < 0 || Object.is(value, -0));
}

/** The type an abstract expression is printed as, when its context expects `expected` */
function concreteFor(node: ir.ExprNode, expected: ir.TypeNode | undefined): ir.TypeNode {
  const own = node[1];
  if (!typing.isAbstract(own)) {
    return own;
  }
  const component = expected === undefined ? undefined : typing.componentOf(expected);
  if (component === undefined || typing.isAbstract(component)) {
    return typing.concretize(own);
  }
  if (typeof own === 'number') {
    return component;
  }
  if (own[0] === ir.arrayKind) {
    return typing.concretize(own);
  }
  return [own[0], component] as ir.TypeNode;
}

function printed(node: ir.ExprNode, ctx: PrintContext, expected?: ir.TypeNode): Printed {
  switch (node[0]) {
    case ir.literalKind: {
      const t = concreteFor(node, expected);
      const text = literal(node[2], t);
      return { text, level: text.startsWith('-') ? UNARY : PRIMARY };
    }
    case ir.constructKind:
      return construct(node, ctx, expected);
    case ir.unaryKind: {
      const [, , op, inner] = node;
      if (op === '&' || op === '*') {
        return fail('Pointers have no GLSL spelling', node, ctx);
      }
      const operand = operand_(
        inner,
        UNARY,
        ctx,
        typing.isAbstract(node[1]) ? expected : undefined,
      );
      // `- -x` would read as a decrement
      const text = op === '-' && operand.startsWith('-') ? `-(${operand})` : `${op}${operand}`;
      return { text, level: UNARY };
    }
    case ir.binaryKind:
      return binary(node, ctx, expected);
    case ir.callKind: {
      const callee = node[2];
      const name = callee[0] === ir.externalNameKind ? callee[1] : ctx.name(callee);
      const params = callee[0] === ir.fnKind ? callee[3] : undefined;
      const args = node[3].map((arg, i) => expr(arg, ctx, params?.[i]?.[1])).join(', ');
      return { text: `${name}(${args})`, level: PRIMARY };
    }
    case ir.builtinCallKind:
      return builtinCall(node, ctx);
    case ir.memberKind:
    case ir.swizzleKind:
      return { text: `${operand_(node[2], PRIMARY, ctx)}.${node[3]}`, level: PRIMARY };
    case ir.indexKind:
      return {
        text: `${operand_(node[2], PRIMARY, ctx)}[${expr(node[3], ctx)}]`,
        level: PRIMARY,
      };
    case ir.rawExprKind:
      return { text: raw(node[3], node[2], node, ctx), level: rawLevel(node[3]) };
    case ir.externalValueKind:
      return { text: node[2], level: PRIMARY };
  }
  // References to value declarations. An abstract one is declared with its concrete type.
  const name = ctx.name(node);
  // `isAbstract` sees no component in an array, so arrays of abstract elements are checked first
  if (expected !== undefined && isArray(node[1]) && isArray(expected)) {
    const own = typing.concretize(node[1]);
    return { text: convertArray(name, own, expected, ctx, node), level: PRIMARY };
  }
  if (expected !== undefined && typing.isAbstract(node[1])) {
    const wanted = concreteFor(node, expected);
    if (!typing.typesEqual(wanted, typing.concretize(node[1]))) {
      return call(type(wanted, ctx, node), [name]);
    }
  }
  return { text: name, level: PRIMARY };
}

const isArray = (t: ir.TypeNode): t is ir.ArrayTypeNode =>
  typeof t !== 'number' && t[0] === ir.arrayKind;

/** GLSL converts no arrays, so an array of another element type is rebuilt element by element */
function convertArray(
  text: string,
  from: ir.TypeNode,
  to: ir.TypeNode,
  ctx: PrintContext,
  node: ir.Node,
): string {
  if (typing.typesEqual(from, to)) {
    return text;
  }
  if (!isArray(from) || !isArray(to) || typeof to[2] !== 'number') {
    return `${type(to, ctx, node)}(${text})`;
  }
  const elements = Array.from({ length: to[2] }, (_, i) =>
    convertArray(`${text}[${i}]`, from[1], to[1], ctx, node),
  );
  return `${type(to, ctx, node)}(${elements.join(', ')})`;
}

/** `node` as a value of type `target`, converted only when it isn't one already */
function convert(node: ir.ExprNode, target: ir.TypeNode, ctx: PrintContext): string {
  const text = expr(node, ctx, target);
  return typing.typesEqual(concreteFor(node, target), target)
    ? text
    : `${type(target, ctx, node)}(${text})`;
}

export function expr(node: ir.ExprNode, ctx: PrintContext, expected?: ir.TypeNode): string {
  return printed(node, ctx, expected).text;
}

function operand_(
  node: ir.ExprNode,
  level: number,
  ctx: PrintContext,
  expected?: ir.TypeNode,
): string {
  const result = printed(node, ctx, expected);
  return result.level >= level ? result.text : `(${result.text})`;
}

function binary(node: ir.BinaryNode, ctx: PrintContext, expected?: ir.TypeNode): Printed {
  const [, resultType, op, lhs, rhs] = node;
  // An abstract operand takes the type of the other one, or of what the context expects
  const lhsAbstract = typing.isAbstract(lhs[1]);
  const rhsAbstract = typing.isAbstract(rhs[1]);
  const context = typing.isAbstract(resultType) ? expected : resultType;
  const lhsExpected = lhsAbstract ? (rhsAbstract ? context : rhs[1]) : undefined;
  const rhsExpected = rhsAbstract ? (lhsAbstract ? context : lhs[1]) : undefined;
  const comparison = vectorComparisons[op];
  if (comparison !== undefined && (typing.isVector(lhs[1]) || typing.isVector(rhs[1]))) {
    return {
      text: `${comparison}(${expr(lhs, ctx, lhsExpected)}, ${expr(rhs, ctx, rhsExpected)})`,
      level: PRIMARY,
    };
  }
  if (op === '%' && typing.componentOf(resultType) !== undefined) {
    const component = typing.componentOf(resultType);
    if (component === ir.f32 || component === ir.f16 || component === ir.abstractFloat) {
      return fail("Floating point '%' has to be lowered before printing", node, ctx);
    }
  }
  const level = binaryLevels[op] as number;
  // Left-associative: the left operand may have the same level, the right one has to bind tighter
  const left = operand_(lhs, level, ctx, lhsExpected);
  const right = operand_(rhs, level + 1, ctx, rhsExpected);
  return { text: `${left} ${op} ${right}`, level };
}

function list(
  args: readonly ir.ExprNode[],
  ctx: PrintContext,
  expected?: (i: number) => ir.TypeNode | undefined,
): string {
  let result = '';
  for (let i = 0; i < args.length; i++) {
    result += `${i === 0 ? '' : ', '}${expr(args[i] as ir.ExprNode, ctx, expected?.(i))}`;
  }
  return result;
}

function construct(node: ir.ConstructNode, ctx: PrintContext, expected?: ir.TypeNode): Printed {
  const t = concreteFor(node, expected);
  const args = node[2];
  if (args.length === 0) {
    return { text: zero(t, ctx, node), level: PRIMARY };
  }
  const [first] = args as [ir.ExprNode];
  // A conversion to the type the value has already is a copy, which GLSL spells as the value
  if (args.length === 1 && typing.typesEqual(concreteFor(first, t), t)) {
    return printed(first, ctx, t);
  }
  if (typeof t === 'object' && t[0] === ir.structKind) {
    const members = t[2];
    return call(ctx.name(t), [list(args, ctx, (i) => members[i]?.[1])]);
  }
  if (typeof t === 'object' && t[0] === ir.arrayKind) {
    return call(type(t, ctx, node), [list(args, ctx, () => t[1])]);
  }
  // Vector, matrix and scalar constructors convert their arguments, so an integer literal stays
  // one where it fits
  const component = typing.componentOf(t);
  return call(type(t, ctx, node), [
    list(args, ctx, (i) => (isIntLiteral(args[i] as ir.ExprNode) ? ir.i32 : component)),
  ]);
}

function isIntLiteral(node: ir.ExprNode): boolean {
  if (node[0] !== ir.literalKind || node[1] !== ir.abstractInt) return false;
  const value = node[2] as number;
  return Number.isInteger(value) && value >= -2147483648 && value <= 2147483647;
}

function rawLevel(parts: ir.RawParts): number {
  return parts.length === 1 &&
    typeof parts[0] === 'string' &&
    /^[\w.]+(\([^()]*\))?$/u.test(parts[0])
    ? PRIMARY
    : 0;
}

const consoleLogComment = '/* console.log() */';
let warnedAboutConsoleLog = false;

function raw(
  parts: ir.RawParts,
  language: ir.Language,
  node: ir.IRNode,
  ctx: PrintContext,
): string {
  if (language !== 'glsl') {
    fail(`Raw ${language} code can't be printed as GLSL`, node, ctx);
  }
  if (DEV && !warnedAboutConsoleLog && parts.length === 1 && parts[0] === consoleLogComment) {
    // What `console.log` turns into for a target without logs, see `LogGeneratorNullImpl`
    warnedAboutConsoleLog = true;
    console.warn(
      "WebGL fallback: 'console.log' isn't supported by WebGL 2, the call will be omitted.",
    );
  }
  let result = '';
  for (const part of parts) {
    if (typeof part === 'string') {
      result += part;
    } else if (part === ir.rawSelf) {
      result += ctx.name(node as ir.RawDecl);
    } else if (typeof part === 'object' && part[0] === ir.useKind) {
      continue;
    } else if (ir.isType(part)) {
      result += type(part, ctx, node);
    } else if (ir.isExpr(part)) {
      result += operand_(part, PRIMARY, ctx);
    } else if (ir.isDecl(part)) {
      result += ctx.name(part);
    } else {
      fail(`A raw hole of kind ${ir.kindOf(part)} can't be printed`, node, ctx);
    }
  }
  return result;
}

// ---------------------------------------------------------------------------------------------
// Builtin functions
// ---------------------------------------------------------------------------------------------

const renamed: Record<string, string> = {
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
};

/** The signed integer type of the same shape, which `texelFetch` takes its coordinates as */
function signed(t: ir.TypeNode): ir.TypeNode {
  return typing.isVector(t) ? [t[0], ir.i32] : ir.i32;
}

function isArrayTexture(t: ir.TypeNode): boolean {
  return (typeof t === 'object' && t[0] === ir.texture2dArrayKind) || t === ir.textureDepth2dArray;
}

function call(name: string, args: readonly string[]): Printed {
  return { text: `${name}(${args.join(', ')})`, level: PRIMARY };
}

/**
 * The coordinates of a sampling call, with the array index of an array texture folded in:
 * `vec3(coords, float(index))`.
 */
function coordinates(
  texture: ir.ExprNode,
  args: readonly ir.ExprNode[],
  ctx: PrintContext,
): [coords: string, rest: readonly ir.ExprNode[]] {
  const coords = args[0] as ir.ExprNode;
  if (!isArrayTexture(texture[1])) {
    return [expr(coords, ctx), args.slice(1)];
  }
  const index = args[1] as ir.ExprNode;
  return [`vec3(${expr(coords, ctx)}, ${convert(index, ir.f32, ctx)})`, args.slice(2)];
}

function bitcast(node: ir.BuiltinCallNode, ctx: PrintContext): Printed {
  const [, target, , [source]] = node;
  const from = typing.componentOf((source as ir.ExprNode)[1]);
  const to = typing.componentOf(target);
  const value = expr(source as ir.ExprNode, ctx);
  if (from === to) {
    return printed(source as ir.ExprNode, ctx);
  }
  const fn =
    to === ir.f32
      ? from === ir.u32
        ? 'uintBitsToFloat'
        : 'intBitsToFloat'
      : from === ir.f32 || from === ir.abstractFloat
        ? to === ir.u32
          ? 'floatBitsToUint'
          : 'floatBitsToInt'
        : // Between int and uint, a conversion keeps the bits
          type(target, ctx, node);
  return call(fn, [value]);
}

function builtinCall(node: ir.BuiltinCallNode, ctx: PrintContext): Printed {
  const [, resultType, name, args] = node;
  // Abstract arguments take the component of the first concrete argument, or of the result
  const concrete = args.find((arg) => !typing.isAbstract(arg[1]));
  const component = typing.componentOf(concrete ? concrete[1] : typing.concretize(resultType));
  const all = (from = 0) => args.slice(from).map((arg) => expr(arg, ctx, component));
  switch (name) {
    case 'select': {
      const [falsy, truthy, condition] = args as [ir.ExprNode, ir.ExprNode, ir.ExprNode];
      const f = expr(falsy, ctx, resultType);
      const t = expr(truthy, ctx, resultType);
      if (!typing.isVector(condition[1])) {
        const isFloat = typing.isFloatScalar(typing.componentOf(resultType) ?? ir.bool);
        if (typing.isVector(resultType) && isFloat) {
          const size = (resultType as ir.VectorTypeNode)[0] - ir.vec2Kind + 2;
          return call('mix', [f, t, `bvec${size}(${expr(condition, ctx)})`]);
        }
        return {
          text: `${operand_(condition, TERNARY + 1, ctx)} ? ${t} : ${f}`,
          level: TERNARY,
        };
      }
      if (!typing.isFloatScalar(typing.componentOf(resultType) ?? ir.bool)) {
        return unsupported(
          'select() of integer or boolean vectors with a vector condition',
          "GLSL ES 3.00's mix() selects only floats",
        );
      }
      return call('mix', [f, t, expr(condition, ctx)]);
    }
    case 'saturate':
      return call('clamp', [
        ...all(),
        literal(0, component ?? ir.f32),
        literal(1, component ?? ir.f32),
      ]);
    case 'bitcast':
      return bitcast(node, ctx);
    case 'fma':
      return {
        text: `${operand_(args[0] as ir.ExprNode, 14, ctx, component)} * ${operand_(args[1] as ir.ExprNode, 14, ctx, component)} + ${operand_(args[2] as ir.ExprNode, 14, ctx, component)}`,
        level: 13,
      };
    case 'textureSample':
    case 'textureSampleBias':
    case 'textureSampleLevel':
    case 'textureSampleGrad':
    case 'textureSampleCompare':
    case 'textureSampleCompareLevel':
    case 'textureSampleBaseClampToEdge': {
      // The sampler is gone, paired with the texture (see `pairTextureSamplers`)
      const texture = args[0] as ir.ExprNode;
      const t = expr(texture, ctx);
      const [coords, rest] = coordinates(texture, args.slice(1), ctx);
      const r = rest.map((arg, i) =>
        name === 'textureSampleLevel' && i === 0 ? convert(arg, ir.f32, ctx) : expr(arg, ctx),
      );
      switch (name) {
        case 'textureSample':
        case 'textureSampleBaseClampToEdge':
          return r.length > 0
            ? call('textureOffset', [t, coords, ...r])
            : call('texture', [t, coords]);
        case 'textureSampleBias':
          return r.length > 1
            ? call('textureOffset', [t, coords, r[1] as string, r[0] as string])
            : call('texture', [t, coords, r[0] as string]);
        case 'textureSampleLevel':
          return r.length > 1
            ? call('textureLodOffset', [t, coords, r[0] as string, r[1] as string])
            : call('textureLod', [t, coords, r[0] as string]);
        case 'textureSampleGrad':
          return r.length > 2
            ? call('textureGradOffset', [t, coords, ...r])
            : call('textureGrad', [t, coords, ...r]);
        default: {
          // Depth comparison: the reference is the last coordinate
          const [reference, ...offset] = r;
          const size = isArrayTexture(texture[1]) ? 4 : 3;
          const withReference = `vec${size}(${coords}, ${reference})`;
          return name === 'textureSampleCompareLevel'
            ? call(offset.length ? 'textureLodOffset' : 'textureLod', [
                t,
                withReference,
                '0.0',
                ...offset,
              ])
            : call(offset.length ? 'textureOffset' : 'texture', [t, withReference, ...offset]);
        }
      }
    }
    case 'textureLoad': {
      const texture = args[0] as ir.ExprNode;
      const t = expr(texture, ctx);
      const coords = args[1] as ir.ExprNode;
      if (isArrayTexture(texture[1])) {
        const index = convert(args[2] as ir.ExprNode, ir.i32, ctx);
        const level = args[3] ? convert(args[3], ir.i32, ctx) : '0';
        const at = `ivec3(${convert(coords, signed(coords[1]), ctx)}, ${index})`;
        return call('texelFetch', [t, at, level]);
      }
      const level = args[2] ? convert(args[2], ir.i32, ctx) : '0';
      return call('texelFetch', [t, convert(coords, signed(coords[1]), ctx), level]);
    }
    case 'textureDimensions': {
      const texture = args[0] as ir.ExprNode;
      const level = args[1] ? convert(args[1], ir.i32, ctx) : '0';
      const size = call('textureSize', [expr(texture, ctx), level]).text;
      return isArrayTexture(texture[1])
        ? call('uvec2', [`${size}.xy`])
        : call(type(resultType, ctx, node), [size]);
    }
  }
  return call(renamed[name] ?? name, all());
}

// ---------------------------------------------------------------------------------------------
// Statements
// ---------------------------------------------------------------------------------------------

const INDENTS = ['', '  '];

function indent(depth: number): string {
  for (let i = INDENTS.length; i <= depth; i++) {
    INDENTS.push(`${INDENTS[i - 1]}  `);
  }
  return INDENTS[depth] as string;
}

const LINE_BREAK = /\r\n|[\n\v\f\r\u0085\u2028\u2029]/;

function local(node: ir.LocalDecl, ctx: PrintContext): string {
  const name = ctx.name(node);
  const declared = declarator(node[1], name, ctx, node);
  const init = node[3];
  return init === undefined
    ? // WGSL zero-initializes variables, GLSL leaves them undefined
      `${declared} = ${zero(node[1], ctx, node)}`
    : `${declared} = ${expr(init, ctx, node[1])}`;
}

/** A statement without its trailing `;`, as it appears in a `for` header */
function simple(node: ir.StmtNode, ctx: PrintContext): string {
  switch (ir.kindOf(node)) {
    case ir.letKind:
    case ir.varKind:
    case ir.constKind:
      return local(node as ir.LocalDecl, ctx);
    case ir.assignKind: {
      const [, op, lhs, rhs] = node as ir.AssignNode;
      return `${expr(lhs, ctx)} ${op} ${expr(rhs, ctx, lhs[1])}`;
    }
    case ir.incDecKind: {
      const [, op, target] = node as ir.IncDecNode;
      return `${expr(target, ctx)}${op}`;
    }
    case ir.exprStmtKind:
      return expr((node as ir.ExprStmtNode)[1], ctx);
  }
  return fail(
    `A statement of kind ${ir.kindOf(node)} can't be part of a for loop header`,
    node,
    ctx,
  );
}

function block(node: ir.BlockNode, depth: number, ctx: PrintContext): string {
  if (node[1].length === 0) {
    return '{}';
  }
  let result = '{\n';
  for (const statement of node[1]) {
    result += stmt(statement, depth + 1, ctx);
  }
  return `${result}${indent(depth)}}`;
}

function ifChain(node: ir.IfNode, depth: number, ctx: PrintContext): string {
  const [, condition, then, otherwise] = node;
  let result = `if (${expr(condition, ctx)}) ${block(then, depth, ctx)}`;
  if (otherwise !== undefined) {
    result +=
      otherwise[0] === ir.ifKind
        ? ` else ${ifChain(otherwise, depth, ctx)}`
        : ` else ${block(otherwise, depth, ctx)}`;
  }
  return result;
}

function endsControlFlow(body: ir.BlockNode): boolean {
  const last = body[1][body[1].length - 1];
  if (last === undefined) return false;
  const kind = ir.kindOf(last);
  return (
    kind === ir.breakStmt ||
    kind === ir.continueStmt ||
    kind === ir.returnKind ||
    kind === ir.discardStmt
  );
}

function stmt(node: ir.StmtNode, depth: number, ctx: PrintContext): string {
  const pre = indent(depth);
  if (typeof node === 'number') {
    switch (node) {
      case ir.breakStmt:
        return `${pre}break;\n`;
      case ir.continueStmt:
        return `${pre}continue;\n`;
      case ir.discardStmt:
        return `${pre}discard;\n`;
    }
    return fail(`Unknown statement ${node}`, undefined, ctx);
  }
  switch (node[0]) {
    case ir.blockKind:
      return `${pre}${block(node, depth, ctx)}\n`;
    case ir.ifKind:
      return `${pre}${ifChain(node, depth, ctx)}\n`;
    case ir.switchKind: {
      const [, selector, clauses] = node;
      const inner = indent(depth + 1);
      let result = `${pre}switch (${expr(selector, ctx)}) {\n`;
      for (const [, isDefault, selectors, body] of clauses) {
        const labels = selectors.map((s) => `case ${expr(s, ctx, selector[1])}:`);
        if (isDefault) {
          labels.push('default:');
        }
        // WGSL clauses don't fall through, and GLSL needs a statement after the last label
        const exits: ir.BlockNode = endsControlFlow(body)
          ? body
          : [ir.blockKind, [...body[1], ir.breakStmt]];
        result += `${labels.map((label) => `${inner}${label}`).join('\n')} ${block(exits, depth + 1, ctx)}\n`;
      }
      return `${result}${pre}}\n`;
    }
    case ir.loopKind: {
      const [, body, continuing] = node;
      if (continuing !== undefined) {
        return unsupported("'continuing' blocks");
      }
      return `${pre}for (;;) ${block(body, depth, ctx)}\n`;
    }
    case ir.forKind: {
      const [, init, condition, update, body] = node;
      const header = `${init ? simple(init, ctx) : ''}; ${condition ? expr(condition, ctx) : ''}; ${update ? simple(update, ctx) : ''}`;
      return `${pre}for (${header}) ${block(body, depth, ctx)}\n`;
    }
    case ir.whileKind:
      return `${pre}while (${expr(node[1], ctx)}) ${block(node[2], depth, ctx)}\n`;
    case ir.breakIfKind:
      return unsupported("'break if'");
    case ir.returnKind: {
      const value = node[1];
      if (value === undefined) {
        return `${pre}return;\n`;
      }
      const fn = ctx.decl;
      return `${pre}return ${expr(value, ctx, fn[0] === ir.fnKind ? fn[1] : undefined)};\n`;
    }
    case ir.constAssertKind:
      return unsupported('const_assert');
    case ir.attributedStmtKind:
      return stmt(node[2], depth, ctx);
    case ir.commentKind:
      return `${pre}// ${node[1].split(LINE_BREAK).join(`\n${pre}// `)}\n`;
    case ir.useKind:
      return '';
    case ir.rawStmtKind:
      return `${pre}${raw(node[2], node[1], node, ctx)}\n`;
  }
  return `${pre}${simple(node, ctx)};\n`;
}

// ---------------------------------------------------------------------------------------------
// Declarations
// ---------------------------------------------------------------------------------------------

let warnedAboutSampleInterpolation = false;

function isIntegral(t: ir.TypeNode): boolean {
  const component = typing.componentOf(t);
  return component === ir.i32 || component === ir.u32;
}

/**
 * The qualifier (with a trailing space, or empty) of a vertex output or fragment input. Both
 * stages declare it from the same attributes, so the qualifiers match.
 */
function interpolation(variable: IoVariable): string {
  let kind: string | undefined;
  let sampling: string | undefined;
  for (const attribute of variable.attributes) {
    if (typeof attribute === 'object' && attribute[0] === ir.interpolateKind) {
      kind = attribute[1];
      sampling = attribute[2];
    }
  }
  // Both WGSL and GLSL ES 3.00 require integer varyings to be flat
  if (isIntegral(variable.type) && kind !== 'flat') {
    throw new Error(
      `Integer varyings require flat interpolation. Wrap the schema in d.interpolate('flat', ...) or d.interpolate('flat, either', ...).`,
    );
  }
  if (kind === undefined) {
    return '';
  }
  if (kind === 'flat') {
    return 'flat ';
  }
  if (kind === 'linear') {
    return unsupported(
      'linear interpolation',
      "GLSL ES 3.00 has no 'noperspective' qualifier, use 'perspective' or 'flat' instead",
    );
  }
  // 'sample' needs OES_shader_multisample_interpolation, which isn't part of core WebGL 2.
  // Falling back to 'center' only makes a difference with multisampling.
  if (sampling === 'sample' && !warnedAboutSampleInterpolation) {
    warnedAboutSampleInterpolation = true;
    console.warn(
      "WebGL fallback: 'sample' interpolation sampling isn't supported by WebGL 2, falling back to 'center'.",
    );
  }
  return sampling === 'centroid' ? 'centroid ' : '';
}

function locationOf(variable: IoVariable): number | undefined {
  for (const attribute of variable.attributes) {
    if (typeof attribute === 'object' && attribute[0] === ir.locationKind) {
      return typeof attribute[1] === 'number' ? attribute[1] : undefined;
    }
  }
  return undefined;
}

/**
 * The declaration of an input or output variable in one stage. A varying is `out` in the vertex
 * stage and `in` in the fragment stage, under the same name (that's how GLSL ES 3.00 matches them).
 */
export function ioDeclaration(
  variable: IoVariable,
  name: string,
  stage: GlslStage,
  ctx: PrintContext,
): string {
  const t = declarator(variable.type, name, ctx);
  if (stage === 'vertex' && variable.output !== 'vertex') {
    // A vertex attribute
    return `layout(location=${locationOf(variable) ?? 0}) in ${t};`;
  }
  if (stage === 'fragment' && variable.output === 'fragment') {
    // Draw buffers are matched by location
    return `layout(location=${locationOf(variable) ?? 0}) out ${t};`;
  }
  return `${interpolation(variable)}${stage === 'vertex' ? 'out' : 'in'} ${t};`;
}

/** The stage a variable is declared in when only one stage is printed */
function primaryStage(variable: IoVariable): GlslStage {
  return variable.output === 'fragment' ||
    (variable.output === undefined && variable.input === 'fragment')
    ? 'fragment'
    : 'vertex';
}

function fn(node: ir.FnDecl, ctx: PrintContext, info: GlslModuleInfo): string {
  const [, returnType, , params, body] = node;
  if (info.entries.has(node)) {
    return `void main() ${block(body, 0, ctx)}`;
  }
  let result = `${type(returnType, ctx, node)} ${ctx.name(node)}(`;
  for (let i = 0; i < params.length; i++) {
    const param = params[i] as ir.ParamDecl;
    const inout = info.byReference.has(param) ? 'inout ' : '';
    result += `${i === 0 ? '' : ', '}${inout}${declarator(param[1], ctx.name(param), ctx, param)}`;
  }
  return `${result}) ${block(body, 0, ctx)}`;
}

function struct(node: ir.StructTypeNode, ctx: PrintContext): string {
  let result = `struct ${ctx.name(node)} {\n`;
  for (const [name, memberType] of node[2]) {
    result += `  ${declarator(memberType, name, ctx, node)};\n`;
  }
  return `${result}};`;
}

function globalVar(node: ir.GlobalVarDecl, ctx: PrintContext, info: GlslModuleInfo): string {
  const [, t, , init, , space] = node;
  const name = ctx.name(node);
  const io = info.io.get(node);
  if (io) {
    return ioDeclaration(io, name, primaryStage(io), ctx);
  }
  switch (space) {
    case 'uniform':
    case 'handle':
      return `uniform ${declarator(t, name, ctx, node)};`;
    case 'private':
      return init === undefined
        ? `${declarator(t, name, ctx, node)};`
        : `${declarator(t, name, ctx, node)} = ${expr(init, ctx, t)};`;
  }
  return fail(`Cannot define ${space} variables when generating GLSL.`, node, ctx);
}

export function glslNaming(reserved: ReadonlySet<string> = new Set()): NamingRules {
  return {
    isReserved: (name) => isReservedInGlsl(name) || reserved.has(name),
    base: glslBase,
  };
}

/** The GLSL printer, for a module lowered by the GLSL passes (see `target.ts`) */
export function glslPrinter(info: GlslModuleInfo): Printer {
  return {
    // `main` is the entry function's
    rules: glslNaming(info.entries.size > 0 ? new Set(['main']) : undefined),
    declaration(node, ctx) {
      switch (node[0]) {
        case ir.fnKind:
          return fn(node, ctx, info);
        case ir.structKind:
          return struct(node, ctx);
        case ir.globalVarKind:
          return globalVar(node, ctx, info);
        case ir.globalConstKind:
          return `const ${declarator(node[1], ctx.name(node), ctx, node)} = ${expr(node[3], ctx, node[1])};`;
        case ir.overrideKind:
          return unsupported('override constants');
        case ir.aliasKind:
          return fail('GLSL has no type aliases', node, ctx);
        case ir.constAssertKind:
          return unsupported('const_assert');
        case ir.rawDeclKind:
          return raw(node[4], node[3], node, ctx);
      }
      return fail(`A node of kind ${ir.kindOf(node)} isn't a declaration`, node, ctx);
    },
    // GLSL has no directives the IR produces. They're kept apart for the flattener's bookkeeping.
    directive: (node) => `${node[0]} ${node[1]}`,
  };
}
