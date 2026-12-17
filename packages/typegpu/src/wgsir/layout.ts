/**
 * Size and alignment of type nodes, per the WGSL spec. Not on the resolve path: CPU-side layout
 * stays on schemas, since loose schemas (`unstruct`, `disarray`) have the nodes of their WGSL
 * types but a packed layout.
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
  mat2x2Kind,
  mat4x4Kind,
  sizeKind,
  structKind,
  vec2Kind,
  vec4Kind,
  type AttributeValue,
  type MatrixTypeNode,
  type PtrTypeNode,
  type TypeNode,
  type VectorTypeNode,
} from './index.ts';
import { vecOf } from './typeNodes.ts';
import { constantInt } from './typing.ts';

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

/** f32, i32, u32, f16 and bool (contiguous, see `index.ts`), the scalars with a layout. */
function scalarSize(t: number): number {
  if (t < f32 || t > bool) {
    throw new Error(`No memory layout for type node ${t}`);
  }
  return t === f16 ? 2 : 4;
}

/** Alignment in bytes (`AlignOf`). Throws for types without a memory layout (handles, pointers, abstract types). */
export function alignOf(t: TypeNode): number {
  if (typeof t === 'number') {
    return scalarSize(t);
  }
  const kind = t[0];
  if (kind >= vec2Kind && kind <= vec4Kind) {
    const s = alignOf(t[1] as TypeNode);
    return kind === vec2Kind ? 2 * s : 4 * s;
  }
  if (kind >= mat2x2Kind && kind <= mat4x4Kind) {
    return alignOf(columnOf(t as MatrixTypeNode));
  }
  if (kind === arrayKind) return alignOf(t[1]);
  if (kind === atomicKind) return typeof t[1] === 'number' ? 4 : 8;
  if (kind === bufferKind) return 1;
  if (kind === intrinsicTypeKind) return alignOf(t[1]);
  if (kind === structKind) {
    let align = 1;
    for (const [, type, attributes] of t[2]) {
      let memberAlign = alignOf(type);
      for (const attr of attributes) {
        if (typeof attr === 'object' && attr[0] === alignKind) memberAlign = constantOf(attr[1]);
      }
      if (memberAlign > align) align = memberAlign;
    }
    return align;
  }
  throw new Error(`No memory layout for type node ${JSON.stringify(t)}`);
}

/**
 * Size in bytes (`SizeOf`). Runtime-sized arrays and buffers have a size of `NaN`. Throws for
 * types without a memory layout, and for override-sized arrays.
 */
export function sizeOf(t: TypeNode): number {
  if (typeof t === 'number') {
    return scalarSize(t);
  }
  const kind = t[0];
  if (kind >= vec2Kind && kind <= vec4Kind) {
    return (kind - vec2Kind + 2) * sizeOf((t as VectorTypeNode)[1]);
  }
  if (kind >= mat2x2Kind && kind <= mat4x4Kind) {
    const column = columnOf(t as MatrixTypeNode);
    const columns = (((kind - mat2x2Kind) / 3) | 0) + 2;
    return columns * roundUp(sizeOf(column), alignOf(column));
  }
  if (kind === arrayKind) {
    const element = t[1];
    const count = constantOf(t[2]);
    return count === 0 ? Number.NaN : count * roundUp(sizeOf(element), alignOf(element));
  }
  if (kind === atomicKind) return typeof t[1] === 'number' ? 4 : 8;
  if (kind === bufferKind) return t[1] === 0 ? Number.NaN : constantOf(t[1]);
  if (kind === intrinsicTypeKind) return sizeOf(t[1]);
  if (kind === structKind) {
    let offset = 0;
    let align = 1;
    for (const [, type, attributes] of t[2]) {
      let memberAlign = alignOf(type);
      let memberSize = sizeOf(type);
      for (const attr of attributes) {
        if (typeof attr !== 'object') continue;
        if (attr[0] === alignKind) memberAlign = constantOf(attr[1]);
        else if (attr[0] === sizeKind) memberSize = constantOf(attr[1]);
      }
      offset = roundUp(offset, memberAlign) + memberSize;
      if (memberAlign > align) align = memberAlign;
    }
    return roundUp(offset, align);
  }
  throw new Error(`No memory layout for type node ${JSON.stringify(t)}`);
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
  const srcSize = byteSize(src[2]);
  return destSize === 0 || (srcSize !== 0 && destSize <= srcSize);
}

/** Byte size, 0 for runtime-sized types and types without a layout. */
function byteSize(t: TypeNode): number {
  try {
    const size = sizeOf(t);
    return Number.isNaN(size) ? 0 : size;
  } catch {
    return 0;
  }
}

function columnOf(t: MatrixTypeNode): VectorTypeNode {
  // mat2x2Kind..mat4x4Kind are ordered by columns, then rows
  return vecOf((((t[0] - mat2x2Kind) % 3) + 2) as 2 | 3 | 4, t[1]);
}

function roundUp(value: number, modulo: number): number {
  return Math.ceil(value / modulo) * modulo;
}
