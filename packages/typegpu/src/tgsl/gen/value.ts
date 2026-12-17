import * as ir from '../../wgsir/index.ts';
import { WgslTypeError } from '../../errors.ts';
import { typeName } from './typeName.ts';

// Check before rounding or integer conversion can hide a non-finite result.
// The printed double must itself fit the destination, even if it rounds down.
export function checkNumber(value: number, type: ir.TypeNode): void {
  if (!Number.isFinite(value)) {
    throw new WgslTypeError(
      `Value '${value}' (${typeName(type)}) cannot be resolved due to WGSL's Finite Math Assumption (see: https://www.w3.org/TR/WGSL/#finite-math-assumption). This value might be a result of a comptime-evaluated operation.`,
    );
  }
  if (
    Math.abs(value) > (type === ir.f16 ? 65504 : type === ir.f32 ? 3.4028234663852886e38 : Infinity)
  ) {
    throw new WgslTypeError(`${value} is out of range for ${typeName(type)}`);
  }
}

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
