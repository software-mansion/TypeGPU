import { dualImpl } from '../core/function/dualImpl.ts';
import { unptr } from '../data/dataTypes.ts';
import { bool, i32, u32 } from '../data/numeric.ts';
import type { _ref as ref } from '../data/ref.ts';
import { abstruct } from '../data/struct.ts';
import {
  type atomicI32,
  type atomicU32,
  type BaseData,
  isAtomic,
  Void,
} from '../data/wgslTypes.ts';
import { safeStringify } from '../shared/stringify.ts';
import { pointerBuiltin } from './codegen.ts';

type AnyAtomic = atomicI32 | atomicU32;

export const workgroupBarrier = dualImpl({
  name: 'workgroupBarrier',
  normalImpl: 'workgroupBarrier is a no-op outside of CODEGEN mode.',
  signature: { argTypes: [], returnType: Void },
  codegenImpl: 'workgroupBarrier',
  sideEffects: true,
});

export const storageBarrier = dualImpl({
  name: 'storageBarrier',
  normalImpl: 'storageBarrier is a no-op outside of CODEGEN mode.',
  signature: { argTypes: [], returnType: Void },
  codegenImpl: 'storageBarrier',
  sideEffects: true,
});

export const textureBarrier = dualImpl({
  name: 'textureBarrier',
  normalImpl: 'textureBarrier is a no-op outside of CODEGEN mode.',
  signature: { argTypes: [], returnType: Void },
  codegenImpl: 'textureBarrier',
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
  codegenImpl: pointerBuiltin('workgroupUniformLoad'),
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

export const atomicLoad = dualImpl<<T extends AnyAtomic>(a: T) => number>({
  name: 'atomicLoad',
  normalImpl: atomicNormalError,
  signature: (a) => ({ argTypes: [a], returnType: unwrapAtomic(a).inner }),
  codegenImpl: pointerBuiltin('atomicLoad'),
  sideEffects: true,
});

const atomicActionSignature = (a: BaseData) => ({
  argTypes: [a, unwrapAtomic(a).inner.type === 'u32' ? u32 : i32],
  returnType: Void,
});

const atomicOpSignature = (a: BaseData) => {
  const paramType = unwrapAtomic(a).inner.type === 'u32' ? u32 : i32;
  return {
    argTypes: [a, paramType],
    returnType: paramType,
  };
};

export const atomicStore = dualImpl<<T extends AnyAtomic>(a: T, value: number) => void>({
  name: 'atomicStore',
  normalImpl: atomicNormalError,
  signature: atomicActionSignature,
  codegenImpl: pointerBuiltin('atomicStore'),
  sideEffects: true,
});

export const atomicAdd = dualImpl<<T extends AnyAtomic>(a: T, value: number) => number>({
  name: 'atomicAdd',
  normalImpl: atomicNormalError,
  signature: atomicOpSignature,
  codegenImpl: pointerBuiltin('atomicAdd'),
  sideEffects: true,
});

export const atomicSub = dualImpl<<T extends AnyAtomic>(a: T, value: number) => number>({
  name: 'atomicSub',
  normalImpl: atomicNormalError,
  signature: atomicOpSignature,
  codegenImpl: pointerBuiltin('atomicSub'),
  sideEffects: true,
});

export const atomicMax = dualImpl<<T extends AnyAtomic>(a: T, value: number) => number>({
  name: 'atomicMax',
  normalImpl: atomicNormalError,
  signature: atomicOpSignature,
  codegenImpl: pointerBuiltin('atomicMax'),
  sideEffects: true,
});

export const atomicMin = dualImpl<<T extends AnyAtomic>(a: T, value: number) => number>({
  name: 'atomicMin',
  normalImpl: atomicNormalError,
  signature: atomicOpSignature,
  codegenImpl: pointerBuiltin('atomicMin'),
  sideEffects: true,
});

export const atomicAnd = dualImpl<<T extends AnyAtomic>(a: T, value: number) => number>({
  name: 'atomicAnd',
  normalImpl: atomicNormalError,
  signature: atomicOpSignature,
  codegenImpl: pointerBuiltin('atomicAnd'),
  sideEffects: true,
});

export const atomicOr = dualImpl<<T extends AnyAtomic>(a: T, value: number) => number>({
  name: 'atomicOr',
  normalImpl: atomicNormalError,
  signature: atomicOpSignature,
  codegenImpl: pointerBuiltin('atomicOr'),
  sideEffects: true,
});

export const atomicXor = dualImpl<<T extends AnyAtomic>(a: T, value: number) => number>({
  name: 'atomicXor',
  normalImpl: atomicNormalError,
  signature: atomicOpSignature,
  codegenImpl: pointerBuiltin('atomicXor'),
  sideEffects: true,
});

export const atomicExchange = dualImpl<<T extends AnyAtomic>(a: T, value: number) => number>({
  name: 'atomicExchange',
  normalImpl: atomicNormalError,
  signature: atomicOpSignature,
  codegenImpl: pointerBuiltin('atomicExchange'),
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
    const inner = unwrapAtomic(a).inner.type === 'u32' ? u32 : i32;
    return {
      argTypes: [a, inner, inner],
      returnType: AtomicCompareExchangeResults[inner.type],
    };
  },
  codegenImpl: pointerBuiltin('atomicCompareExchangeWeak'),
  sideEffects: true,
});
