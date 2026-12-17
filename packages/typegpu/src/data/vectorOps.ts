import { vec2f, vec2i, vec2u, vec3f, vec3h, vec3i, vec3u, vec4f, vec4i, vec4u } from './vector.ts';
import type * as wgsl from './wgslTypes.ts';
import type { VecKind } from './wgslTypes.ts';

type vBase = { kind: VecKind };
type v2 = wgsl.v2f | wgsl.v2h | wgsl.v2i | wgsl.v2u;
type v3 = wgsl.v3f | wgsl.v3h | wgsl.v3i | wgsl.v3u;
type v4 = wgsl.v4f | wgsl.v4h | wgsl.v4i | wgsl.v4u;

const lengthVec2 = (v: v2) => Math.sqrt(v.x ** 2 + v.y ** 2);
const lengthVec3 = (v: v3) => Math.sqrt(v.x ** 2 + v.y ** 2 + v.z ** 2);
const lengthVec4 = (v: v4) => Math.sqrt(v.x ** 2 + v.y ** 2 + v.z ** 2 + v.w ** 2);

const dotVec2 = (lhs: v2, rhs: v2) => lhs.x * rhs.x + lhs.y * rhs.y;
const dotVec3 = (lhs: v3, rhs: v3) => lhs.x * rhs.x + lhs.y * rhs.y + lhs.z * rhs.z;
const dotVec4 = (lhs: v4, rhs: v4) => lhs.x * rhs.x + lhs.y * rhs.y + lhs.z * rhs.z + lhs.w * rhs.w;

type BinaryOp = (a: number, b: number) => number;

const binaryComponentWise2u = (op: BinaryOp) => (a: wgsl.v2u, b: wgsl.v2u) =>
  vec2u(op(a.x, b.x), op(a.y, b.y));

const binaryComponentWise3u = (op: BinaryOp) => (a: wgsl.v3u, b: wgsl.v3u) =>
  vec3u(op(a.x, b.x), op(a.y, b.y), op(a.z, b.z));

const binaryComponentWise4u = (op: BinaryOp) => (a: wgsl.v4u, b: wgsl.v4u) =>
  vec4u(op(a.x, b.x), op(a.y, b.y), op(a.z, b.z), op(a.w, b.w));

const binaryComponentWise2i2u = (op: BinaryOp) => (a: wgsl.v2i, b: wgsl.v2u) =>
  vec2i(op(a.x, b.x), op(a.y, b.y));

const binaryComponentWise3i3u = (op: BinaryOp) => (a: wgsl.v3i, b: wgsl.v3u) =>
  vec3i(op(a.x, b.x), op(a.y, b.y), op(a.z, b.z));

const binaryComponentWise4i4u = (op: BinaryOp) => (a: wgsl.v4i, b: wgsl.v4u) =>
  vec4i(op(a.x, b.x), op(a.y, b.y), op(a.z, b.z), op(a.w, b.w));

/**
 * Functions that cannot be simply generalized via `generalizeFn`
 * have their overloads listed explicitly here.
 */
export const all = {
  'vec2<bool>': (e: wgsl.v2b) => e.x && e.y,
  'vec3<bool>': (e: wgsl.v3b) => e.x && e.y && e.z,
  'vec4<bool>': (e: wgsl.v4b) => e.x && e.y && e.z && e.w,
} as Record<VecKind, (v: wgsl.AnyBooleanVecInstance) => boolean>;

export const length = {
  vec2f: lengthVec2,
  vec2h: lengthVec2,

  vec3f: lengthVec3,
  vec3h: lengthVec3,

  vec4f: lengthVec4,
  vec4h: lengthVec4,
} as Record<VecKind, (v: vBase) => number>;

/**
 * The sum of `term(0) + term(1) + ... + term(count - 1)`, added in that order, so that the result
 * is the same as the written-out formula (also its sign when every term is a zero).
 */
function sumOf(count: number, term: (k: number) => number): number {
  let sum = term(0);
  for (let k = 1; k < count; k++) {
    sum += term(k);
  }
  return sum;
}

type ConstructOf<T> = (...elements: number[]) => T;
/** A float vector, which carries its schema like every vector instance */
type Column = { readonly length: number; readonly schema: unknown } & ArrayLike<number>;

