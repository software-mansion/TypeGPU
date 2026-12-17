import * as ir from '../index.ts';
import { sourceOf } from '../source.ts';
import { tokenize } from '../tokenize.ts';
import { concretize, typesEqual } from '../typing.ts';
import {
  bannedTokens,
  builtins,
  sanitizePrimer,
  templateEnumerants,
  validateIdentifier,
} from '../../nameUtils.ts';
import { describe, flattenWith, type PrintContext, type Printer, type Target } from './shared.ts';
import type { FlattenState } from './state.ts';

export { typesEqual };

// ---------------------------------------------------------------------------------------------
// Names
// ---------------------------------------------------------------------------------------------

/** Whether `id` is an ASCII identifier that WGSL allows, checked without regexes (the common case) */
function isPlainIdentifier(id: string): boolean {
  const length = id.length;
  if (length === 0) {
    return false;
  }
  for (let i = 0; i < length; i++) {
    const c = id.charCodeAt(i);
    const isLetter = (c >= 97 && c <= 122) || (c >= 65 && c <= 90) || c === 95;
    if (!isLetter && (i === 0 || c < 48 || c > 57)) {
      return false;
    }
  }
  // '_' and anything starting with '__' are reserved
  return !(id.charCodeAt(0) === 95 && (length === 1 || id.charCodeAt(1) === 95));
}

const bases = new Map<string, string>();

export const wgslNaming = {
  isReserved(name: string): boolean {
    return bannedTokens.has(name) || builtins.has(name) || templateEnumerants.has(name);
  },
  base(hint: string | undefined): string {
    if (hint === undefined) {
      return 'item';
    }
    if (isPlainIdentifier(hint)) {
      return hint;
    }
    let base = bases.get(hint);
    if (base === undefined) {
      base = validateIdentifier(hint).success ? hint : sanitizePrimer(hint);
      bases.set(hint, base);
    }
    return base;
  },
};

// ---------------------------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------------------------

/** Indexed by `kind - texture1dKind`: sampled, then depth textures, then `textureExternal` */
const textureNames = [
  'texture_1d',
  'texture_2d',
  'texture_2d_array',
  'texture_3d',
  'texture_cube',
  'texture_cube_array',
  'texture_multisampled_2d',
  'texture_depth_2d',
  'texture_depth_2d_array',
  'texture_depth_cube',
  'texture_depth_cube_array',
  'texture_depth_multisampled_2d',
  'texture_external',
];

const storageTextureNames = [
  'texture_storage_1d',
  'texture_storage_2d',
  'texture_storage_2d_array',
  'texture_storage_3d',
];

const matrixSizes = ['2x2', '2x3', '2x4', '3x2', '3x3', '3x4', '4x2', '4x3', '4x4'];

/** Indexed by `kind - TAG_TYPE`, from `abstractInt` to `bool` */
const scalarNames = ['AbstractInt', 'AbstractFloat', 'f32', 'i32', 'u32', 'f16', 'bool'];

function fail(message: string, at: ir.IRNode | undefined, ctx: PrintContext): never {
  const source = (at && sourceOf(at)) ?? sourceOf(ctx.decl);
  const where = source ? ` (${source.label})` : '';
  throw new Error(`${message}, in ${describe(ctx.decl)}${where}`);
}

/** Whether WGSL can spell the type (abstract types and intrinsic structs it can't) */
function isSpellable(type: ir.TypeNode): boolean {
  if (typeof type === 'number') {
    return (
      type !== ir.abstractInt &&
      type !== ir.abstractFloat &&
      type !== ir.voidType &&
      type !== ir.unresolvedType
    );
  }
  const kind = type[0];
  if (kind === ir.intrinsicTypeKind) {
    return false;
  }
  if ((kind >= ir.vec2Kind && kind <= ir.mat4x4Kind) || kind === ir.arrayKind) {
    return isSpellable(type[1] as ir.TypeNode);
  }
  return true;
}

