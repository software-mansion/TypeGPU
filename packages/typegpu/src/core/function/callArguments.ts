import type { Snippet } from '../../data/snippet.ts';
import { type BaseData, isPtr } from '../../data/wgslTypes.ts';
import { asComptime } from '../../types.ts';

/**
 * The types of the arguments as the signature sees them, with implicit pointers dereferenced.
 */
export function argDataTypes(args: readonly Snippet[]): BaseData[] {
  // oxlint-disable-next-line unicorn/no-new-array -- exact length up front, push over-allocates
  const types = new Array<BaseData>(args.length);
  for (let i = 0; i < args.length; i++) {
    const dataType = (args[i] as Snippet).dataType as BaseData;
    types[i] = isPtr(dataType) && dataType.implicit ? dataType.inner : dataType;
  }
  return types;
}

/**
 * @returns the comptime-known values of all the arguments, or `undefined` if any isn't known.
 */
export function comptimeValues(args: readonly Snippet[]): unknown[] | undefined {
  // oxlint-disable-next-line unicorn/no-new-array -- exact length up front, push over-allocates
  const values = new Array<unknown>(args.length);
  for (let i = 0; i < args.length; i++) {
    const known = asComptime(args[i] as Snippet);
    if (known === undefined) {
      return undefined;
    }
    values[i] = known.value;
  }
  return values;
}

export function anySideEffects(args: readonly Snippet[]): boolean {
  for (const arg of args) {
    if (arg.possibleSideEffects) {
      return true;
    }
  }
  return false;
}
