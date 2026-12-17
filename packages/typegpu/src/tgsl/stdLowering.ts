import { emitBuiltin } from '../core/function/dualImpl.ts';
import { stitch } from '../core/resolve/stitch.ts';
import { generalizeFn } from '../data/generalizeFn.ts';
import { f32 } from '../data/numeric.ts';
import { derefSnippet } from '../data/ref.ts';
import { isSnippetNumeric, snip, type Snippet, withValue } from '../data/snippet.ts';
import { vec2u, vec3u, vec4u } from '../data/vector.ts';
import {
  type AnyFloatVecInstance,
  type AnyWgslData,
  type BaseData,
  isPtr,
  isVec,
  isVecInstance,
  isWgslArray,
} from '../data/wgslTypes.ts';
import { $gpuCallable } from '../shared/symbols.ts';
import { asComptime, type GPUCallable, type ResolutionCtx } from '../types.ts';
import { coerceToSnippet } from './generationHelpers.ts';
import type { BinaryOperator } from './shaderGenerator.ts';

type Pair = readonly [Snippet, Snippet];

/*#__NO_SIDE_EFFECTS__*/
export function infix(op: BinaryOperator) {
  return (ctx: ResolutionCtx, [lhs, rhs]: Pair) => ctx.gen.emitBinaryOp(lhs, op, rhs);
}

/*#__NO_SIDE_EFFECTS__*/
export function prefix(op: '-' | '!') {
  return (_ctx: ResolutionCtx, [arg]: readonly [Snippet]) => stitch`${op}(${arg})`;
}

/*#__NO_SIDE_EFFECTS__*/
export function bitShift(op: '<<' | '>>') {
  return (ctx: ResolutionCtx, [lhs, rhs]: Pair) => {
    if (isVec(lhs.dataType) && !isVec(rhs.dataType)) {
      const cc = lhs.dataType.componentCount;
      const schema = cc === 2 ? vec2u : cc === 3 ? vec3u : vec4u;
      return ctx.gen.emitBinaryOp(lhs, op, ctx.gen.typeInstantiation(schema, [rhs]));
    }
    return ctx.gen.emitBinaryOp(lhs, op, rhs);
  };
}

/*#__NO_SIDE_EFFECTS__*/
export function transformMatrix(transform: GPUCallable<[unknown]>) {
  return (ctx: ResolutionCtx, [matrix, arg]: Pair) =>
    ctx.gen.emitBinaryOp(transform[$gpuCallable](ctx, [arg]), '*', matrix);
}

export function lowerCopy(ctx: ResolutionCtx, [arg]: readonly [Snippet]) {
  return ctx.resolveSnippet(arg).value;
}

export function lowerDiscard() {
  return 'discard;';
}

export function lowerAllEq(ctx: ResolutionCtx, [lhs, rhs]: Pair) {
  return `all(${ctx.gen.emitBinaryOp(lhs, '==', rhs)})`;
}

/*#__NO_SIDE_EFFECTS__*/
export function variadicBuiltin(name: string) {
  return (
    ctx: ResolutionCtx,
    [first, ...rest]: readonly [Snippet, ...Snippet[]],
    type: BaseData,
  ) => {
    let acc = first;
    for (const arg of rest) {
      acc = withValue(emitBuiltin(ctx, name, [acc, arg], type), acc);
    }
    return ctx.resolveSnippet(acc).value;
  };
}

/*#__NO_SIDE_EFFECTS__*/
export function pointerBuiltin(name: string) {
  return (ctx: ResolutionCtx, [arg, ...rest]: readonly [Snippet, ...Snippet[]], type: BaseData) => {
    const pointer = withValue(stitch`&${derefSnippet(arg)}`, arg);
    return emitBuiltin(ctx, name, [pointer, ...rest], type);
  };
}

export function lowerBitcast(ctx: ResolutionCtx, args: readonly [Snippet], type: BaseData) {
  return emitBuiltin(ctx, 'bitcast', args, type, [coerceToSnippet(type)]);
}

