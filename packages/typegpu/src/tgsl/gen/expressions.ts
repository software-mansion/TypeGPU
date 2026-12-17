import { operatorSignature } from '../../std/signatures.ts';
import type * as tinyest from 'tinyest';
import { NodeTypeCatalog as NODE } from 'tinyest';
import * as ir from '../../wgsir/index.ts';
import * as typing from '../../wgsir/typing.ts';
import { addMember, isOpenStruct } from '../../wgsir/typeNodes.ts';
import { WgslTypeError } from '../../errors.ts';
import { add, div, mul, neg, sub } from '../../std/operators.ts';
import { powOperator } from '../../std/numeric.ts';
import { eq, ge, gt, le, lt, ne } from '../../std/boolean.ts';
import { $gpuCallable } from '../../shared/symbols.ts';
import { getName, isNamable, setName } from '../../shared/meta.ts';
import { stringifyNode, stringifyObjectProperty } from '../../shared/tseynit.ts';
import { DEV } from '../../shared/env.ts';
import { logger } from '../../tgpuLogger.ts';
import type { GPUCallable, ResolutionCtx } from '../../types.ts';
import {
  argumentType,
  callTyped,
  convertNode,
  knownValue,
  MissingCpuImplError,
  type TypedCallee,
} from '../../core/function/callArguments.ts';
import { isRef } from '../../data/ref.ts';
import { isVecInstance } from '../../data/wgslTypes.ts';
import { accessIndex } from '../accessIndex.ts';
import { accessProp } from '../accessProp.ts';
import { boolLiteral, numberLiteral } from '../generationHelpers.ts';
import { originOf } from './facts.ts';
import { describeValue } from './describe.ts';
import type { Generator } from './generator.ts';
import { mayHaveSideEffects } from './sideEffects.ts';
import { box, isBox, undefinedBox, type Value } from './value.ts';
import { isCopy } from './construct.ts';

// Work package `gen-expr`: identifiers, literals, operators, member and index access, array and
// object literals, conditionals.

export function identifier(g: Generator, id: string): Value {
  if (!id) {
    throw new Error('Cannot resolve an empty identifier');
  }
  const scope = g.ctx.fn;
  const bound = scope?.lookup(id);
  if (bound !== undefined) {
    return bound;
  }
  const externals = scope?.externals;
  if (externals && Object.hasOwn(externals, id)) {
    const external = externals[id];
    if (isRef(external)) {
      throw new Error('Cannot use refs (d.ref(...)) from the outer scope.');
    }
    if (isNamable(external) && getName(external) === undefined) {
      setName(external, id.replaceAll('.', '_'));
    }
    return g.ctx.valueOf(external);
  }
  if (id === 'undefined') {
    return undefinedBox;
  }
  throw new Error(`Identifier ${id} not found`);
}

function parseNumericString(text: string): number {
  if (/^0x[0-9a-f]+$/i.test(text)) {
    return Number.parseInt(text);
  }
  if (/^0b[01]+$/i.test(text)) {
    return Number.parseInt(text.slice(2), 2);
  }
  if (/^0o[0-7]+$/i.test(text)) {
    return Number.parseInt(text.slice(2), 8);
  }
  return Number.parseFloat(text.replaceAll('_', ''));
}

/** A numeric literal is typed by its value: `1.0` is an AbstractInt, like `1` */
export function numericLiteral(_g: Generator, node: tinyest.Num): ir.LiteralNode {
  const text = node[1];
  if (/^\d+$/.test(text) && !Number.isSafeInteger(Number(text))) {
    const big = BigInt(text);
    if (big < 2n ** 63n) {
      return [ir.literalKind, ir.abstractInt, big];
    }
  }
  return numberLiteral(parseNumericString(text));
}

export function booleanLiteral(_g: Generator, value: boolean): ir.LiteralNode {
  return boolLiteral(value);
}

export function stringLiteral(_g: Generator, node: tinyest.Str): Value {
  return box(node[1]);
}

export function nullLiteral(_g: Generator, _node: tinyest.Null): Value {
  return box(null);
}

// #region Operators

const lowerInfix =
  (op: ir.BinaryOperator) =>
  (_ctx: ResolutionCtx, [lhs, rhs]: readonly ir.ExprNode[], type: ir.TypeNode): ir.ExprNode => [
    ir.binaryKind,
    type,
    op,
    lhs as ir.ExprNode,
    rhs as ir.ExprNode,
  ];

