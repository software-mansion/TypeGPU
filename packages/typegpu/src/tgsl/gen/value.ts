import type * as ir from '../../wgsir/index.ts';

/**
 * A JavaScript value that is not shader code, held while a shader is generated: a captured
 * object, a schema, a function, a slot, a resource, a vector or struct instance known at
 * generation time, a string, `undefined`.
 *
 * Numbers and booleans known at generation time are literal nodes, not boxes. Their value is
 * readable at index 2, so folding needs no box for scalars.
 */
export class Box<T = unknown> {
  readonly value: T;

  constructor(value: T) {
    this.value = value;
  }
}

/**
 * What generating an expression returns: an IR expression node (its type is at index 1), or a
 * box. Tell them apart with `instanceof Box` (`isBox`), never by shape: a JavaScript array can
 * look like a tuple, and a bare number can look like a kind.
 */
export type Value = ir.ExprNode | Box;

export function isBox(value: Value): value is Box {
  return value instanceof Box;
}

export function box<T>(value: T): Box<T> {
  return new Box(value);
}

export const undefinedBox: Box<undefined> = new Box(undefined);

/**
 * The work packages that port the rest of the generator. Every path that isn't ported yet throws
 * `NotPortedError` naming its package (see `docs/ir-generation.md` and `WORKPACKAGES.md` in the
 * run's report folder).
 */
export type WorkPackage =
  | 'gen-expr'
  | 'gen-stmt'
  | 'gen-fn'
  | 'gen-raw'
  | 'resources'
  | 'resolution'
  | 'std'
  | 'gl'
  | 'packages';

export class NotPortedError extends Error {
  readonly workPackage: WorkPackage;

  constructor(workPackage: WorkPackage, what: string) {
    super(`Not ported to the IR yet [${workPackage}]: ${what}`);
    this.workPackage = workPackage;
    this.name = 'NotPortedError';
  }
}

export function notPorted(workPackage: WorkPackage, what: string): never {
  throw new NotPortedError(workPackage, what);
}
