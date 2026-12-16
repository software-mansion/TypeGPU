import * as ir from '../index.ts';
import { F32, I32, required } from './binary.ts';

export type Scalar = ir.ScalarTypeNode;
export const align = (n: number, alignment: number) => Math.ceil(n / alignment) * alignment;
export const floating = (t: Scalar) => t === ir.f32 || t === ir.f16;
export const wasmType = (t: Scalar) => (floating(t) ? F32 : I32);
export const columns = (m: ir.MatrixTypeNode) => 2 + Math.floor((m[0] - ir.mat2x2Kind) / 3);
export const rows = (m: ir.MatrixTypeNode) => 2 + ((m[0] - ir.mat2x2Kind) % 3);

export function basis(t: ir.TypeNode, expected?: Scalar): Scalar {
  if ((ir.isVectorType(t) || ir.isMatrixType(t)) && t[1] !== undefined) t = t[1];
  if (t === ir.abstractInt) return expected ?? ir.i32;
  if (t === ir.abstractFloat) return expected === ir.f16 ? ir.f16 : ir.f32;
  return ir.getScalarBasis(t) ?? expected ?? ir.f32;
}

export interface Field {
  name: string;
  offset: number;
  layout: Layout;
}

export interface Layout {
  type: ir.TypeNode;
  align: number;
  /** Byte size, excluding any runtime-sized tail. */
  size: number;
  scalar?: Scalar;
  fields?: Field[];
  element?: Layout;
  stride?: number;
  count?: number;
  tail?: { offset: number; stride: number };
}

export interface Slot {
  type: Scalar;
  offset: number;
}

// Enumerate only values crossing the scalar ABI. In particular, laying out a
// million-element storage buffer never creates a million slot descriptors.
export function slots(layout: Layout, base = 0): Slot[] {
  if (layout.tail) throw new Error('A runtime array must be accessed by pointer or index');
  if (layout.scalar) return [{ type: layout.scalar, offset: base }];
  if (layout.fields) return layout.fields.flatMap((m) => slots(m.layout, base + m.offset));
  const result: Slot[] = [];
  for (let n = 0; n < (layout.count ?? 0); n++) {
    result.push(...slots(required(layout.element), base + n * required(layout.stride)));
  }
  return result;
}

export function field(layout: Layout, name: string): Field {
  const match = layout.fields?.find((m) => m.name === name);
  if (!match) throw new Error(`Unknown struct member '${name}'`);
  return match;
}

export function createLayout(overrides: Readonly<Record<string, number | boolean>>) {
  const cache = new Map<ir.TypeNode, Layout>();
  function count(e: ir.Expr): number {
    if (e[0] === ir.literalKind) return Number(e[2]);
    if (e[0] === ir.globalConstKind) return count(e[3]);
    if (e[0] === ir.overrideKind) {
      if (e[2] && Object.hasOwn(overrides, e[2])) return Number(overrides[e[2]]);
      if (e[3]) return count(e[3]);
    }
    throw new Error('Wasm array count needs a literal or a resolved override');
  }

  function compute(t: ir.TypeNode): Layout {
    if (t === ir.voidType) return { type: t, size: 0, align: 1 };
    if (ir.isScalarType(t) || t === ir.abstractInt || t === ir.abstractFloat) {
      const size = t === ir.f16 ? 2 : 4;
      return { type: t, size, align: size, scalar: basis(t) };
    }
    if (ir.isVectorType(t)) {
      const element = layout(basis(t));
      const count = t[0] - ir.vec2Kind + 2;
      return {
        type: t,
        element,
        count,
        stride: element.size,
        size: count * element.size,
        align: (count === 3 ? 4 : count) * element.size,
      };
    }
    if (ir.isMatrixType(t)) {
      const column = [ir.vec2Kind + rows(t) - 2, t[1] ?? ir.f32] as ir.VectorTypeNode;
      const element = layout(column);
      const stride = align(element.size, element.align);
      return {
        type: t,
        element,
        count: columns(t),
        stride,
        size: columns(t) * stride,
        align: element.align,
      };
    }
    if (typeof t === 'number')
      throw new Error('Texture and sampler types are not available on the CPU');
    switch (t[0]) {
      case ir.intrinsicTypeKind:
        return layout(t[1]);
      case ir.ptrKind:
        return { type: t, size: 4, align: 4, scalar: ir.u32 };
      case ir.atomicKind:
        return layout(t[1]);
      case ir.arrayKind:
      case ir.arrayExprKind: {
        const element = layout(t[1]);
        const n = t[0] === ir.arrayKind ? t[2] : count(t[2]);
        if (!Number.isSafeInteger(n) || n < 0) throw new Error('Invalid array count');
        const stride = align(element.size, element.align);
        const info: Layout = {
          type: t,
          element,
          count: n,
          stride,
          size: n * stride,
          align: element.align,
        };
        if (!n) info.tail = { offset: 0, stride };
        return info;
      }
      case ir.structKind: {
        const fields: Field[] = [];
        const info: Layout = { type: t, fields, size: 0, align: 1 };
        for (const [name, type, attrs] of t[2]) {
          const member = layout(type);
          let { size, align: alignment } = member;
          for (const attr of attrs) {
            if (typeof attr === 'number') continue;
            if (attr[0] === ir.alignKind) alignment = attr[1];
            if (attr[0] === ir.sizeKind) size = attr[1];
          }
          const offset = align(info.size, alignment);
          fields.push({ name, offset, layout: member });
          info.align = Math.max(info.align, alignment);
          info.size = offset + size;
          if (member.tail)
            info.tail = { offset: offset + member.tail.offset, stride: member.tail.stride };
        }
        if (!info.tail) info.size = align(info.size, info.align);
        return info;
      }
      case ir.bufferKind:
        return {
          type: t,
          align: 4,
          size: t[1],
          ...(t[1] ? {} : { tail: { offset: 0, stride: 1 } }),
        };
      case ir.externalNameKind:
        throw new Error(`Unresolved external type '${t[1]}'`);
      default:
        throw new Error('Texture and sampler types are not available on the CPU');
    }
  }

  function layout(t: ir.TypeNode): Layout {
    let result = cache.get(t);
    if (!result) {
      result = compute(t);
      cache.set(t, result);
    }
    return result;
  }
  return layout;
}
