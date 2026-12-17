import { notPorted } from './gen/value.ts';

export { isValidSwizzle } from '../wgsir/typing.ts';

/** @deprecated A swizzle is a `swizzleKind` node (single components included). */
export class Swizzle {
  constructor(..._args: unknown[]) {
    notPorted('gen-expr', 'Swizzle (swizzles are swizzle nodes)');
  }
}
