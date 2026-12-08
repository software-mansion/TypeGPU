import { setName } from '../shared/meta.ts';
import { INTERNAL_createStruct } from './struct.ts';
import type { AnyWgslData, BaseData, WgslStruct } from './wgslTypes.ts';
import { isVec, isWgslArray, isWgslData, isWgslStruct } from './wgslTypes.ts';

/**
 * Every schema that ever took part in an adhoc struct gets a unique, never reused id.
 * Since this is a WeakMap, it does not keep the schemas alive.
 */
const schemaIds = new WeakMap<object, number>();
let nextSchemaId = 0;

function idOf(schema: BaseData): number {
  let id = schemaIds.get(schema);
  if (id === undefined) {
    id = nextSchemaId++;
    schemaIds.set(schema, id);
  }
  return id;
}

/**
 * Structural key -> weakly held struct.
 *
 * The struct holds strong references to its property schemas, so as long as the struct is
 * alive, the ids that make up its key are valid. Entries whose struct got collected are swept
 * lazily, every time the cache doubles in size since the last sweep. This keeps the number of
 * entries within 2x the number of live adhoc structs, with amortized O(1) cost per insertion,
 * and without relying on `FinalizationRegistry` (which is not available in every runtime we
 * target, e.g. Hermes).
 */
const cache = new Map<string, Ref<WgslStruct>>();
let sweepThreshold = 64;

type Ref<T> = { deref(): T | undefined };

const makeRef: <T extends object>(value: T) => Ref<T> =
  typeof WeakRef === 'function'
    ? (value) => new WeakRef(value)
    : // Without WeakRefs, we cannot release structs. Shapes come from shader code, so in practice
      // the number of distinct shapes is bounded by the amount of code that gets resolved.
      (value) => ({ deref: () => value });

function sweep() {
  for (const [key, ref] of cache) {
    if (ref.deref() === undefined) {
      cache.delete(key);
    }
  }
  sweepThreshold = Math.max(64, cache.size * 2);
}

function keyOf(props: Record<string, BaseData>): string {
  // Property names cannot contain ':' or ',' (validated when creating the struct),
  // and order matters, as it determines the memory layout.
  return Object.entries(props)
    .map(([key, schema]) => `${key}:${idOf(schema)}`)
    .join(',');
}

/**
 * Returns a struct schema matching the given shape. Two calls with the same property names
 * (in the same order) and the same property schemas (by identity) return the same struct,
 * as long as the first one is still reachable.
 *
 * The `nameHint` is only used when a new struct gets created, so the struct is named
 * after the place it's first used in.
 *
 * Unlike `d.struct`, the returned schema is shared, so it should never be mutated (e.g. renamed)
 * by user code. This is why the cache is not used for user-defined structs: WGSL structs are
 * nominal, and two `d.struct` calls are expected to produce two distinct types.
 */
export function adhocStruct<TProps extends Record<string, BaseData>>(
  props: TProps,
  nameHint?: string,
): WgslStruct<TProps> {
  const key = keyOf(props);
  const cached = cache.get(key)?.deref();
  if (cached) {
    return cached as WgslStruct<TProps>;
  }

  const created = INTERNAL_createStruct(props, false);
  // Named after the place it's first used in, since the struct is shared from then on.
  setName(created, (nameHint && toPascalCase(nameHint)) || 'AdhocStruct');
  if (cache.size >= sweepThreshold) {
    sweep();
  }
  cache.set(key, makeRef(created));
  return created;
}

/**
 * @internal Only for testing purposes.
 */
export function INTERNAL_adhocStructCacheSize(): number {
  sweep();
  return cache.size;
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
