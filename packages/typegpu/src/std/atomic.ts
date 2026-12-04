import { dualImpl } from '../core/function/dualImpl.ts';
import { stitch } from '../core/resolve/stitch.ts';
import { unptr } from '../data/dataTypes.ts';
import { bool, i32, u32 } from '../data/numeric.ts';
import { type _ref as ref, derefSnippet } from '../data/ref.ts';
import { abstruct } from '../data/struct.ts';
import { vec2u } from '../data/vector.ts';
import {
  type atomicI32,
  type atomicU32,
  type atomicVec2u,
  type BaseData,
  isAtomic,
  type v2u,
  Void,
} from '../data/wgslTypes.ts';
import { safeStringify } from '../shared/stringify.ts';

type AnyAtomic = atomicI32 | atomicU32;

export const workgroupBarrier = dualImpl({
  name: 'workgroupBarrier',
  normalImpl: 'workgroupBarrier is a no-op outside of CODEGEN mode.',
  signature: { argTypes: [], returnType: Void },
  codegenImpl: () => 'workgroupBarrier()',
  sideEffects: true,
});

export const storageBarrier = dualImpl({
  name: 'storageBarrier',
  normalImpl: 'storageBarrier is a no-op outside of CODEGEN mode.',
  signature: { argTypes: [], returnType: Void },
  codegenImpl: () => 'storageBarrier()',
  sideEffects: true,
});

export const textureBarrier = dualImpl({
  name: 'textureBarrier',
  normalImpl: 'textureBarrier is a no-op outside of CODEGEN mode.',
  signature: { argTypes: [], returnType: Void },
  codegenImpl: () => 'textureBarrier()',
  sideEffects: true,
});

interface WorkgroupUniformLoad {
  <T extends AnyAtomic>(value: T | ref<T>): number;
  <T>(value: ref<T>): T;
  <T>(value: T): T;
}

export const workgroupUniformLoad = dualImpl<WorkgroupUniformLoad>({
  name: 'workgroupUniformLoad',
  normalImpl: 'workgroupUniformLoad is not supported outside of CODEGEN mode.',
  signature: (value: BaseData) => {
    const inner = unptr(value);
    return {
      argTypes: [value],
      returnType: isAtomic(inner) ? inner.inner : inner,
    };
  },
  codegenImpl: (_ctx, [value]) => stitch`workgroupUniformLoad(&${derefSnippet(value)})`,
  sideEffects: true,
});

const atomicNormalError = 'Atomic operations are not supported outside of CODEGEN mode.';

const unwrapAtomic = (a: BaseData) => {
  const inner = unptr(a);
  if (!isAtomic(inner)) {
    throw new Error(`Invalid atomic type: ${safeStringify(a)}`);
  }
  return inner;
};

const unwrapScalarAtomic = (a: BaseData) => {
  const inner = unwrapAtomic(a).inner;
  if (inner.type === 'vec2u') {
    throw new Error('atomic<vec2u> only supports std.atomicStoreMin and std.atomicStoreMax');
  }
  return inner.type === 'u32' ? u32 : i32;
};

export const atomicLoad = dualImpl<<T extends AnyAtomic>(a: T) => number>({
  name: 'atomicLoad',
  normalImpl: atomicNormalError,
  signature: (a) => ({ argTypes: [a], returnType: unwrapScalarAtomic(a) }),
  codegenImpl: (_ctx, [a]) => stitch`atomicLoad(&${derefSnippet(a)})`,
  sideEffects: true,
});

const atomicActionSignature = (a: BaseData) => ({
  argTypes: [a, unwrapScalarAtomic(a)],
  returnType: Void,
});

const atomicOpSignature = (a: BaseData) => {
  const paramType = unwrapScalarAtomic(a);
  return {
    argTypes: [a, paramType],
    returnType: paramType,
  };
};

export const atomicStore = dualImpl<<T extends AnyAtomic>(a: T, value: number) => void>({
  name: 'atomicStore',
  normalImpl: atomicNormalError,
  signature: atomicActionSignature,
  codegenImpl: (_ctx, [a, value]) => stitch`atomicStore(&${derefSnippet(a)}, ${value})`,
  sideEffects: true,
});

export const atomicAdd = dualImpl<<T extends AnyAtomic>(a: T, value: number) => number>({
  name: 'atomicAdd',
  normalImpl: atomicNormalError,
  signature: atomicOpSignature,
  codegenImpl: (_ctx, [a, value]) => stitch`atomicAdd(&${derefSnippet(a)}, ${value})`,
  sideEffects: true,
});

export const atomicSub = dualImpl<<T extends AnyAtomic>(a: T, value: number) => number>({
  name: 'atomicSub',
  normalImpl: atomicNormalError,
  signature: atomicOpSignature,
  codegenImpl: (_ctx, [a, value]) => stitch`atomicSub(&${derefSnippet(a)}, ${value})`,
  sideEffects: true,
});