const lowerPrefix =
  (op: '-' | '!' | '~') =>
  (_ctx: ResolutionCtx, [arg]: readonly ir.ExprNode[], type: ir.TypeNode): ir.ExprNode => [
    ir.unaryKind,
    type,
    op,
    arg as ir.ExprNode,
  ];

/** Folds a JavaScript operator on numbers only, vectors and matrices are left to the shader */
function numbersOnly(op: (a: number, b: number) => number | boolean) {
  return (a: unknown, b: unknown) => {
    if (typeof a !== 'number' || typeof b !== 'number') {
      throw new MissingCpuImplError(undefined);
    }
    return op(a, b);
  };
}

/** A WGSL operator with no std function of its own, through the typed-call choke point */
function wgslOperator(
  op: typing.BinaryOperator,
  cpu: ((a: number, b: number) => number) | undefined,
): TypedCallee {
  return {
    name: op,
    signature: (lhs, rhs) => operatorSignature(op, lhs, rhs),
    lower: lowerInfix(op),
    cpu: cpu && numbersOnly(cpu),
    sideEffects: false,
  };
}

const integerOnly = (op: (a: number, b: number) => number) => (a: number, b: number) => {
  if (!Number.isInteger(a) || !Number.isInteger(b)) {
    throw new MissingCpuImplError(undefined);
  }
  return op(a, b);
};

const wgslOperators: Partial<Record<tinyest.BinaryOperator, TypedCallee>> = {
  '%': wgslOperator('%', (a, b) => a % b),
  '&': wgslOperator(
    '&',
    integerOnly((a, b) => a & b),
  ),
  '|': wgslOperator(
    '|',
    integerOnly((a, b) => a | b),
  ),
  '^': wgslOperator(
    '^',
    integerOnly((a, b) => a ^ b),
  ),
  '<<': wgslOperator('<<', undefined),
  '>>': wgslOperator('>>', undefined),
  '>>>': wgslOperator('>>', undefined),
};

const stdOperators: Partial<Record<tinyest.BinaryOperator, GPUCallable>> = {
  '+': add,
  '-': sub,
  '*': mul,
  '/': div,
  '**': powOperator,
};

const comparisons: Partial<Record<tinyest.BinaryOperator, GPUCallable>> = {
  '===': eq,
  '!==': ne,
  '<': lt,
  '<=': le,
  '>': gt,
  '>=': ge,
};

const unsupportedBinary: Partial<Record<tinyest.BinaryOperator, string>> = {
  '==': 'Please use the === operator instead of ==',
  '!=': 'Please use the !== operator instead of !=',
  in: 'The `in` operator is unsupported in TypeGPU functions.',
  instanceof: 'The `instanceof` operator is unsupported in TypeGPU functions.',
};

function isVoid(value: Value): boolean {
  return isBox(value) ? value.value === undefined : value[1] === ir.voidType;
}

function unknownOperand(side: 'Left' | 'Right', source: tinyest.Expression, op: string): never {
  throw new WgslTypeError(
    `${side}-hand side '${stringifyNode(source)}' of '${op}' is of unknown type.`,
  );
}

/** A value known at generation time that no WGSL type fits (`'abc'`, `Math.sin`, `undefined`) */
function isUntyped(value: Value): boolean {
  if (!isBox(value)) {
    return false;
  }
  const known = knownValue(value);
  return (
    known === undefined ||
    (typeof known.value !== 'number' &&
      typeof known.value !== 'boolean' &&
      (typeof known.value !== 'object' || known.value === null))
  );
}

/**
 * Operators are std functions, or WGSL operators without one, and both go through the typed-call
 * choke point like any call. Comparisons of values known at generation time fold in JavaScript,
 * also when the values have no shader representation (`std.typeOf(x) === d.f32`).
 */
