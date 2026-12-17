import { builtin } from '../core/function/dualImpl.ts';
import { voidType } from '../wgsir/index.ts';

export const discard = /* @__PURE__ */ builtin<() => never>(
  'discard',
  { argTypes: [], returnType: voidType },
  '`discard` relies on GPU resources and cannot be executed outside of a draw call',
  0,
  true,
);
