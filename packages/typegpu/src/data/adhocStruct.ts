import { setName } from '../shared/meta.ts';
import { INTERNAL_createStruct } from './struct.ts';
import type { AnyWgslData, BaseData, WgslStruct } from './wgslTypes.ts';
import { isVec, isWgslArray, isWgslData, isWgslStruct } from './wgslTypes.ts';

/**
 * Remembers adhoc structs created during resolution, so that object literals of the same
 * shape (same property names, in the same order, with the same property schemas by identity)
 * share a single struct. That is required, because WGSL structs are nominal, e.g. two returns
 * of the same shape need to have the same type.
 *
 * Lives on the namespace, next to the shellless function variants that can be specialized by
 * these structs. Adhoc structs never escape shader code, so there is no need to remember them
 * across resolutions, and they are released along with the namespace.
 *
 * Unlike `d.struct`, the returned schemas are shared, so they should never be mutated (e.g. renamed)
 * by user code. This is why user-defined structs are not deduplicated: two `d.struct` calls are
 * expected to produce two distinct types.
 */
export class AdhocStructRepository {
  readonly #structs: WgslStruct[] = [];

  /**
   * Returns a struct schema matching the given shape. The `nameHint` is only used when a new
   * struct gets created, so the struct is named after the place it's first used in.
   */
  get<TProps extends Record<string, BaseData>>(
    props: TProps,
    nameHint?: string,
  ): WgslStruct<TProps> {
    const entries = Object.entries(props);
    const existing = this.#structs.find((struct) => {
      const keys = Object.keys(struct.propTypes);
      return (
        keys.length === entries.length &&
        entries.every(([key, schema], i) => keys[i] === key && struct.propTypes[key] === schema)
      );
    });
    if (existing) {
      return existing as WgslStruct<TProps>;
    }

    const created = INTERNAL_createStruct(props, false);
    setName(created, (nameHint && toPascalCase(nameHint)) || 'AdhocStruct');
    this.#structs.push(created);
    return created;
  }
}

const scalarTypes = ['f32', 'f16', 'i32', 'u32', 'bool'];

/**
 * Whether a (concrete) data type can be a member of an adhoc struct.
 * Mirrors WGSL's rules for function-scope struct members: scalars, vectors,
 * matrices, fixed-size arrays and other structs.
 */
export function isAdhocStructMember(dataType: unknown): dataType is AnyWgslData {
  if (!isWgslData(dataType)) {
    return false;
  }
  return (
    scalarTypes.includes(dataType.type) ||
    isVec(dataType) ||
    dataType.type.startsWith('mat') ||
    (isWgslArray(dataType) && dataType.elementCount > 0) ||
    isWgslStruct(dataType)
  );
}

function toPascalCase(name: string): string {
  return name
    .split(/[_$]+/)
    .filter((part) => part.length > 0)
    .map((part) => part[0]?.toUpperCase() + part.slice(1))
    .join('');
}