export function binary(g: Generator, node: tinyest.BinaryExpression): Value {
  const op = node[2];
  const unsupported = unsupportedBinary[op];
  if (unsupported) {
    throw new Error(unsupported);
  }
  const ctx = g.ctx;
  const lhs = g.expression(node[1]);
  const rhs = g.expression(node[3]);

  const comparison = comparisons[op];
  if (comparison) {
    if ((op === '===' || op === '!==') && (isVoid(lhs) || isVoid(rhs))) {
      // Values with a WGSL type are never `undefined`, so this is known at generation time
      for (const side of [lhs, rhs]) {
        if (!isBox(side) && mayHaveSideEffects(side)) {
          const str = describeValue(side);
          throw new Error(
            `Cannot compare '${describeValue(lhs)}' and '${describeValue(rhs)}', because it would omit '${str}' side-effects`,
          );
        }
      }
      return boolLiteral((isVoid(lhs) === isVoid(rhs)) === (op === '==='));
    }
    const knownLhs = knownValue(lhs);
    const knownRhs = knownLhs && knownValue(rhs);
    if (knownLhs && knownRhs) {
      const left = knownLhs.value;
      const right = knownRhs.value;
      if (op !== '===' && op !== '!==' && (typeof left !== 'number' || typeof right !== 'number')) {
        throw new WgslTypeError(
          `Comparison '${stringifyNode(node)}' requires numeric operands.${componentWiseHint(lhs, rhs, comparison)}`,
        );
      }
      // Numeric comparisons need the same overload conversions as runtime operands.
      if (typeof left !== 'number' || typeof right !== 'number') {
        return boolLiteral(op === '===' ? left === right : left !== right);
      }
    }
  }

  if (isUntyped(lhs)) {
    unknownOperand('Left', node[1], op);
  }
  if (isUntyped(rhs)) {
    unknownOperand('Right', node[3], op);
  }

  if (comparison) {
    // The std functions compare component-wise, the operators only compare scalars
    const equality = op === '===' || op === '!==';
    const operandTypes = [lhs, rhs].map((side) => argumentType(ctx, ctx.toNode(side)));
    if (!operandTypes.every((t) => (equality ? typing.isScalar(t) : typing.isNumericScalar(t)))) {
      throw new WgslTypeError(
        `Comparison '${stringifyNode(node)}' requires numeric${equality ? ' or boolean' : ''} operands. Got '${describeOperandType(ctx, lhs)}' and '${describeOperandType(ctx, rhs)}'.${componentWiseHint(lhs, rhs, comparison)}`,
      );
    }
  }

  try {
    const std = stdOperators[op] ?? comparison;
    if (std) {
      return std[$gpuCallable](ctx, [lhs, rhs]);
    }
    const wgsl = wgslOperators[op];
    if (!wgsl) {
      throw new WgslTypeError(`The '${op}' operator is unsupported in TypeGPU functions.`);
    }
    if (op === '>>>' && typing.componentOf(argumentType(ctx, ctx.toNode(lhs))) !== ir.u32) {
      throw new WgslTypeError(
        `Expression: ${stringifyNode(node)}\nLeft-hand side of '>>>' must be an unsigned integer or vector of unsigned integers.\nUse >> instead.`,
      );
    }
    if (DEV && op === '>>' && typing.componentOf(argumentType(ctx, ctx.toNode(lhs))) === ir.u32) {
      logger.warn(
        'deprecated',
        `\nExpression: ${stringifyNode(node)}\nUsing u32 or vecN<u32> as left-hand side of >> is deprecated.\nUse >>> instead.`,
      );
    }
    return callTyped(ctx, wgsl, [lhs, rhs]);
  } catch (err) {
    if (err instanceof typing.SignatureError) {
      throw new WgslTypeError(`Expression '${stringifyNode(node)}' is invalid: ${err.message}.`);
    }
    throw err;
  }
}

function describeOperandType(ctx: ResolutionCtx, value: Value): string {
  return isBox(value) && typeof value.value !== 'object'
    ? typeof value.value
    : ctx.gen.describe(argumentType(ctx, ctx.toNode(value)));
}

function isVectorValue(value: Value): boolean {
  return isBox(value) ? isVecInstance(value.value) : typing.isVector(value[1]);
}

function componentWiseHint(lhs: Value, rhs: Value, comparison: GPUCallable): string {
  const bothVectors = isVectorValue(lhs) && isVectorValue(rhs);
  return bothVectors ? ` For component-wise comparison, use 'std.${String(comparison)}'.` : '';
}

