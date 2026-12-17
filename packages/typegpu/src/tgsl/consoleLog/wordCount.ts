import { undecorate } from '../../data/dataTypes.ts';
import { sizeOf } from '../../data/sizeOf.ts';
import { isWgslArray, isWgslStruct, type BaseData } from '../../data/wgslTypes.ts';

/** Serializers concatenate members without alignment gaps. Each leaf writes whole u32s. */
export function wordCount(schema: BaseData): number {
  const type = undecorate(schema);
  if (isWgslArray(type)) {
    if (!type.elementCount) throw new Error('Cannot serialize a runtime-sized array.');
    return type.elementCount * wordCount(type.elementType);
  }
  if (isWgslStruct(type)) {
    return Object.values(type.propTypes).reduce((sum, field) => sum + wordCount(field), 0);
  }
  return Math.ceil(sizeOf(type) / 4);
}
