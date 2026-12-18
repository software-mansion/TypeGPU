import { DEV } from '../../shared/env.ts';
import type * as tinyest from 'tinyest';
import * as ir from '../../wgsir/index.ts';
import { WgslTypeError } from '../../errors.ts';
import { typeName } from './typeName.ts';

// Check before rounding or integer conversion can hide a non-finite result.
// The printed double must itself fit the destination, even if it rounds down.
export function checkNumber(value: number, type: ir.TypeNode): void {
  if (!Number.isFinite(value)) {
    throw new WgslTypeError(
      `Value '${value}' (${typeName(type)}) cannot be resolved due to WGSL's Finite Math Assumption${DEV ? ' (see: https://www.w3.org/TR/WGSL/#finite-math-assumption). This value might be a result of a comptime-evaluated operation.' : '.'}`,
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

// Sources of generated expressions, only for error messages, so only in development. Callers
// guard each use with `DEV`, so that a production bundle drops all of it.

/**
 * The source of call arguments, for error messages: a conversion inside a callee only sees the
 * generated node. Only expressions are recorded, never declarations, which are shared.
 */
const sources = /* @__PURE__ */ new WeakMap<ir.ExprNode, tinyest.Expression>();

/**
 * The arguments of the GPU callable being called and their sources. Unlike `sources` it also
 * spells shared nodes (a declaration passed as an argument) as written, because it only lives
 * while the callee runs, and only for the calling function's scope.
 */
let call:
  | { scope: unknown; args: readonly Value[]; sources: readonly tinyest.Expression[] }
  | undefined;

/** Records that `value` was generated from `source`, so `describe` can spell it as written */
export function noteSource(value: Value, source: tinyest.Expression): void {
  if (!isBox(value) && !ir.isValueDecl(value)) {
    sources.set(value, source);
  }
}

/** Runs `run` (a GPU callable's implementation) with its arguments' sources known */
export function withCallSources<T>(
  scope: unknown,
  args: readonly Value[],
  argSources: readonly tinyest.Expression[],
  run: () => T,
): T {
  const outer = call;
  call = { scope, args, sources: argSources };
  try {
    return run();
  } finally {
    call = outer;
  }
}

/** How `value` was written in `scope`, when known */
export function sourceOf(scope: unknown, value: Value): tinyest.Expression | undefined {
  const arg = call && call.scope === scope ? call.args.indexOf(value) : -1;
  return (
    (arg >= 0 ? call?.sources[arg] : undefined) ?? (isBox(value) ? undefined : sources.get(value))
  );
}
