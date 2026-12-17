import { lowerArrayLength, sizeOfPointedToArray } from '../tgsl/stdLowering.ts';
import { dualImpl } from '../core/function/dualImpl.ts';
import { abstractInt, u32 } from '../data/numeric.ts';
import { ptrFn } from '../data/ptr.ts';
import { type _ref as ref, isRef } from '../data/ref.ts';
import { isPtr, type StorableData } from '../data/wgslTypes.ts';

export const arrayLength = dualImpl({
  name: 'arrayLength',
  signature: (arg) => {
    const ptrArg = isPtr(arg) ? arg : ptrFn(arg as StorableData);
    return {
      argTypes: [ptrArg],
      returnType: sizeOfPointedToArray(ptrArg) > 0 ? abstractInt : u32,
    };
  },
  normalImpl: (a: unknown[] | ref<unknown[]>) => (isRef(a) ? a.$.length : a.length),
  codegenImpl: lowerArrayLength,
  sideEffects: false,
});
