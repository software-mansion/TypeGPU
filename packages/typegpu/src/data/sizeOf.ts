import { comptime } from '../core/function/comptime.ts';
import { isWgslBuffer } from './buffer.ts';
import { undecorate, type AnyData } from './dataTypes.ts';
import { isWgslArray, isWgslStruct, type BaseData } from './wgslTypes.ts';
import { getLayoutInfo } from './schemaMemoryLayout.ts';

export function sizeOf(schema: BaseData): number {
  return getLayoutInfo(schema, 'size');
}

/**
 * Assumes that the provided schema is valid.
 */
export function isRuntimeSized(schema: BaseData): boolean {
  const inner = undecorate(schema);
  if (isWgslArray(inner)) {
    return inner.elementCount === 0;
  }
  if (isWgslBuffer(inner)) {
    return inner.byteSize === 0;
  }
  if (isWgslStruct(inner)) {
    const last = Object.values(inner.propTypes).at(-1);
    return last !== undefined && isRuntimeSized(last);
  }
  return false;
}

/**
 * Returns the size (in bytes) of data represented by the `schema`.
 */
export const PUBLIC_sizeOf = /* @__PURE__ */ comptime((schema: AnyData): number => sizeOf(schema));