/** The suffix of vector and matrix shorthands (`vec3f`, `mat2x2h`), or the template list */
function shorthand(component: ir.TypeNode): string {
  switch (component) {
    case ir.f32:
      return 'f';
    case ir.f16:
      return 'h';
    case ir.i32:
      return 'i';
    case ir.u32:
      return 'u';
  }
  return '<bool>';
}

/**
 * The spelling of a type. `at` is the node the type belongs to, for errors.
 */
function type(t: ir.TypeNode, ctx: PrintContext, at?: ir.IRNode): string {
  if (typeof t === 'number') {
    if (t <= ir.bool) {
      if (t === ir.abstractInt || t === ir.abstractFloat) {
        fail(`${scalarNames[t - ir.TAG_TYPE]} can't be spelled out in WGSL`, at, ctx);
      }
      return scalarNames[t - ir.TAG_TYPE] as string;
    }
    if (t >= ir.textureDepth2d && t <= ir.textureExternal) {
      return textureNames[t - ir.texture1dKind] as string;
    }
    if (t === ir.sampler) return 'sampler';
    if (t === ir.samplerComparison) return 'sampler_comparison';
    return fail(`The type ${t} can't be spelled out in WGSL`, at, ctx);
  }
  const kind = t[0];
  if (kind >= ir.vec2Kind && kind <= ir.mat4x4Kind) {
    const component = t[1] as ir.TypeNode;
    if (component === ir.abstractInt || component === ir.abstractFloat) {
      fail('An abstract vector or matrix type can only be inferred', at, ctx);
    }
    return kind <= ir.vec4Kind
      ? `vec${kind - ir.vec2Kind + 2}${shorthand(component)}`
      : `mat${matrixSizes[kind - ir.mat2x2Kind]}${shorthand(component)}`;
  }
  switch (kind) {
    case ir.structKind:
      return ctx.name(t);
    case ir.arrayKind: {
      const element = type(t[1], ctx, at);
      const count = t[2];
      return count === 0
        ? `array<${element}>`
        : `array<${element}, ${typeof count === 'number' ? count : operand(count, TEMPLATE_ARGUMENT, ctx)}>`;
    }
    case ir.atomicKind:
      return `atomic<${type(t[1] as ir.TypeNode, ctx, at)}>`;
    case ir.ptrKind: {
      const [, space, inner, access] = t;
      // The access mode is fixed for every address space but storage
      return space === 'storage'
        ? `ptr<storage, ${type(inner, ctx, at)}, ${access}>`
        : `ptr<${space}, ${type(inner, ctx, at)}>`;
    }
    case ir.externalNameKind:
      return t[1];
    case ir.intrinsicTypeKind: {
      const inner = t[1];
      const name = typeof inner === 'object' && inner[0] === ir.structKind ? inner[1] : undefined;
      return fail(
        `The type '${name ?? 'intrinsic'}' can't be spelled out in WGSL, it can only be inferred (e.g. 'let r = frexp(x);')`,
        at,
        ctx,
      );
    }
    case ir.bufferKind:
      return t[1] === 0 ? 'buffer' : `buffer<${value(t[1], ctx)}>`;
  }
  if (kind >= ir.texture1dKind && kind <= ir.textureMultisampled2dKind) {
    return `${textureNames[kind - ir.texture1dKind]}<${type(t[1] as ir.TypeNode, ctx, at)}>`;
  }
  if (kind >= ir.textureStorage1dKind && kind <= ir.textureStorage3dKind) {
    return `${storageTextureNames[kind - ir.textureStorage1dKind]}<${t[1]}, ${t[2]}>`;
  }
  return fail(`Unknown type node ${kind}`, at, ctx);
}

// ---------------------------------------------------------------------------------------------
// Literals
// ---------------------------------------------------------------------------------------------

const F32_MAX = 3.4028234663852886e38;
const F16_MAX = 65504;
const I64_MIN = -(2n ** 63n);
const I64_MAX = 2n ** 63n - 1n;

/** The shorter of the decimal and the exponential spelling */
function float(value: number, abstract: boolean): string {
  const decimal =
    abstract && Number.isInteger(value) && Math.abs(value) < 1e21 ? `${value}.0` : `${value}`;
  if (decimal.length > 4) {
    const exponential = value.toExponential();
    if (exponential.length < decimal.length) {
      return exponential;
    }
  }
  return decimal;
}

