import { pointerBuiltin } from '../tgsl/stdLowering.ts';
import { builtin, dualImpl } from '../core/function/dualImpl.ts';
import * as ir from '../wgsir/index.ts';
import { derefType, type Signature } from '../wgsir/typing.ts';
import { bool, i32, u32 } from '../data/numeric.ts';
import { type _ref as ref } from '../data/ref.ts';
import { abstruct } from '../data/struct.ts';
import { type atomicI32, type atomicU32, type atomicVec2u, type v2u } from '../data/wgslTypes.ts';
import { safeStringify } from '../shared/stringify.ts';

type AnyAtomic = atomicI32 | atomicU32;

/*#__NO_SIDE_EFFECTS__*/
function barrier(name: string) {
  return builtin(
    name,
    { argTypes: [], returnType: ir.voidType },
    `${name} is a no-op outside of CODEGEN mode.`,
    0,
    /* sideEffects */ true,
  );
}

export const workgroupBarrier = /* @__PURE__ */ barrier('workgroupBarrier');

export const storageBarrier = /* @__PURE__ */ barrier('storageBarrier');

export const textureBarrier = /* @__PURE__ */ barrier('textureBarrier');

interface WorkgroupUniformLoad {
  <T extends AnyAtomic>(value: T | ref<T>): number;
  <T>(value: ref<T>): T;
  <T>(value: T): T;
}

export const workgroupUniformLoad = /* @__PURE__ */ dualImpl<WorkgroupUniformLoad>({
  name: 'workgroupUniformLoad',
  arity: 1,
  normalImpl: 'workgroupUniformLoad is not supported outside of CODEGEN mode.',
  signature: (value) => {
    const inner = derefType(value);
    return {
      argTypes: [value],
      returnType: typeof inner === 'object' && inner[0] === ir.atomicKind ? inner[1] : inner,
    };
  },
  codegenImpl: pointerBuiltin('workgroupUniformLoad'),
  sideEffects: true,
});

const atomicNormalError = 'Atomic operations are not supported outside of CODEGEN mode.';

const unwrapAtomic = (a: ir.TypeNode) => {
  const inner = derefType(a);
  if (typeof inner !== 'object' || inner[0] !== ir.atomicKind) {
    throw new Error(`Invalid atomic type: ${safeStringify(a)}`);
  }
  return inner[1];
};

const unwrapScalarAtomic = (a: ir.TypeNode) => {
  const inner = unwrapAtomic(a);
  if (typeof inner === 'object') {
    throw new Error('atomic<vec2u> only supports std.atomicStoreMin and std.atomicStoreMax');
  }
  return inner;
};

export const atomicLoad = /* @__PURE__ */ dualImpl<<T extends AnyAtomic>(a: T) => number>({
  name: 'atomicLoad',
  arity: 1,
  normalImpl: atomicNormalError,
  signature: (a) => ({ argTypes: [a], returnType: unwrapScalarAtomic(a) }),
  codegenImpl: pointerBuiltin('atomicLoad'),
  sideEffects: true,
});

const atomicActionSignature = (a: ir.TypeNode): Signature => ({
  argTypes: [a, unwrapScalarAtomic(a)],
  returnType: ir.voidType,
});

const atomicOpSignature = (a: ir.TypeNode) => {
  const paramType = unwrapScalarAtomic(a);
  return {
    argTypes: [a, paramType],
    returnType: paramType,
  };
};

export const atomicStore = /* @__PURE__ */ dualImpl<
  <T extends AnyAtomic>(a: T, value: number) => void
>({
  name: 'atomicStore',
  arity: 2,
  normalImpl: atomicNormalError,
  signature: atomicActionSignature,
  codegenImpl: pointerBuiltin('atomicStore'),
  sideEffects: true,
});

/*#__NO_SIDE_EFFECTS__*/
function atomicOp(name: string) {
  return dualImpl<<T extends AnyAtomic>(a: T, value: number) => number>({
    name,
    arity: 2,
    normalImpl: atomicNormalError,
    signature: atomicOpSignature,
    codegenImpl: pointerBuiltin(name),
    sideEffects: true,
  });
}

export const atomicAdd = /* @__PURE__ */ atomicOp('atomicAdd');
export const atomicSub = /* @__PURE__ */ atomicOp('atomicSub');
export const atomicMax = /* @__PURE__ */ atomicOp('atomicMax');
export const atomicMin = /* @__PURE__ */ atomicOp('atomicMin');
export const atomicAnd = /* @__PURE__ */ atomicOp('atomicAnd');
export const atomicOr = /* @__PURE__ */ atomicOp('atomicOr');
export const atomicXor = /* @__PURE__ */ atomicOp('atomicXor');
export const atomicExchange = /* @__PURE__ */ atomicOp('atomicExchange');

export const AtomicCompareExchangeResults = {
  i32: abstruct('__atomic_compare_exchange_result<i32>', { old_value: i32, exchanged: bool }),
  u32: abstruct('__atomic_compare_exchange_result<u32>', { old_value: u32, exchanged: bool }),
} as const;

type AtomicCompareExchangeResult = {
  old_value: number;
  exchanged: boolean;
};

export const atomicCompareExchangeWeak = /* @__PURE__ */ dualImpl<
  <T extends AnyAtomic>(a: T, compare: number, value: number) => AtomicCompareExchangeResult
>({
  name: 'atomicCompareExchangeWeak',
  arity: 3,
  normalImpl: atomicNormalError,
  signature: (a) => {
    const inner = unwrapScalarAtomic(a);
    return {
      argTypes: [a, inner, inner],
      returnType: ir.nodeOf(
        AtomicCompareExchangeResults[inner === ir.u32 ? 'u32' : 'i32'],
      ) as ir.IntrinsicTypeNode,
    };
  },
  codegenImpl: pointerBuiltin('atomicCompareExchangeWeak'),
  sideEffects: true,
});

const atomicStoreMinMaxSignature = (a: ir.TypeNode): Signature => {
  const inner = unwrapAtomic(a);
  if (typeof inner !== 'object') {
    throw new Error('std.atomicStoreMin and std.atomicStoreMax require an atomic<vec2u>');
  }
  return { argTypes: [a, inner], returnType: ir.voidType };
};

/*#__NO_SIDE_EFFECTS__*/
function atomicStoreMinMax(name: string) {
  return dualImpl<(a: atomicVec2u, value: v2u) => void>({
    name,
    arity: 2,
    normalImpl: atomicNormalError,
    signature: atomicStoreMinMaxSignature,
    codegenImpl: pointerBuiltin(name),
    sideEffects: true,
  });
}

/**
 * Atomically stores the minimum of the current and given value, comparing them as unsigned
 * 64-bit integers, with the low 32 bits in component 0 and the high 32 bits in component 1.
 *
 * Requires the 'atomic-vec2u-min-max' feature.
 */
export const atomicStoreMin = /* @__PURE__ */ atomicStoreMinMax('atomicStoreMin');

/**
 * Atomically stores the maximum of the current and given value, comparing them as unsigned
 * 64-bit integers, with the low 32 bits in component 0 and the high 32 bits in component 1.
 *
 * Requires the 'atomic-vec2u-min-max' feature.
 */
export const atomicStoreMax = /* @__PURE__ */ atomicStoreMinMax('atomicStoreMax');
