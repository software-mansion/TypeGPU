import type { Lowering } from '../core/function/callArguments.ts';
import { $gpuCallable } from '../shared/symbols.ts';
import type { GPUCallable, ResolutionCtx } from '../types.ts';
import * as ir from '../wgsir/index.ts';
import { vecOf } from '../wgsir/typeNodes.ts';
import * as typing from '../wgsir/typing.ts';
import { effectfulBuiltins, originOf } from './gen/facts.ts';
import { mayHaveSideEffects } from './gen/sideEffects.ts';

type Expr = ir.ExprNode;

/*#__NO_SIDE_EFFECTS__*/
export function infix(op: ir.BinaryOperator): Lowering {
  return (_ctx, [lhs, rhs], type) => [ir.binaryKind, type, op, lhs as Expr, rhs as Expr];
}

/*#__NO_SIDE_EFFECTS__*/
export function prefix(op: '-' | '!' | '~'): Lowering {
  return (_ctx, [arg], type) => [ir.unaryKind, type, op, arg as Expr];
}

/*#__NO_SIDE_EFFECTS__*/
export function bitShift(op: '<<' | '>>'): Lowering {
  return (_ctx, args, type) => {
    const [lhs, rhs] = args as readonly [Expr, Expr];
    const count: Expr =
      typing.isVector(type) && !typing.isVector(rhs[1])
        ? [ir.constructKind, vecOf(typing.componentCount(type), ir.u32), [rhs]]
        : rhs;
    return [ir.binaryKind, type, op, lhs, count];
  };
}

/*#__NO_SIDE_EFFECTS__*/
export function transformMatrix(transform: GPUCallable): Lowering {
  return (ctx, args, type) => {
    const [matrix, arg] = args as readonly [Expr, Expr];
    const transformNode = ctx.toNode(transform[$gpuCallable](ctx, [arg]));
    return [ir.binaryKind, type, '*', transformNode, matrix];
  };
}

export const lowerCopy: Lowering = (_ctx, [arg]) => arg as Expr;

export const lowerAllEq: Lowering = (_ctx, args, type) => {
  const [lhs, rhs] = args as readonly [Expr, Expr];
  const comparison = typing.binarySignature('==', lhs[1], rhs[1]);
  return [
    ir.builtinCallKind,
    type,
    'all',
    [[ir.binaryKind, comparison.returnType, '==', lhs, rhs]],
  ];
};

/*#__NO_SIDE_EFFECTS__*/
export function variadicBuiltin(name: string): Lowering {
  return (_ctx, args, type) =>
    args.reduce((acc, arg): Expr => [ir.builtinCallKind, type, name, [acc, arg]]);
}

export function pointerArgument(ctx: ResolutionCtx, arg: Expr): Expr {
  if (typing.isPtr(arg[1])) return arg;
  if (arg[0] === ir.unaryKind && arg[2] === '*') return arg[3];
  const origin = originOf(ctx.fn, arg);
  const space =
    origin === 'readonly' || origin === 'mutable'
      ? 'storage'
      : origin === 'uniform' || origin === 'workgroup' || origin === 'private'
        ? origin
        : 'function';
  const access = origin === 'readonly' || origin === 'uniform' ? 'read' : 'read_write';
  return [ir.unaryKind, typing.pointerTo(arg[1], space, access), '&', arg];
}

/*#__NO_SIDE_EFFECTS__*/
export function pointerBuiltin(name: string, sideEffects = true): Lowering {
  return (ctx, [arg, ...rest], type) => {
    if (sideEffects) effectfulBuiltins.add(name);
    return [ir.builtinCallKind, type, name, [pointerArgument(ctx, arg as Expr), ...rest]];
  };
}

export const lowerBitcast: Lowering = (_ctx, args, type) => [
  ir.builtinCallKind,
  type,
  'bitcast',
  args,
];

export const lowerArrayLength: Lowering = (ctx, args, type) => {
  const arg = args[0] as Expr;
  const array = typing.derefType(arg[1]) as ir.ArrayTypeNode;
  const count = array[2];
  if (typeof count !== 'number') return count;
  if (count > 0) return [ir.literalKind, ir.abstractInt, count];
  return [ir.builtinCallKind, type, 'arrayLength', [pointerArgument(ctx, arg)]];
};

function constantExponent(node: Expr): number | undefined {
  if (node[0] === ir.literalKind) return Number(node[2]);
  if (node[0] !== ir.constructKind || !typing.isVector(node[1])) return undefined;
  const [first, ...rest] = node[2];
  return first?.[0] === ir.literalKind &&
    rest.every((e) => e[0] === ir.literalKind && e[2] === first[2])
    ? Number(first[2])
    : undefined;
}