function literal(node: ir.LiteralNode, ctx: PrintContext): string {
  const [, t, value] = node;
  if (typeof value === 'boolean') {
    return value ? 'true' : 'false';
  }
  if (typeof value === 'bigint') {
    if (value < I64_MIN || value > I64_MAX) {
      fail(`${value} doesn't fit an AbstractInt`, node, ctx);
    }
    // The minimum can't be written as a literal, its negation is out of range
    return value === I64_MIN ? '(-9223372036854775807 - 1)' : `${value}`;
  }
  switch (t) {
    case ir.abstractInt:
      return `${value}`;
    case ir.i32:
      // `-2147483648i` is the negation of the out-of-range `2147483648i`
      return value === -2147483648 ? 'i32(-2147483648)' : `${value}i`;
    case ir.u32:
      return `${value}u`;
  }
  if (!Number.isFinite(value)) {
    fail(
      `Value '${value}' can't be represented in WGSL due to its Finite Math Assumption (see: https://www.w3.org/TR/WGSL/#finite-math-assumption). It might be the result of a comptime-evaluated operation`,
      node,
      ctx,
    );
  }
  const max = t === ir.f16 ? F16_MAX : t === ir.f32 ? F32_MAX : Number.MAX_VALUE;
  if (Math.abs(value) > max) {
    fail(`${value} is out of range for ${t === ir.f16 ? 'f16' : 'f32'}`, node, ctx);
  }
  const text = Object.is(value, -0)
    ? `-${float(0, t === ir.abstractFloat)}`
    : float(value, t === ir.abstractFloat);
  return t === ir.f32 ? `${text}f` : t === ir.f16 ? `${text}h` : text;
}

// ---------------------------------------------------------------------------------------------
// Expressions
//
// Parentheses come from the WGSL grammar. Every expression has a form, and every operand position
// allows a set of forms. An operand whose form isn't allowed is parenthesized.
// ---------------------------------------------------------------------------------------------

/** A primary expression, possibly followed by `.x`, `[i]` */
const PRIMARY = 1;
const UNARY = 2;
const MULTIPLICATIVE = 4;
const ADDITIVE = 8;
const SHIFT = 16;
const RELATIONAL = 32;
const AND = 64;
const OR = 128;
const BIT_AND = 256;
const BIT_OR = 512;
const BIT_XOR = 1024;

const opForms: Record<string, number> = {
  '*': MULTIPLICATIVE,
  '/': MULTIPLICATIVE,
  '%': MULTIPLICATIVE,
  '+': ADDITIVE,
  '-': ADDITIVE,
  '<<': SHIFT,
  '>>': SHIFT,
  '<': RELATIONAL,
  '<=': RELATIONAL,
  '>': RELATIONAL,
  '>=': RELATIONAL,
  '==': RELATIONAL,
  '!=': RELATIONAL,
  '&&': AND,
  '||': OR,
  '&': BIT_AND,
  '|': BIT_OR,
  '^': BIT_XOR,
};

const ATOM = PRIMARY | UNARY;
/** Operands of relational operators, and of `&&` and `||` */
const SHIFT_OR_TIGHTER = ATOM | MULTIPLICATIVE | ADDITIVE | SHIFT;
const RELATIONAL_OR_TIGHTER = SHIFT_OR_TIGHTER | RELATIONAL;
/**
 * Forms allowed in a template list (`array<f32, n + 1>`). A `>` or `>>` there would close the list,
 * a `<` could open another one, and `&&` or `||` would end the search for its `>`.
 */
const TEMPLATE_ARGUMENT = ATOM | MULTIPLICATIVE | ADDITIVE | BIT_AND | BIT_OR | BIT_XOR;

