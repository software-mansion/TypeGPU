import { builtin } from '../core/function/dualImpl.ts';
import { unaryIdentitySignature } from './signatures.ts';
import { bool, i32, u32 } from '../wgsir/index.ts';
import { vecOf } from '../wgsir/typeNodes.ts';
import type { AnyIntegerVecInstance, AnyNumericVecInstance, v4u } from '../data/wgslTypes.ts';
import { bestConversion } from '../wgsir/typing.ts';

interface IdentityNumOrVec {
  (e: number): number;
  <T extends AnyNumericVecInstance>(e: T): T;
}

interface IdentityIntNumOrVec {
  (e: number): number;
  <T extends AnyIntegerVecInstance>(e: T): T;
}

interface IdentityNumOrVecWithIdx {
  (e: number, index: number): number;
  <T extends AnyNumericVecInstance>(e: T, index: number): T;
}

interface IdentityNumOrVecWithDelta {
  (e: number, delta: number): number;
  <T extends AnyNumericVecInstance>(e: T, delta: number): T;
}

interface IdentityNumOrVecWithMask {
  (e: number, mask: number): number;
  <T extends AnyNumericVecInstance>(e: T, mask: number): T;
}

const errorMessage = 'Subgroup operations can only be used in the GPU context.';

/*#__NO_SIDE_EFFECTS__*/
function subgroup<T extends IdentityIntNumOrVec = IdentityNumOrVec>(name: string) {
  return builtin<T>(name, unaryIdentitySignature, errorMessage);
}

/*#__NO_SIDE_EFFECTS__*/
function indexedSubgroup<T extends IdentityNumOrVecWithIdx>(name: string, unsigned = false) {
  return builtin<T>(
    name,
    (value, index) => {
      const id = bestConversion([index], unsigned ? [u32] : [i32, u32]);
      if (!id) {
        throw new Error(
          `${name}'s second argument has to be compatible with ${unsigned ? 'u32' : 'i32 or u32'}. Got: ${index}`,
        );
      }
      return { argTypes: [value, id.targetType], returnType: value };
    },
    errorMessage,
    2,
  );
}

export const subgroupAdd = /* @__PURE__ */ subgroup('subgroupAdd');
export const subgroupExclusiveAdd = /* @__PURE__ */ subgroup('subgroupExclusiveAdd');
export const subgroupInclusiveAdd = /* @__PURE__ */ subgroup('subgroupInclusiveAdd');
export const subgroupAll = /* @__PURE__ */ builtin<(e: boolean) => boolean>(
  'subgroupAll',
  { argTypes: [bool], returnType: bool },
  errorMessage,
);
export const subgroupAnd = /* @__PURE__ */ subgroup<IdentityIntNumOrVec>('subgroupAnd');
export const subgroupAny = /* @__PURE__ */ builtin<(e: boolean) => boolean>(
  'subgroupAny',
  { argTypes: [bool], returnType: bool },
  errorMessage,
);
export const subgroupBallot = /* @__PURE__ */ builtin<(e: boolean) => v4u>(
  'subgroupBallot',
  { argTypes: [bool], returnType: /* @__PURE__ */ vecOf(4, u32) },
  errorMessage,
);
export const subgroupBroadcast =
  /* @__PURE__ */ indexedSubgroup<IdentityNumOrVecWithIdx>('subgroupBroadcast');
export const subgroupBroadcastFirst = /* @__PURE__ */ subgroup('subgroupBroadcastFirst');
export const subgroupElect = /* @__PURE__ */ builtin<() => boolean>(
  'subgroupElect',
  { argTypes: [], returnType: bool },
  errorMessage,
);
export const subgroupMax = /* @__PURE__ */ subgroup('subgroupMax');
export const subgroupMin = /* @__PURE__ */ subgroup('subgroupMin');
export const subgroupMul = /* @__PURE__ */ subgroup('subgroupMul');
export const subgroupExclusiveMul = /* @__PURE__ */ subgroup('subgroupExclusiveMul');
export const subgroupInclusiveMul = /* @__PURE__ */ subgroup('subgroupInclusiveMul');
export const subgroupOr = /* @__PURE__ */ subgroup<IdentityIntNumOrVec>('subgroupOr');
export const subgroupShuffle =
  /* @__PURE__ */ indexedSubgroup<IdentityNumOrVecWithIdx>('subgroupShuffle');
export const subgroupShuffleDown = /* @__PURE__ */ indexedSubgroup<IdentityNumOrVecWithDelta>(
  'subgroupShuffleDown',
  true,
);
export const subgroupShuffleUp = /* @__PURE__ */ indexedSubgroup<IdentityNumOrVecWithDelta>(
  'subgroupShuffleUp',
  true,
);
export const subgroupShuffleXor = /* @__PURE__ */ indexedSubgroup<IdentityNumOrVecWithMask>(
  'subgroupShuffleXor',
  true,
);
export const subgroupXor = /* @__PURE__ */ subgroup<IdentityIntNumOrVec>('subgroupXor');
export const quadBroadcast =
  /* @__PURE__ */ indexedSubgroup<IdentityNumOrVecWithIdx>('quadBroadcast');
export const quadSwapDiagonal = /* @__PURE__ */ subgroup('quadSwapDiagonal');
export const quadSwapX = /* @__PURE__ */ subgroup('quadSwapX');
export const quadSwapY = /* @__PURE__ */ subgroup('quadSwapY');