const logicalCallee = (op: '&&' | '||'): TypedCallee => ({
  name: op,
  signature: (lhs, rhs) => typing.binarySignature(op, lhs as ir.TypeNode, rhs as ir.TypeNode),
  lower: lowerInfix(op),
  sideEffects: false,
});
const logicalCallees = { '&&': logicalCallee('&&'), '||': logicalCallee('||') };

/**
 * `&&` and `||` short-circuit at generation time: a left-hand side known at generation time
 * decides whether the right-hand side is generated at all.
 */
export function logical(g: Generator, node: tinyest.LogicalExpression): Value {
  const op = node[2];
  if (op === '??') {
    throw new Error('The `??` operator is unsupported in TypeGPU functions.');
  }
  const ctx = g.ctx;
  const toBool = ctx.expectedType === ir.bool;
  const lhs = g.expression(node[1]);
  const knownLhs = knownValue(lhs);
  if (knownLhs) {
    const evalRhs = op === '&&' ? !!knownLhs.value : !knownLhs.value;
    if (!evalRhs) {
      return toBool ? boolLiteral(op === '||') : lhs;
    }
    const rhs = g.expression(node[3]);
    if (isUntyped(rhs)) {
      unknownOperand('Right', node[3], op);
    }
    return toBool ? convertNode(ctx, ctx.toNode(rhs), ir.bool) : rhs;
  }

  const rhs = g.withoutHoisting(() => g.expression(node[3]));
  if (isBox(lhs)) {
    unknownOperand('Left', node[1], op);
  }
  if (isUntyped(rhs)) {
    unknownOperand('Right', node[3], op);
  }
  try {
    return callTyped(ctx, logicalCallees[op], [lhs, rhs]);
  } catch (err) {
    if (err instanceof typing.SignatureError) {
      throw new WgslTypeError(
        `Logical expression '${stringifyNode(node)}' requires boolean operands. Got '${describeOperandType(ctx, lhs)}' and '${describeOperandType(ctx, ctx.toNode(rhs))}'.`,
      );
    }
    throw err;
  }
}

const unaryCallee = (
  op: '-' | '!' | '~',
  cpu: ((a: never) => unknown) | undefined,
): TypedCallee => ({
  name: op,
  signature: (arg) => typing.unarySignature(op, arg as ir.TypeNode),
  lower: lowerPrefix(op),
  cpu,
  sideEffects: false,
});

const unaryCallees = {
  '-': unaryCallee('-', neg as never),
  '!': unaryCallee('!', undefined),
  '~': unaryCallee('~', undefined),
};

export function unary(g: Generator, node: tinyest.UnaryExpression): Value {
  const op = node[1];
  const ctx = g.ctx;
  const arg = g.expression(node[2]);
  switch (op) {
    case 'void':
      return undefinedBox;
    case '+':
      return arg;
    case 'typeof': {
      const known = knownValue(arg);
      if (known) {
        return box(typeof known.value);
      }
      throw new WgslTypeError(
        `'${stringifyNode(node)}' is only allowed on values known at generation time.`,
      );
    }
    case 'delete':
      throw new WgslTypeError('The `delete` operator is unsupported in TypeGPU functions.');
    case '!': {
      const known = knownValue(arg);
      if (known) {
        return boolLiteral(!known.value);
      }
      if (isBox(arg)) {
        unknownOperand('Right', node[2], op);
      }
      const argType = argumentType(ctx, arg);
      const origin = originOf(ctx.fn, arg);
      if (
        !typing.isScalar(argType) &&
        (origin === 'constant' || origin === 'constant-immutable-def')
      ) {
        // A constant vector, matrix, struct or array is an object in JavaScript, always truthy
        return boolLiteral(false);
      }
      if (argType !== ir.bool) {
        const isVecBool =
          typing.isVector(argumentType(ctx, arg)) &&
          typing.componentOf(argumentType(ctx, arg)) === ir.bool;
        throw new WgslTypeError(
          `Unary operator ! requires boolean operand. Got '${describeValue(arg)}' of type ${describeOperandType(ctx, arg)}.${
            isVecBool ? " For component-wise negation, use 'std.not'." : ''
          }`,
        );
      }
      return callTyped(ctx, unaryCallees['!'], [arg]);
    }
  }
  if (isUntyped(arg)) {
    unknownOperand('Right', node[2], op);
  }
  try {
    return callTyped(ctx, unaryCallees[op], [arg]);
  } catch (err) {
    if (err instanceof typing.SignatureError) {
      throw new WgslTypeError(
        `Unsupported signature. Unary operator ${op} cannot be applied to argument of kind '${describeOperandType(ctx, arg)}'.`,
      );
    }
    throw err;
  }
}

