import type { ExprNode } from '../wgsir/index.ts';
import { unaryIdentitySignature } from './signatures.ts';
import { copyOf } from '../tgsl/gen/construct.ts';
import { dualImpl } from '../core/function/dualImpl.ts';
import { isMatInstance, isVecInstance, WORKAROUND_getSchema } from '../data/wgslTypes.ts';

export function cpuCopy<T>(e: T): T {
  if (isVecInstance(e) || isMatInstance(e)) {
    const schema = WORKAROUND_getSchema(e);
    return schema(e as never) as T;
  }

  if (Array.isArray(e)) {
    return e.map(cpuCopy) as T;
  }

  if (typeof e === 'object' && e !== null) {
    return Object.fromEntries(Object.entries(e).map(([key, value]) => [key, cpuCopy(value)])) as T;
  }

  return e;
}

export const copy = /* @__PURE__ */ dualImpl({
  name: 'copy',
  arity: 1,
  signature: unaryIdentitySignature,
  normalImpl: cpuCopy,
  codegenImpl: (ctx, args) => copyOf(ctx, args[0] as ExprNode),
  sideEffects: false,
});