export const lowerPow: Lowering = (_ctx, args, type) => {
  const [lhs, rhs] = args as readonly [Expr, Expr];
  const call = (name: string, ...operands: Expr[]): Expr => [
    ir.builtinCallKind,
    type,
    name,
    operands,
  ];
  const k = constantExponent(rhs);
  if (k === undefined || !Number.isInteger(k)) return call('pow', lhs, rhs);
  if (mayHaveSideEffects(lhs)) {
    return call('pow', k % 2 === 0 ? call('abs', lhs) : lhs, rhs);
  }
  if (k === 0) {
    return typing.isVector(type)
      ? [ir.constructKind, type, [[ir.literalKind, ir.abstractInt, 1]]]
      : [ir.literalKind, type, 1];
  }
  if (k === 1) return lhs;
  if (k === 2) return [ir.binaryKind, type, '*', lhs, lhs];
  const magnitude = call('pow', call('abs', lhs), rhs);
  return k % 2 === 0 ? magnitude : [ir.binaryKind, type, '*', call('sign', lhs), magnitude];
};

export const lowerIsCloseTo: Lowering = (_ctx, args) => {
  const [lhs, rhs, precision = [ir.literalKind, ir.f32, 0.01]] = args as readonly [
    Expr,
    Expr,
    Expr?,
  ];
  const vector = typing.isVector(lhs[1]);
  if (vector !== typing.isVector(rhs[1])) return [ir.literalKind, ir.bool, false];
  const asFloat = (e: Expr): Expr => (vector ? e : [ir.constructKind, ir.f32, [e]]);
  const type = vector ? lhs[1] : ir.f32;
  const diff: Expr = [ir.binaryKind, type, '-', asFloat(lhs), asFloat(rhs)];
  const abs: Expr = [ir.builtinCallKind, type, 'abs', [diff]];
  if (!typing.isVector(type)) return [ir.binaryKind, ir.bool, '<=', abs, precision];
  const threshold: Expr = [ir.constructKind, type, [precision]];
  const mask = vecOf(typing.componentCount(type), ir.bool);
  return [ir.builtinCallKind, ir.bool, 'all', [[ir.binaryKind, mask, '<=', abs, threshold]]];
};

/*#__NO_SIDE_EFFECTS__*/
export function lowerSelect(_validTypes?: readonly unknown[]): Lowering {
  return (_ctx, args, type) => {
    const [f, t] = args as readonly [Expr, Expr];
    if (!typing.isScalar(f[1]) && !typing.isVector(f[1])) {
      throw new Error('std.select requires both branches to be either scalars or vectors.');
    }
    if (!typing.typesEqual(f[1], t[1])) {
      throw new Error('std.select requires both branches to be the same type.');
    }
    return [ir.builtinCallKind, type, 'select', args];
  };
}

function transform4(build: (value: Expr) => (Expr | number)[]): Lowering {
  return (_ctx, [arg], type) => {
    const value = arg as Expr;
    const param: ir.ParamDecl = [ir.paramKind, value[1], 'value', []];
    const once = mayHaveSideEffects(value);
    const elements = build(once ? param : value).map(
      (e): Expr => (typeof e === 'number' ? [ir.literalKind, ir.abstractInt, e] : e),
    );
    const result: Expr = [ir.constructKind, type, elements];
    if (!once) return result;
    // The expanded transform refers to its input several times. A parameter evaluates it once.
    const fn: ir.FnDecl = [
      ir.fnKind,
      type,
      'transform',
      [param],
      [ir.blockKind, [[ir.returnKind, result]]],
      [],
      [],
    ];
    return [ir.callKind, type, fn, [value]];
  };
}

function xyz(v: Expr): [Expr, Expr, Expr] {
  return [
    [ir.swizzleKind, ir.f32, v, 'x'],
    [ir.swizzleKind, ir.f32, v, 'y'],
    [ir.swizzleKind, ir.f32, v, 'z'],
  ];
}

export const lowerTranslation4 = /* @__PURE__ */ transform4((v) => [
  1,
  0,
  0,
  0,
  0,
  1,
  0,
  0,
  0,
  0,
  1,
  0,
  ...xyz(v),
  1,
]);

export const lowerScaling4 = /* @__PURE__ */ transform4((v) => {
  const [x, y, z] = xyz(v);
  return [x, 0, 0, 0, 0, y, 0, 0, 0, 0, z, 0, 0, 0, 0, 1];
});

function rotation(axis: 'x' | 'y' | 'z') {
  return transform4((a) => {
    const c: Expr = [ir.builtinCallKind, ir.f32, 'cos', [a]];
    const s: Expr = [ir.builtinCallKind, ir.f32, 'sin', [a]];
    const neg: Expr = [ir.unaryKind, ir.f32, '-', s];
    if (axis === 'x') return [1, 0, 0, 0, 0, c, s, 0, 0, neg, c, 0, 0, 0, 0, 1];
    if (axis === 'y') return [c, 0, neg, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1];
    return [c, s, 0, 0, neg, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  });
}

export const lowerRotationX4 = /* @__PURE__ */ rotation('x');
export const lowerRotationY4 = /* @__PURE__ */ rotation('y');
export const lowerRotationZ4 = /* @__PURE__ */ rotation('z');