// #endregion

// #region Access

export function member(g: Generator, node: tinyest.MemberAccess): Value {
  const target = g.expression(node[1]);
  const prop = typeof node[2] === 'string' ? node[2] : node[2][1];
  const accessed = accessProp(g.ctx, target, prop);
  if (accessed === undefined) {
    throw new Error(`Property '${prop}' not found on '${stringifyNode(node[1])}'`);
  }
  return accessed;
}

export function index(g: Generator, node: tinyest.IndexAccess): Value {
  let target: Value;
  let property: Value;
  if (isArrayExpression(node[1])) {
    // `[a, b][i]` with `i` known is the element itself: JavaScript never builds the array, so
    // references may be picked (`[x, y][0]` is `x`). The array is built after all when dropping
    // the other elements would drop side effects.
    const elements = node[1][1].map((element) => g.expression(element));
    property = g.expression(node[2]);
    const known = knownValue(property);
    const picked = typeof known?.value === 'number' ? elements[known.value] : undefined;
    if (
      picked !== undefined &&
      elements.every(
        (element) => element === picked || isBox(element) || !mayHaveSideEffects(element),
      )
    ) {
      // Dropping the array must not drop a conversion selected by its other elements.
      if (
        elements.every((v): v is ir.ExprNode => !isBox(v) && typing.isNumericScalar(v[1])) &&
        elements.some((v) => v[0] !== ir.literalKind || !typing.isAbstract(v[1]))
      ) {
        const common = typing.bestConversion(elements.map((v) => v[1]));
        if (common)
          return convertNode(g.ctx, picked as ir.ExprNode, typing.concretize(common.targetType));
      }
      return picked;
    }
    target = arrayOfValues(g.ctx, node[1], elements);
  } else {
    target = g.expression(node[1]);
    property = g.expression(node[2]);
  }
  const accessed = accessIndex(g.ctx, target, property);
  if (accessed === undefined) {
    throw new Error(
      `Index access '${stringifyNode(node)}' is invalid. If the value is an array, to address this, consider one of the following approaches: (1) declare the array using 'tgpu.const', (2) store the array in a buffer, or (3) define the array within the GPU function scope.`,
    );
  }
  return accessed;
}

// #endregion

// #region Literals of arrays and objects

/**
 * The expected type of the expression being generated. A list of types (`ctx.expectedType` allows
 * one) can't be told apart from a tuple node by shape, and nothing sets one, so it's ignored.
 */
function expectedType(ctx: ResolutionCtx): ir.TypeNode | undefined {
  return ctx.expectedType as ir.TypeNode | undefined;
}

/**
 * Whether `node` is a reference to memory that holds an object in JavaScript (anything but a
 * scalar). Such a value can't be used where JavaScript would share the object but WGSL copies it.
 */
function isNonEphemeralReference(ctx: ResolutionCtx, node: ir.ExprNode): boolean {
  if (typing.isScalar(argumentType(ctx, node))) {
    return false;
  }
  const origin = originOf(ctx.fn, node);
  return origin !== 'runtime' && origin !== 'constant';
}

export function isArrayExpression(node: tinyest.Expression): node is tinyest.ArrayExpression {
  return Array.isArray(node) && node[0] === NODE.arrayExpr;
}

/**
 * `[a, b]`. An array holding a reference to memory would share it in JavaScript but copy it in
 * WGSL, so that is an error, unless the literal is the argument of an array schema
 * (`copied`), which copies in JavaScript too.
 */