/** The forms allowed on the left of each operator form, by `Math.log2(form)` */
function leftOperands(form: number): number {
  switch (form) {
    case MULTIPLICATIVE:
      return ATOM | MULTIPLICATIVE;
    case ADDITIVE:
      return ATOM | MULTIPLICATIVE | ADDITIVE;
    case SHIFT:
      return ATOM;
    case RELATIONAL:
      return SHIFT_OR_TIGHTER;
    case AND:
    case OR:
      return RELATIONAL_OR_TIGHTER | form;
  }
  // Bitwise operators only chain with themselves
  return ATOM | form;
}

function rightOperands(form: number): number {
  switch (form) {
    case ADDITIVE:
      return ATOM | MULTIPLICATIVE;
    case RELATIONAL:
      return SHIFT_OR_TIGHTER;
    case AND:
    case OR:
      return RELATIONAL_OR_TIGHTER;
  }
  return ATOM;
}

function isNegativeLiteral(node: ir.LiteralNode): boolean {
  const value = node[2];
  return typeof value === 'bigint'
    ? value < 0n
    : typeof value === 'number' && (value < 0 || Object.is(value, -0));
}

function formOf(node: ir.ExprNode): number {
  switch (node[0]) {
    case ir.literalKind:
      // `i32(-2147483648)` and `(-9223372036854775807 - 1)` are primary
      return isNegativeLiteral(node) &&
        !(node[1] === ir.i32 && node[2] === -2147483648) &&
        node[2] !== I64_MIN
        ? UNARY
        : PRIMARY;
    case ir.unaryKind:
      return UNARY;
    case ir.binaryKind:
      return opForms[node[2]] as number;
    case ir.rawExprKind: {
      // Raw text is primary only when it's obviously one token or a call
      const parts = node[3];
      return parts.length === 1 &&
        typeof parts[0] === 'string' &&
        /^[\w.]+(\([^()]*\))?$/u.test(parts[0])
        ? PRIMARY
        : 0;
    }
  }
  return PRIMARY;
}

function operand(node: ir.ExprNode, allowed: number, ctx: PrintContext): string {
  const text = expr(node, ctx);
  return formOf(node) & allowed ? text : `(${text})`;
}

/**
 * Whether a `<` in the expression stays open after it, outside any parentheses. WGSL reads an
 * identifier followed by `<` as the start of a template list when a `>`, `>=` or `>>` follows at
 * the same nesting level before a `;`, `{`, `:`, `&&`, `||`, `=` or a closing bracket. A comma
 * doesn't end the search, so `f(a < b, c > d)` is `f(a<b, c> d)`. Raw text that isn't obviously
 * one primary expression may hold a `<`. `<=` and `<<` never start a template list.
 */
function exposesLessThan(node: ir.ExprNode): boolean {
  const kind = node[0];
  if (kind === ir.rawExprKind) {
    return formOf(node) === 0;
  }
  if (kind !== ir.binaryKind) {
    return false;
  }
  const op = node[2];
  if (op === '<') {
    return true;
  }
  return (op === '&&' || op === '||') && exposesLessThan(node[4]);
}

/** A comma separated list, where an argument that exposes a `<` is parenthesized unless last */
function list(args: readonly (ir.ExprNode | number)[], ctx: PrintContext): string {
  let result = '';
  const last = args.length - 1;
  for (let i = 0; i <= last; i++) {
    const arg = args[i] as ir.ExprNode | number;
    if (typeof arg === 'number') {
      result += i === 0 ? `${arg}` : `, ${arg}`;
      continue;
    }
    const text = expr(arg, ctx);
    result += i === 0 ? '' : ', ';
    result += i < last && exposesLessThan(arg) ? `(${text})` : text;
  }
  return result;
}

function construct(node: ir.ConstructNode, ctx: PrintContext): string {
  const [, t, args] = node;
  if (isSpellable(t)) {
    return `${type(t, ctx, node)}(${list(args, ctx)})`;
  }
  if (args.length === 0) {
    fail('The zero value of an abstract or intrinsic type has no spelling in WGSL', node, ctx);
  }
  // `vec2(1, 2)`, `array(a, b)`: the parameters are inferred from the arguments
  const kind = ir.kindOf(t);
  let callee: string;
  if (kind >= ir.vec2Kind && kind <= ir.vec4Kind) {
    callee = `vec${kind - ir.vec2Kind + 2}`;
  } else if (kind >= ir.mat2x2Kind && kind <= ir.mat4x4Kind) {
    callee = `mat${matrixSizes[kind - ir.mat2x2Kind]}`;
  } else if (kind === ir.arrayKind) {
    callee = 'array';
  } else {
    return fail(
      'Only vectors, matrices and arrays can be constructed with inferred parameters',
      node,
      ctx,
    );
  }
  return `${callee}(${list(args, ctx)})`;
}