export const atomicMax = dualImpl<<T extends AnyAtomic>(a: T, value: number) => number>({
  name: 'atomicMax',
  normalImpl: atomicNormalError,
  signature: atomicOpSignature,
  codegenImpl: (_ctx, [a, value]) => stitch`atomicMax(&${derefSnippet(a)}, ${value})`,
  sideEffects: true,
});

export const atomicMin = dualImpl<<T extends AnyAtomic>(a: T, value: number) => number>({
  name: 'atomicMin',
  normalImpl: atomicNormalError,
  signature: atomicOpSignature,
  codegenImpl: (_ctx, [a, value]) => stitch`atomicMin(&${derefSnippet(a)}, ${value})`,
  sideEffects: true,
});

export const atomicAnd = dualImpl<<T extends AnyAtomic>(a: T, value: number) => number>({
  name: 'atomicAnd',
  normalImpl: atomicNormalError,
  signature: atomicOpSignature,
  codegenImpl: (_ctx, [a, value]) => stitch`atomicAnd(&${derefSnippet(a)}, ${value})`,
  sideEffects: true,
});

export const atomicOr = dualImpl<<T extends AnyAtomic>(a: T, value: number) => number>({
  name: 'atomicOr',
  normalImpl: atomicNormalError,
  signature: atomicOpSignature,
  codegenImpl: (_ctx, [a, value]) => stitch`atomicOr(&${derefSnippet(a)}, ${value})`,
  sideEffects: true,
});

export const atomicXor = dualImpl<<T extends AnyAtomic>(a: T, value: number) => number>({
  name: 'atomicXor',
  normalImpl: atomicNormalError,
  signature: atomicOpSignature,
  codegenImpl: (_ctx, [a, value]) => stitch`atomicXor(&${derefSnippet(a)}, ${value})`,
  sideEffects: true,
});

export const atomicExchange = dualImpl<<T extends AnyAtomic>(a: T, value: number) => number>({
  name: 'atomicExchange',
  normalImpl: atomicNormalError,
  signature: atomicOpSignature,
  codegenImpl: (_ctx, [a, value]) => stitch`atomicExchange(&${derefSnippet(a)}, ${value})`,
  sideEffects: true,
});

export const AtomicCompareExchangeResults = {
  i32: abstruct('__atomic_compare_exchange_result<i32>', { old_value: i32, exchanged: bool }),
  u32: abstruct('__atomic_compare_exchange_result<u32>', { old_value: u32, exchanged: bool }),
} as const;

type AtomicCompareExchangeResult = {
  old_value: number;
  exchanged: boolean;
};

export const atomicCompareExchangeWeak = dualImpl<
  <T extends AnyAtomic>(a: T, compare: number, value: number) => AtomicCompareExchangeResult
>({
  name: 'atomicCompareExchangeWeak',
  normalImpl: atomicNormalError,
  signature: (a) => {
    const inner = unwrapScalarAtomic(a);
    return {
      argTypes: [a, inner, inner],
      returnType: AtomicCompareExchangeResults[inner.type],
    };
  },
  codegenImpl: (_ctx, [a, compare, value]) =>
    stitch`atomicCompareExchangeWeak(&${derefSnippet(a)}, ${compare}, ${value})`,
  sideEffects: true,
});

const atomicStoreMinMaxSignature = (a: BaseData) => ({ argTypes: [a, vec2u], returnType: Void });

/**
 * Atomically stores the minimum of the current and given value, comparing them as unsigned
 * 64-bit integers, with the low 32 bits in component 0 and the high 32 bits in component 1.
 *
 * Requires the 'atomic-vec2u-min-max' feature.
 */
export const atomicStoreMin = dualImpl<(a: atomicVec2u, value: v2u) => void>({
  name: 'atomicStoreMin',
  normalImpl: atomicNormalError,
  signature: atomicStoreMinMaxSignature,
  codegenImpl: (_ctx, [a, value]) => stitch`atomicStoreMin(&${derefSnippet(a)}, ${value})`,
  sideEffects: true,
});

/**
 * Atomically stores the maximum of the current and given value, comparing them as unsigned
 * 64-bit integers, with the low 32 bits in component 0 and the high 32 bits in component 1.
 *
 * Requires the 'atomic-vec2u-min-max' feature.
 */
export const atomicStoreMax = dualImpl<(a: atomicVec2u, value: v2u) => void>({
  name: 'atomicStoreMax',
  normalImpl: atomicNormalError,
  signature: atomicStoreMinMaxSignature,
  codegenImpl: (_ctx, [a, value]) => stitch`atomicStoreMax(&${derefSnippet(a)}, ${value})`,
  sideEffects: true,
});
