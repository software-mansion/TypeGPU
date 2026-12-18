import { isPackedData, vertexIO } from './vertexFormatData.ts';
import { roundUp } from '../mathUtils.ts';
import { alignmentOf, customAlignmentOf } from './alignmentOf.ts';
import type { Disarray, Unstruct } from './dataTypes.ts';
import { getCustomSize, isDisarray, isLooseDecorated, isUnstruct } from './dataTypes.ts';
import type { BaseData, WgslArray, WgslStruct, WgslTypeLiteral } from './wgslTypes.ts';
import { isAtomic, isDecorated, isWgslArray, isWgslStruct } from './wgslTypes.ts';
import { isWgslBuffer } from './buffer.ts';

const knownSizesMap: Record<string, number> = {
  bool: 4,
  f32: 4,
  f16: 2,
  i32: 4,
  u32: 4,
  u16: 2,
  vec2f: 8,
  vec2h: 4,
  vec2i: 8,
  vec2u: 8,
  'vec2<bool>': 8,
  vec3f: 12,
  vec3h: 6,
  vec3i: 12,
  vec3u: 12,
  'vec3<bool>': 12,
  vec4f: 16,
  vec4h: 8,
  vec4i: 16,
  vec4u: 16,
  'vec4<bool>': 16,
  mat2x2f: 16,
  mat3x3f: 48,
  mat4x4f: 64,
} satisfies Partial<Record<WgslTypeLiteral, number>>;

interface SchemaMemoryLayout {
  isContiguous: boolean;
  size: number;
  longestContiguousPrefix: number;
}

function structLayout(data: WgslStruct | Unstruct): SchemaMemoryLayout {
  const loose = isUnstruct(data);
  const align = loose ? customAlignmentOf : alignmentOf;
  let size = 0;
  let longestContiguousPrefix = 0;
  let isContiguous = true;

  for (const property of Object.values(data.propTypes)) {
    const offset = roundUp(size, align(property));
    const layout = getMemoryLayout(property);
    // The first gap ends the prefix, including a gap inside a nested member.
    if (isContiguous && offset === size) {
      longestContiguousPrefix += layout.longestContiguousPrefix;
      isContiguous = layout.isContiguous;
    } else {
      isContiguous = false;
    }
    size = offset + layout.size;
  }

  if (!loose) {
    const padded = roundUp(size, alignmentOf(data));
    isContiguous &&= padded === size;
    size = padded;
  }
  return { size, isContiguous, longestContiguousPrefix };
}

function arrayLayout(data: WgslArray | Disarray): SchemaMemoryLayout {
  const element = getMemoryLayout(data.elementType);
  const stride = strideOf(data);
  const hasPadding = stride > element.size;
  const isContiguous = element.isContiguous && !hasPadding;
  const size =
    data.type === 'array' && data.elementCount === 0 ? Number.NaN : data.elementCount * stride;
  return {
    size,
    isContiguous,
    longestContiguousPrefix: isContiguous ? size : element.longestContiguousPrefix,
  };
}

function getMemoryLayout(data: BaseData): SchemaMemoryLayout {
  let layout = cachedLayouts.get(data);

  if (layout === undefined) {
    layout = computeMemoryLayout(data);
    cachedLayouts.set(data, layout);
  }

  return layout;
}

function computeMemoryLayout(data: BaseData): SchemaMemoryLayout {
  const knownSize =
    knownSizesMap[data.type] ?? (isPackedData(data) ? vertexIO(data).byteSize : undefined);

  if (knownSize !== undefined) {
    return {
      isContiguous: data.type !== 'mat3x3f',
      size: knownSize,
      longestContiguousPrefix: data.type === 'mat3x3f' ? 12 : knownSize,
    };
  }

  if (isWgslStruct(data) || isUnstruct(data)) {
    return structLayout(data);
  }

  if (isWgslArray(data) || isDisarray(data)) {
    return arrayLayout(data);
  }

  if (isAtomic(data)) {
    return getMemoryLayout(data.inner);
  }

  if (isWgslBuffer(data)) {
    const size = data.byteSize === 0 ? Number.NaN : data.byteSize;
    return { size, isContiguous: true, longestContiguousPrefix: size };
  }

  if (isDecorated(data) || isLooseDecorated(data)) {
    const size = getCustomSize(data);
    const undecoratedLayout = getMemoryLayout(data.inner);

    if (size) {
      const isContiguous = size === undecoratedLayout.size && undecoratedLayout.isContiguous;

      return {
        isContiguous,
        size,
        longestContiguousPrefix: undecoratedLayout.longestContiguousPrefix,
      };
    }
    return undecoratedLayout;
  }

  throw new Error(`Cannot determine memory layout of data: ${data}`);
}

/**
 * Since memory layout can be inferred from data types, they are not stored on them.
 * Instead, this weak map acts as an extended property of those data types.
 */
const cachedLayouts = new WeakMap<BaseData, SchemaMemoryLayout>();

/**
 * Returns the distance (in bytes) between the starts of consecutive elements of an array.
 */
export function strideOf(schema: WgslArray | Disarray): number {
  return roundUp(getMemoryLayout(schema.elementType).size, alignmentOf(schema));
}

export function getLayoutInfo<T extends keyof SchemaMemoryLayout>(
  schema: BaseData,
  key: T,
): SchemaMemoryLayout[T] {
  return getMemoryLayout(schema)[key];
}