/**
 * Raw text with its holes filled. A hole that isn't a primary expression is parenthesized, so
 * nothing in it can join the text around it into another token or operator (`0.0-(-2f)`).
 */
function raw(
  parts: ir.RawParts,
  language: ir.Language,
  node: ir.IRNode,
  ctx: PrintContext,
): string {
  if (language !== 'wgsl') {
    fail(`Raw ${language} code can't be printed as WGSL`, node, ctx);
  }
  let result = '';
  for (const part of parts) {
    if (typeof part === 'string') {
      result += part;
    } else if (part === ir.rawSelf) {
      result += ctx.name(node as ir.RawDecl);
    } else if (typeof part === 'object' && part[0] === ir.useKind) {
      continue;
    } else if (ir.isAttribute(part)) {
      result += attribute(part, ctx);
    } else if (ir.isType(part)) {
      result += type(part, ctx, node);
    } else if (ir.isExpr(part)) {
      result += operand(part, PRIMARY, ctx);
    } else if (ir.isDecl(part)) {
      result += ctx.name(part);
    } else {
      fail(`A raw hole of kind ${ir.kindOf(part)} can't be printed`, node, ctx);
    }
  }
  return result;
}

function endsInLineComment(text: string): boolean {
  // `;` can't join the token before it, so it's missing only when a comment swallowed it
  let end = -1;
  for (const token of tokenize(`${text};`)) {
    end = token.start;
  }
  return end !== text.length;
}

export function expr(node: ir.ExprNode, ctx: PrintContext): string {
  switch (node[0]) {
    case ir.literalKind:
      return literal(node, ctx);
    case ir.constructKind:
      return construct(node, ctx);
    case ir.unaryKind: {
      const [, , op, inner] = node;
      const text = operand(inner, ATOM, ctx);
      // `--x` and `&&x` would be read as other tokens
      return (op === '-' || op === '&') && text.charCodeAt(0) === op.charCodeAt(0)
        ? `${op}(${text})`
        : `${op}${text}`;
    }
    case ir.binaryKind: {
      const [, , op, lhs, rhs] = node;
      const form = opForms[op] as number;
      // `a < b >> c` would read as the template list `a<b>` followed by `> c`
      const right =
        op === '<' && rhs[0] === ir.binaryKind && rhs[2] === '>>'
          ? `(${expr(rhs, ctx)})`
          : operand(rhs, rightOperands(form), ctx);
      return `${operand(lhs, leftOperands(form), ctx)} ${op} ${right}`;
    }
    case ir.callKind: {
      const callee = node[2];
      const name = callee[0] === ir.externalNameKind ? callee[1] : ctx.name(callee);
      return `${name}(${list(node[3], ctx)})`;
    }
    case ir.builtinCallKind: {
      const [, t, name, args] = node;
      // Variadic min/max lower to a left fold, potentially thousands of calls deep.
      if ((name === 'min' || name === 'max') && args[0]?.[0] === ir.builtinCallKind) {
        const tail: ir.ExprNode[] = [];
        let first: ir.ExprNode = node;
        while (first[0] === ir.builtinCallKind && first[2] === name && first[3].length === 2) {
          tail.push(first[3][1] as ir.ExprNode);
          first = first[3][0] as ir.ExprNode;
        }
        if (tail.length) {
          let text = exposesLessThan(first) ? `(${expr(first, ctx)})` : expr(first, ctx);
          for (let i = tail.length - 1; i >= 0; i--) {
            text = `${name}(${text}, ${expr(tail[i] as ir.ExprNode, ctx)})`;
          }
          return text;
        }
      }
      if (
        (name === 'bufferView' || name === 'bufferArrayView') &&
        typeof t === 'object' &&
        t[0] === ir.ptrKind
      ) {
        return `${name}<${type(t[2], ctx, node)}>(${list(args, ctx)})`;
      }
      return name === 'bitcast'
        ? `bitcast<${type(t, ctx, node)}>(${list(args, ctx)})`
        : `${name}(${list(args, ctx)})`;
    }
    case ir.memberKind:
    case ir.swizzleKind:
      return `${operand(node[2], PRIMARY, ctx)}.${node[3]}`;
    case ir.indexKind:
      return `${operand(node[2], PRIMARY, ctx)}[${expr(node[3], ctx)}]`;
    case ir.rawExprKind: {
      const text = raw(node[3], node[2], node, ctx);
      // Generated expressions already terminate trailing comments at their source boundary.
      if (ctx.module.rawNames?.has(node[3])) return text;
      // Hand-authored parts may include a comment spanning holes.
      return text.includes('//') && endsInLineComment(text) ? `${text}\n` : text;
    }
    case ir.externalValueKind:
      return node[2];
  }
  // References to value declarations
  return ctx.name(node);
}

