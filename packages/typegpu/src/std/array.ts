import { lowerArrayLength } from '../tgsl/stdLowering.ts';
import { dualImpl } from '../core/function/dualImpl.ts';
import { arrayLengthType, derefType, isArray } from '../wgsir/typing.ts';
import { type _ref as ref, isRef } from '../data/ref.ts';

export const arrayLength = /* @__PURE__ */ dualImpl({
  name: 'arrayLength',
  arity: 1,
  signature: (arg) => {
    const array = derefType(arg);
    if (!isArray(array)) throw new Error('arrayLength expects an array or a pointer to an array.');
    return { argTypes: [arg], returnType: arrayLengthType(array) };
  },
  normalImpl: (a: unknown[] | ref<unknown[]>) => (isRef(a) ? a.$.length : a.length),
  codegenImpl: lowerArrayLength,
  sideEffects: false,
});