export function sizeOfPointedToArray(dataType: unknown) {
  return isPtr(dataType) && isWgslArray(dataType.inner) ? dataType.inner.elementCount : 0;
}

export function lowerArrayLength(ctx: ResolutionCtx, args: readonly [Snippet], type: BaseData) {
  const length = sizeOfPointedToArray(args[0].dataType);
  return length > 0 ? String(length) : emitBuiltin(ctx, 'arrayLength', args, type);
}

export function lowerPow(ctx: ResolutionCtx, [lhs, rhs]: Pair, returnType: BaseData) {
  const call = (name: string, ...args: Snippet[]) =>
    snip(
      emitBuiltin(ctx, name, args, returnType),
      returnType,
      'runtime',
      args.some((a) => a.possibleSideEffects),
    );

  const exponent = (asComptime(rhs)?.value ?? NaN) as number | AnyFloatVecInstance;
  const k =
    isVecInstance(exponent) && exponent.every((e) => e === exponent[0]) ? exponent[0] : exponent;
  if (typeof k !== 'number' || !Number.isInteger(k)) {
    return emitBuiltin(ctx, 'pow', [lhs, rhs], returnType);
  }
  if (lhs.possibleSideEffects) {
    // The forms below repeat or drop the base, so only these evaluate it exactly once
    return emitBuiltin(ctx, 'pow', [k % 2 === 0 ? call('abs', lhs) : lhs, rhs], returnType);
  }
  if (k === 0) {
    return ctx.resolveSnippet(
      withValue(
        generalizeFn(() => 1, [exponent]),
        rhs,
      ),
    ).value;
  }
  if (k === 1) {
    return ctx.resolveSnippet(lhs).value;
  }
  if (k === 2) {
    return ctx.gen.emitBinaryOp(lhs, '*', lhs);
  }
  const magnitude = call('pow', call('abs', lhs), rhs);
  if (k % 2 === 0) {
    return magnitude.value;
  }
  return ctx.gen.emitBinaryOp(call('sign', lhs), '*', magnitude);
}

export function lowerIsCloseTo(
  ctx: ResolutionCtx,
  [lhs, rhs, precision = snip(0.01, f32, /* origin */ 'constant', false)]: readonly [
    Snippet,
    Snippet,
    Snippet?,
  ],
) {
  if (isSnippetNumeric(lhs) && isSnippetNumeric(rhs)) {
    return stitch`(abs(f32(${lhs}) - f32(${rhs})) <= ${precision})`;
  }
  if (!isSnippetNumeric(lhs) && !isSnippetNumeric(rhs)) {
    return stitch`all(abs(${lhs} - ${rhs}) <= ${ctx.gen.typeInstantiation(lhs.dataType as BaseData, [precision])})`;
  }
  return 'false';
}

/*#__NO_SIDE_EFFECTS__*/
export function lowerSelect(validSelectBranchTypes: AnyWgslData[]) {
  return (ctx: ResolutionCtx, args: readonly [Snippet, Snippet, Snippet], type: BaseData) => {
    const [f, t] = args;
    const result = emitBuiltin(ctx, 'select', args, type);
    if (
      !validSelectBranchTypes.includes(f.dataType as AnyWgslData) ||
      !validSelectBranchTypes.includes(t.dataType as AnyWgslData)
    ) {
      throw new Error(
        `'${result}' is invalid, std.select requires both branches to be either scalars or vectors.`,
      );
    }
    if (f.dataType !== t.dataType) {
      const fStr = ctx.resolve(f.dataType);
      const tStr = ctx.resolve(t.dataType);
      throw new Error(
        `'${result}' is invalid, std.select requires both branches to be the same type, got [${fStr.value}, ${tStr.value}].`,
      );
    }
    return result;
  };
}

export function lowerBufferView(
  name: string,
  typeName: string,
  buffer: Snippet,
  offset: Snippet,
  size?: Snippet,
) {
  return stitch`${name}<${typeName}>(&${buffer}, ${[offset, size]})`;
}
