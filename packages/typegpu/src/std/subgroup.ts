import { builtin } from '../core/function/dualImpl.ts';
import { unaryIdentitySignature } from './signatures.ts';
import { bool, i32, u32 } from '../data/numeric.ts';
import { vec4u } from '../data/vector.ts';
import type {
  AnyIntegerVecInstance,
  AnyNumericVecInstance,
  BaseData,
  v4u,
} from '../data/wgslTypes.ts';
import { unify } from '../tgsl/conversion.ts';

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
function subgroup<T extends IdentityNumOrVec | IdentityIntNumOrVec = IdentityNumOrVec>(
  name: string,
) {
  return builtin<T>(name, unaryIdentitySignature, errorMessage);
}

/*#__NO_SIDE_EFFECTS__*/
function indexedSubgroup<T extends IdentityNumOrVecWithIdx>(name: string, unsigned = false) {
  return builtin<T>(
    name,
    (value: BaseData, index: BaseData) => {
      const id = unify([index], unsigned ? [u32] : [i32, u32]);
      if (!id) {
        throw new Error(
          `${name}'s second argument has to be compatible with ${unsigned ? 'u32' : 'i32 or u32'}. Got: ${index.type}`,
        );
      }
      return { argTypes: [value, id[0]], returnType: value };
    },
    errorMessage,
  );
}

export const subgroupAdd = subgroup('subgroupAdd');
export const subgroupExclusiveAdd = subgroup('subgroupExclusiveAdd');
export const subgroupInclusiveAdd = subgroup('subgroupInclusiveAdd');
export const subgroupAll = builtin<(e: boolean) => boolean>(
  'subgroupAll',
  { argTypes: [bool], returnType: bool },
  errorMessage,
);
export const subgroupAnd = subgroup<IdentityIntNumOrVec>('subgroupAnd');
export const subgroupAny = builtin<(e: boolean) => boolean>(
  'subgroupAny',
  { argTypes: [bool], returnType: bool },
  errorMessage,
);
export const subgroupBallot = builtin<(e: boolean) => v4u>(
  'subgroupBallot',
  { argTypes: [bool], returnType: vec4u },
  errorMessage,
);
export const subgroupBroadcast = indexedSubgroup<IdentityNumOrVecWithIdx>('subgroupBroadcast');
export const subgroupBroadcastFirst = subgroup('subgroupBroadcastFirst');
export const subgroupElect = builtin<() => boolean>(
  'subgroupElect',
  { argTypes: [], returnType: bool },
  errorMessage,
);
export const subgroupMax = subgroup('subgroupMax');
export const subgroupMin = subgroup('subgroupMin');
export const subgroupMul = subgroup('subgroupMul');
export const subgroupExclusiveMul = subgroup('subgroupExclusiveMul');
export const subgroupInclusiveMul = subgroup('subgroupInclusiveMul');
export const subgroupOr = subgroup<IdentityIntNumOrVec>('subgroupOr');
export const subgroupShuffle = indexedSubgroup<IdentityNumOrVecWithIdx>('subgroupShuffle');
export const subgroupShuffleDown = indexedSubgroup<IdentityNumOrVecWithDelta>(
  'subgroupShuffleDown',
  true,
);
export const subgroupShuffleUp = indexedSubgroup<IdentityNumOrVecWithDelta>(
  'subgroupShuffleUp',
  true,
);
export const subgroupShuffleXor = indexedSubgroup<IdentityNumOrVecWithMask>(
  'subgroupShuffleXor',
  true,
);
export const subgroupXor = subgroup<IdentityIntNumOrVec>('subgroupXor');
export const quadBroadcast = indexedSubgroup<IdentityNumOrVecWithIdx>('quadBroadcast');
export const quadSwapDiagonal = subgroup('quadSwapDiagonal');
export const quadSwapX = subgroup('quadSwapX');
export const quadSwapY = subgroup('quadSwapY');
