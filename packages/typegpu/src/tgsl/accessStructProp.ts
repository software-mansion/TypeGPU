import { notPorted } from './gen/value.ts';

/** @deprecated Member access is `accessProp` on values (`tgsl/accessProp.ts`). */
export function accessStructProp(..._args: unknown[]): never {
  return notPorted('gen-expr', 'accessStructProp (use accessProp)');
}