const columnsOf = (m: wgsl.AnyMatInstance) => m.columns as unknown as readonly Column[];
const asColumn = (v: unknown) => v as Column;

// Matrix products of any (square) size. The result is built by the schema of the operand of the
// result's type, so that arithmetic on vectors doesn't depend on the matrix schemas.

/** Matrix times column vector */
export function mulMxV<T extends wgsl.AnyMatInstance>(
  m: T,
  v: wgsl.vBaseForMat<T>,
): wgsl.vBaseForMat<T> {
  const vector = asColumn(v);
  const columns = columnsOf(m);
  const n = vector.length;
  return (vector.schema as ConstructOf<wgsl.vBaseForMat<T>>)(
    ...Array.from({ length: n }, (_, row) =>
      sumOf(n, (k) => ((columns[k] as Column)[row] as number) * (vector[k] as number)),
    ),
  );
}

/** Row vector times matrix */
export function mulVxM<T extends wgsl.AnyMatInstance>(
  v: wgsl.vBaseForMat<T>,
  m: T,
): wgsl.vBaseForMat<T> {
  const vector = asColumn(v);
  const columns = columnsOf(m);
  const n = vector.length;
  return (vector.schema as ConstructOf<wgsl.vBaseForMat<T>>)(
    ...Array.from({ length: n }, (_, column) =>
      sumOf(n, (k) => (vector[k] as number) * ((columns[column] as Column)[k] as number)),
    ),
  );
}

/** Matrix times matrix */
export function mulMxM<T extends wgsl.AnyMatInstance>(a: T, b: T): T {
  const lhs = columnsOf(a);
  const n = lhs.length;
  return (asColumn(a).schema as ConstructOf<T>)(
    ...columnsOf(b).flatMap((column) =>
      Array.from({ length: n }, (_, row) =>
        sumOf(n, (k) => ((lhs[k] as Column)[row] as number) * (column[k] as number)),
      ),
    ),
  );
}

export const dot = {
  vec2f: dotVec2,
  vec2h: dotVec2,
  vec2i: dotVec2,
  vec2u: dotVec2,
  vec3f: dotVec3,
  vec3h: dotVec3,
  vec3i: dotVec3,
  vec3u: dotVec3,
  vec4f: dotVec4,
  vec4h: dotVec4,
  vec4i: dotVec4,
  vec4u: dotVec4,
} as Record<VecKind, <T extends vBase>(lhs: T, rhs: T) => number>;

export const cross = {
  vec3f: (a: wgsl.v3f, b: wgsl.v3f) => {
    return vec3f(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x);
  },
  vec3h: (a: wgsl.v3h, b: wgsl.v3h) => {
    return vec3h(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x);
  },
} as Record<'vec3f' | 'vec3h', <T extends wgsl.v3f | wgsl.v3h>(a: T, b: T) => T>;

export const bitShiftLeft = {
  vec2i: binaryComponentWise2i2u((a, b) => a << b),
  vec2u: binaryComponentWise2u((a, b) => a << b),

  vec3i: binaryComponentWise3i3u((a, b) => a << b),
  vec3u: binaryComponentWise3u((a, b) => a << b),

  vec4i: binaryComponentWise4i4u((a, b) => a << b),
  vec4u: binaryComponentWise4u((a, b) => a << b),
} as Record<
  VecKind,
  <T extends wgsl.AnyIntegerVecInstance, U extends wgsl.AnyUnsignedVecInstance>(a: T, b: U) => T
>;

export const bitShiftRight = {
  vec2i: binaryComponentWise2i2u((a, b) => a >> b),
  vec2u: binaryComponentWise2u((a, b) => a >>> b),

  vec3i: binaryComponentWise3i3u((a, b) => a >> b),
  vec3u: binaryComponentWise3u((a, b) => a >>> b),

  vec4i: binaryComponentWise4i4u((a, b) => a >> b),
  vec4u: binaryComponentWise4u((a, b) => a >>> b),
} as Record<
  VecKind,
  <T extends wgsl.AnyIntegerVecInstance, U extends wgsl.AnyUnsignedVecInstance>(a: T, b: U) => T
>;