export function arrayLiteral(g: Generator, node: tinyest.ArrayExpression, copied = false): Value {
  const ctx = g.ctx;
  const expected = expectedType(ctx);
  const valueNodes = node[1];
  if (expected === undefined || !typing.isArray(expected)) {
    return arrayOfValues(
      ctx,
      node,
      valueNodes.map((value) => g.expression(value)),
    );
  }
  const elements = valueNodes.map((value) => g.typedExpression(value, expected[1]));
  if (elements.length !== expected[2]) {
    throw new WgslTypeError(
      `Cannot create value of type '${ctx.gen.describe(expected)}' from an array of length: ${elements.length}`,
    );
  }
  return copied ? [ir.constructKind, expected, elements] : checkedArray(ctx, expected[1], elements);
}

/** The array of generated values, of the type they have in common */
function arrayOfValues(
  ctx: ResolutionCtx,
  node: tinyest.ArrayExpression,
  values: readonly Value[],
): ir.ExprNode {
  if (values.length === 0) {
    throw new WgslTypeError('Cannot infer the type of an empty array literal.');
  }
  const nodes = values.map((value) => ctx.toNode(value));
  const unified = typing.unify(nodes.map((n) => argumentType(ctx, n)));
  if (!unified) {
    throw new WgslTypeError(
      `Values '${stringifyNode(node)}' cannot be automatically converted to a common type. Consider wrapping the array in an appropriate schema`,
    );
  }
  const elementType = typing.concretize(unified[0] as ir.TypeNode);
  return checkedArray(
    ctx,
    elementType,
    nodes.map((n) => convertNode(ctx, n, elementType)),
  );
}

function checkedArray(
  ctx: ResolutionCtx,
  elementType: ir.TypeNode,
  elements: ir.ExprNode[],
): ir.ExprNode {
  for (const element of elements) {
    if (isNonEphemeralReference(ctx, element)) {
      const str = describeValue(element);
      const type = describeOperandType(ctx, element);
      throw new WgslTypeError(
        `'${str}' reference cannot be used in an array constructor.\n-----\nTry '${type}(${str})' or 'arrayOf(${type}, count)([...])' to copy the value instead.\n-----`,
      );
    }
  }

  return [ir.constructKind, [ir.arrayKind, elementType, elements.length], elements];
}

function objectPropertyKey(g: Generator, property: tinyest.ObjectProperty): string {
  if (!property[2]) {
    return property[0];
  }
  const key = knownValue(g.expression(property[0]));
  if (!key) {
    throw new WgslTypeError(
      `Computed object property key '${stringifyObjectProperty(property)}' must be known at comptime.`,
    );
  }
  if (typeof key.value !== 'string') {
    throw new WgslTypeError('Object property keys must be strings in TypeGPU functions.');
  }
  return key.value;
}

/**
 * An object literal is a struct of the expected type (an open struct gets a member for every key
 * it doesn't have yet). Members are evaluated in member order (decision 11): when the source
 * order differs and an argument may have side effects, the arguments are hoisted into `let`s in
 * source order first.
 */
export function objectLiteral(g: Generator, node: tinyest.ObjectExpression): Value {
  const ctx = g.ctx;
  const properties: readonly tinyest.ObjectProperty[] = Array.isArray(node[1])
    ? node[1]
    : Object.entries(node[1]).map(([key, value]) => [key, value, false] as const);

  const expected = expectedType(ctx);
  const struct = expected !== undefined ? typing.structOf(expected) : undefined;
  if (!struct) {
    throw new WgslTypeError(
      `No target type could be inferred for object '${stringifyNode(node)}', please wrap the object in the corresponding schema.`,
    );
  }

  const seen = new Map<string, tinyest.ObjectProperty>();
  const entries = new Map<string, ir.ExprNode>();
  for (const property of properties) {
    const key = objectPropertyKey(g, property);
    const duplicate = seen.get(key);
    if (duplicate) {
      throw new WgslTypeError(
        `Duplicate object property key found: '${stringifyObjectProperty(duplicate)}' and '${stringifyObjectProperty(property)}'.`,
      );
    }
    seen.set(key, property);

    let memberType = typing.memberType(struct, key);
    if (memberType === undefined && isOpenStruct(struct)) {
      const value = g.expression(property[1]);
      if (isUntyped(value)) {
        throw new WgslTypeError(
          `Value '${stringifyNode(property[1])}' of property '${key}' in object literal is of unknown type.`,
        );
      }
      const valueNode = ctx.toNode(value);
      memberType = typing.concretize(typing.derefType(argumentType(ctx, valueNode)));
      addMember(struct, [key, memberType, []]);
      entries.set(key, convertNode(ctx, valueNode, memberType));
      continue;
    }
    if (memberType === undefined) {
      // Every property is evaluated, even one the struct doesn't have
      const value = g.expression(property[1]);
      if (DEV && !isBox(value) && mayHaveSideEffects(value)) {
        logger.warn(
          'suspicious',
          `Object property '${stringifyObjectProperty(property)}' in '${stringifyNode(node)}' does not exist on type '${struct[1] ?? '<unnamed>'}'.\nThe generated shader will omit it, so its runtime side effects will not occur.`,
        );
      }
      continue;
    }
    entries.set(key, g.typedExpression(property[1], memberType));
  }

  const memberNames = struct[2].map((m) => m[0]);
  for (const name of memberNames) {
    if (!entries.has(name)) {
      throw new WgslTypeError(
        `Missing property ${name} in object literal for struct ${ctx.gen.describe(struct)}`,
      );
    }
  }

  return [ir.constructKind, expected as ir.TypeNode, inMemberOrder(g, entries, memberNames)];
}

