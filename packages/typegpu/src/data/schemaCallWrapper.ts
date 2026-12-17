import { $cast } from '../shared/symbols.ts';
import { hasCast } from '../types.ts';
import type { BaseData } from './wgslTypes.ts';

/**
 * A wrapper for `schema(item)` or `schema()` call on JS side.
 * If the schema is a pointer, returns the value pointed to without copying.
 * If the schema is a TgpuVertexFormatData, calls the corresponding constructible schema instead.
 * If the schema is not callable, throws an error.
 * Otherwise, returns `schema(item)` or `schema()`.
 */
export function schemaCallWrapper<T>(schema: BaseData, item?: T): T {
  const callSchema = schema as unknown as (item?: T) => T;

  if (hasCast(callSchema)) {
    return callSchema[$cast](item) as T;
  }

  if (typeof callSchema !== 'function') {
    // Not callable
    return item as T;
  }

  return item === undefined ? callSchema() : callSchema(item);
}