// ---------------------------------------------------------------------------------------------
// Attributes
// ---------------------------------------------------------------------------------------------

/** Indexed by `kind - TAG_ATTRIBUTE` */
const attributeNames = [
  'align',
  'size',
  'location',
  'interpolate',
  'builtin',
  'invariant',
  'group',
  'binding',
  'id',
  'blend_src',
  'workgroup_size',
  'diagnostic',
  'must_use',
  'vertex',
  'fragment',
  'compute',
  'subgroup_size',
];

function value(v: ir.AttributeValue, ctx: PrintContext): string {
  return typeof v === 'number' ? `${v}` : expr(v, ctx);
}

function attribute(node: ir.AttributeNode, ctx: PrintContext): string {
  if (typeof node === 'number') {
    return `@${attributeNames[node - ir.TAG_ATTRIBUTE]}`;
  }
  const kind = node[0];
  const name = attributeNames[kind - ir.TAG_ATTRIBUTE];
  switch (kind) {
    case ir.groupKind:
    case ir.bindingKind:
      return `@${name}(${value(ctx.bindingIndex(node as ir.GroupAttributeNode), ctx)})`;
    case ir.interpolateKind:
    case ir.diagnosticKind:
      return node[2] === undefined ? `@${name}(${node[1]})` : `@${name}(${node[1]}, ${node[2]})`;
    case ir.builtinKind:
      return `@${name}(${node[1]})`;
    case ir.workgroupSizeKind: {
      // Trailing sizes of 1 are left out, `@workgroup_size(64)`
      const [, x, y, z] = node;
      return `@${name}(${list(z !== 1 ? [x, y, z] : y !== 1 ? [x, y] : [x], ctx)})`;
    }
  }
  return `@${name}(${value(node[1], ctx)})`;
}

function attributes(nodes: readonly ir.AttributeNode[], ctx: PrintContext): string {
  let result = '';
  for (const node of nodes) {
    result += `${attribute(node, ctx)} `;
  }
  return result;
}

// ---------------------------------------------------------------------------------------------
// Statements
// ---------------------------------------------------------------------------------------------

/** Every line break WGSL knows, each of which ends a line comment */
const LINE_BREAK = /\r\n|[\n\v\f\r\u0085\u2028\u2029]/;

const INDENTS = ['', '  '];

function indent(depth: number): string {
  for (let i = INDENTS.length; i <= depth; i++) {
    INDENTS.push(`${INDENTS[i - 1]}  `);
  }
  return INDENTS[depth] as string;
}

/**
 * `name: type = init`, `name = init` or `name: type`. The type is spelled when there's no
 * initializer, or when it isn't the one WGSL infers from the initializer (`let x: f32 = 1;`, but
 * `let x = 1;` for an i32). A type WGSL can't spell is
 * left to inference outside of `const`, which gives the concrete form of the initializer's type
 * (`let r = frexp(1.0);` is a `__frexp_result_f32`). That it's the declared type is up to typing.
 */
