import { DEV } from '../shared/env.ts';
/**
 * WGSL layout for buffer views and IR consumers. CPU layout stays on schemas,
 * since loose schemas can have a different packed layout.
 */
import {
  alignKind,
  arrayKind,
  atomicKind,
  bool,
  bufferKind,
  f16,
  f32,
  intrinsicTypeKind,
  sizeKind,
  structKind,
  type AttributeValue,
  type PtrTypeNode,
  type TypeNode,
} from './index.ts';
import {
  componentCount,
  constantInt,
  isMatrix,
  isVector,
  matrixColumns,
  matrixRows,
} from './typing.ts';

/** The number in an attribute or array count slot, when it's known at shader creation. */
function constantOf(value: AttributeValue): number {
  const constant = constantInt(value);
  if (constant === undefined) {
    throw new Error(
      'The layout of a type with an override-sized part is not known until pipeline creation',
    );
  }
  return constant;
}

/** Alignment is known even if a count or @size is override-dependent. */
export function alignOf(t: TypeNode): number {
  return layout(t, false);
}

/** Size in bytes, NaN for runtime sizes. Throws for overrides and types without a layout. */
export function sizeOf(t: TypeNode): number {
  return layout(t, true);
}

function layout(t: TypeNode, size: boolean): number {
  if (typeof t === 'number') {
    if (t >= f32 && t <= bool) return t === f16 ? 2 : 4;
  } else if (isVector(t) || isMatrix(t)) {
    // The stride of a matrix column is its alignment. Only a three-lane
    // vector has a size different from its alignment.
    const matrix = isMatrix(t);
    const lanes = matrix ? matrixRows(t) : componentCount(t);
    const width = size && !matrix ? lanes : lanes === 2 ? 2 : 4;
    return layout(t[1], size) * width * (size && matrix ? matrixColumns(t) : 1);
  } else {
    switch (t[0]) {
      case atomicKind:
        return typeof t[1] === 'number' ? 4 : 8;
      case bufferKind:
        return !size ? 1 : t[1] === 0 ? NaN : constantOf(t[1]);
      case intrinsicTypeKind:
        return layout(t[1], size);
      case arrayKind: {
        if (!size) return alignOf(t[1]);
        const count = constantOf(t[2]);
        return count === 0 ? NaN : count * roundUp(sizeOf(t[1]), alignOf(t[1]));
      }
      case structKind: {
        let offset = 0;
        let align = 1;
        for (const [, type, attributes] of t[2]) {
          let memberAlign = alignOf(type);
          let memberSize = size ? sizeOf(type) : 0;
          for (const attr of attributes) {
            if (typeof attr !== 'object') continue;
            if (attr[0] === alignKind) memberAlign = constantOf(attr[1]);
            else if (size && attr[0] === sizeKind) memberSize = constantOf(attr[1]);
          }
          if (size) offset = roundUp(offset, memberAlign) + memberSize;
          if (memberAlign > align) align = memberAlign;
        }
        return size ? roundUp(offset, align) : align;
      }
    }
  }
  throw new Error(
    DEV ? `No memory layout for type node ${JSON.stringify(t)}` : 'No memory layout for type node.',
  );
}

/**
 * Whether a pointer can be passed where a pointer to a `d.buffer` is expected: any memory in the
 * same address space, with the same access mode, that is large enough. A TypeGPU rule for buffer
 * views, not a WGSL conversion. A view never grants access the memory doesn't have.
 */
export function bufferViewAccepts(src: PtrTypeNode, dest: PtrTypeNode): boolean {
  const destInner = dest[2];
  if (
    src[1] !== dest[1] ||
    src[3] !== dest[3] ||
    typeof destInner !== 'object' ||
    destInner[0] !== bufferKind
  ) {
    return false;
  }
  const destSize = constantOf(destInner[1]);
  if (destSize === 0) return true;
  try {
    const srcSize = sizeOf(src[2]);
    return srcSize !== 0 && destSize <= srcSize;
  } catch {
    // Types without a known layout cannot provide a fixed number of bytes.
    return false;
  }
}

function roundUp(value: number, modulo: number): number {
  return Math.ceil(value / modulo) * modulo;
}