/**
 * The arguments of a struct constructor in member order. If that order evaluates them in a
 * different order than JavaScript would (source order), and one of them may have side effects,
 * every argument up to the last one with side effects (in source order) is hoisted into a `let`,
 * so the effects happen in source order and the constructor reads their results.
 */
function inMemberOrder(
  g: Generator,
  entries: Map<string, ir.ExprNode>,
  memberNames: readonly string[],
): ir.ExprNode[] {
  const sourceOrder = [...entries.keys()];
  const reordered = memberNames.some((name, i) => sourceOrder[i] !== name);
  let lastEffect = -1;
  if (reordered) {
    sourceOrder.forEach((key, i) => {
      if (mayHaveSideEffects(entries.get(key) as ir.ExprNode)) {
        lastEffect = i;
      }
    });
  }
  for (let i = 0; i <= lastEffect; i++) {
    const key = sourceOrder[i] as string;
    const value = entries.get(key) as ir.ExprNode;
    if (value[0] !== ir.literalKind) {
      entries.set(key, g.hoist(value, key));
    }
  }
  return memberNames.map((name) => entries.get(name) as ir.ExprNode);
}

// #endregion

/**
 * `test ? a : b`. A test known at generation time picks a branch and generates only that one.
 * Otherwise it's `select(b, a, test)`, which evaluates both branches, so they may not have side
 * effects or be references to structs or arrays.
 */
export function conditional(g: Generator, node: tinyest.ConditionalExpression): Value {
  const ctx = g.ctx;
  const test = g.expression(node[1]);
  const knownTest = knownValue(test);
  if (knownTest) {
    return knownTest.value ? g.expression(node[2]) : g.expression(node[3]);
  }
  const condition = convertNode(ctx, ctx.toNode(test), ir.bool);
  const consequent = g.withoutHoisting(() => g.expression(node[2]));
  const alternative = g.withoutHoisting(() => g.expression(node[3]));
  const invalid = () =>
    new Error(
      `Ternary operator '${stringifyNode(node)}' is invalid. For more complex branching, please use 'std.select' or if/else statements.`,
    );
  // An explicit copy (`d.vec2f(p)` of a local) is a value even though it lowers to `p`
  const conCopied = isCopy(consequent);
  const altCopied = isCopy(alternative);
  if (
    (isBox(consequent) && !conCopied && !knownValue(consequent)) ||
    (isBox(alternative) && !altCopied && !knownValue(alternative))
  ) {
    throw invalid();
  }
  const con = ctx.toNode(consequent);
  const alt = ctx.toNode(alternative);
  const unified = typing.unify([argumentType(ctx, con), argumentType(ctx, alt)]);
  if (
    !unified ||
    mayHaveSideEffects(con) ||
    mayHaveSideEffects(alt) ||
    (!conCopied && isNonEphemeralReference(ctx, con)) ||
    (!altCopied && isNonEphemeralReference(ctx, alt))
  ) {
    throw invalid();
  }
  const type = typing.concretize(unified[0] as ir.TypeNode);
  return [
    ir.builtinCallKind,
    type,
    'select',
    [convertNode(ctx, alt, type), convertNode(ctx, con, type), condition],
  ];
}