function typedName(decl: ir.ValueDecl, init: ir.ExprNode | undefined, ctx: PrintContext): string {
  const name = ctx.name(decl);
  const declared = decl[1];
  if (init === undefined) {
    return `${name}: ${type(declared, ctx, decl)}`;
  }
  const value = expr(init, ctx);
  const kind = decl[0];
  const inferred =
    kind === ir.constKind || kind === ir.globalConstKind ? init[1] : concretize(init[1]);
  return typesEqual(declared, inferred) ||
    (!isSpellable(declared) && kind !== ir.constKind && kind !== ir.globalConstKind)
    ? `${name} = ${value}`
    : `${name}: ${type(declared, ctx, decl)} = ${value}`;
}

/** Builtins that return a value but aren't `@must_use`, so they can be called as a statement */
const callableBuiltins = new Set([
  'atomicAdd',
  'atomicSub',
  'atomicMax',
  'atomicMin',
  'atomicAnd',
  'atomicOr',
  'atomicXor',
  'atomicExchange',
  'atomicCompareExchangeWeak',
]);

/** Whether an expression statement is printed bare. One that has no value can't be assigned. */
function isCallStatement(e: ir.ExprNode): boolean {
  if (e[1] === ir.voidType) {
    return true;
  }
  const kind = e[0];
  if (kind === ir.builtinCallKind) {
    return callableBuiltins.has(e[2]);
  }
  if (kind !== ir.callKind) {
    return false;
  }
  const callee = e[2];
  return callee[0] === ir.fnKind && !callee[5].includes(ir.mustUse);
}

/** A statement without its trailing `;`, as it appears in a `for` header */
function simple(node: ir.StmtNode, ctx: PrintContext): string {
  switch (ir.kindOf(node)) {
    case ir.letKind:
      return `let ${typedName(node as ir.LetDecl, (node as ir.LetDecl)[3], ctx)}`;
    case ir.varKind:
      return `var ${typedName(node as ir.VarDecl, (node as ir.VarDecl)[3], ctx)}`;
    case ir.constKind:
      return `const ${typedName(node as ir.ConstDecl, (node as ir.ConstDecl)[3], ctx)}`;
    case ir.assignKind: {
      const [, op, lhs, rhs] = node as ir.AssignNode;
      return `${expr(lhs, ctx)} ${op} ${expr(rhs, ctx)}`;
    }
    case ir.incDecKind: {
      const [, op, target] = node as ir.IncDecNode;
      return `${expr(target, ctx)}${op}`;
    }
    case ir.exprStmtKind: {
      const e = (node as ir.ExprStmtNode)[1];
      return isCallStatement(e) ? expr(e, ctx) : `_ = ${expr(e, ctx)}`;
    }
  }
  return fail(
    `A statement of kind ${ir.kindOf(node)} can't be part of a for loop header`,
    node,
    ctx,
  );
}

function block(node: ir.BlockNode, depth: number, ctx: PrintContext): string {
  const prefix = node[2] ? attributes(node[2], ctx) : '';
  if (node[1].length === 0) {
    return prefix + '{}';
  }
  let result = prefix + '{\n';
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

/** A statement on its own line(s), indented, with a trailing newline */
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
      let result = `${pre}switch (${expr(selector, ctx)}) ${node[3] ? attributes(node[3], ctx) : ''}{\n`;
      for (const [, isDefault, selectors, body] of clauses) {
        let head = selectors.length > 0 ? `case ${list(selectors, ctx)}` : '';
        if (isDefault) {
          head += head === '' ? 'default' : ', default';
        }
        result += `${inner}${head}: ${block(body, depth + 1, ctx)}\n`;
      }
      return `${result}${pre}}\n`;
    }
    case ir.loopKind: {
      const [, body, continuing] = node;
      let result = `${pre}loop ${body[2] ? attributes(body[2], ctx) : ''}{\n`;
      for (const statement of body[1]) {
        result += stmt(statement, depth + 1, ctx);
      }
      if (continuing !== undefined) {
        result += `${indent(depth + 1)}continuing ${block(continuing, depth + 1, ctx)}\n`;
      }
      return `${result}${pre}}\n`;
    }
    case ir.forKind: {
      const [, init, condition, update, body] = node;
      const header = `${init ? simple(init, ctx) : ''}; ${condition ? expr(condition, ctx) : ''}; ${update ? simple(update, ctx) : ''}`;
      return `${pre}for (${header}) ${block(body, depth, ctx)}\n`;
    }
    case ir.whileKind:
      return `${pre}while (${expr(node[1], ctx)}) ${block(node[2], depth, ctx)}\n`;
    case ir.breakIfKind:
      return `${pre}break if ${expr(node[1], ctx)};\n`;
    case ir.returnKind:
      return node[1] === undefined ? `${pre}return;\n` : `${pre}return ${expr(node[1], ctx)};\n`;
    case ir.constAssertKind:
      return `${pre}const_assert ${expr(node[1], ctx)};\n`;
    case ir.attributedStmtKind:
      return `${pre}${attributes(node[1], ctx)}${stmt(node[2], depth, ctx).slice(pre.length)}`;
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

function fn(node: ir.FnDecl, ctx: PrintContext): string {
  const [, returnType, , params, body, attrs, returnAttrs] = node;
  let result = `${attributes(attrs, ctx)}fn ${ctx.name(node)}(`;
  for (let i = 0; i < params.length; i++) {
    const param = params[i] as ir.ParamDecl;
    result += `${i === 0 ? '' : ', '}${attributes(param[3], ctx)}${ctx.name(param)}: ${type(param[1], ctx, param)}`;
  }
  result += ')';
  if (returnType !== ir.voidType) {
    result += ` -> ${attributes(returnAttrs, ctx)}${type(returnType, ctx, node)}`;
  }
  return `${result} ${block(body, 0, ctx)}`;
}

function struct(node: ir.StructTypeNode, ctx: PrintContext): string {
  let result = `struct ${ctx.name(node)} {\n`;
  for (const [name, memberType, attrs] of node[2]) {
    result += `  ${attributes(attrs, ctx)}${name}: ${type(memberType, ctx, node)},\n`;
  }
  return `${result}}`;
}

function globalVar(node: ir.GlobalVarDecl, ctx: PrintContext): string {
  const [, , , init, attrs, space, access] = node;
  const template = space === 'handle' ? '' : access ? `<${space}, ${access}>` : `<${space}>`;
  return `${attributes(attrs, ctx)}var${template} ${typedName(node, init, ctx)};`;
}

function declaration(node: ir.RootNode, ctx: PrintContext): string {
  switch (node[0]) {
    case ir.fnKind:
      return fn(node, ctx);
    case ir.structKind:
      return struct(node, ctx);
    case ir.globalVarKind:
      return globalVar(node, ctx);
    case ir.globalConstKind:
      return `const ${typedName(node, node[3], ctx)};`;
    case ir.overrideKind:
      return `${attributes(node[4], ctx)}override ${typedName(node, node[3], ctx)};`;
    case ir.aliasKind:
      return `alias ${ctx.name(node)} = ${type(node[1], ctx, node)};`;
    case ir.constAssertKind:
      return `const_assert ${expr(node[1], ctx)};`;
    case ir.rawDeclKind:
      return raw(node[4], node[3], node, ctx);
  }
  return fail(`A node of kind ${ir.kindOf(node)} isn't a declaration`, node, ctx);
}

function directive(node: ir.DirectiveNode): string {
  switch (node[0]) {
    case ir.enableKind:
      return `enable ${node[1]};`;
    case ir.requiresKind:
      return `requires ${node[1]};`;
  }
  return `diagnostic(${node[1]}, ${node[2]});`;
}

export const wgslPrinter: Printer = { rules: wgslNaming, declaration, directive };

/**
 * **NOTE: This is an unstable API and may change in the future.**
 */
export const wgslTarget: Target = {
  languageKey: 'wgsl',
  flatten: (module: ir.Module, state: FlattenState) => flattenWith(wgslPrinter, module, state),
};
