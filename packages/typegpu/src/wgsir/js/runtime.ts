import { mat2x2f, mat3x3f, mat4x4f } from '../../data/matrix.ts';
import { f16, f32, u32, i32 } from '../../data/numeric.ts';
import * as vectors from '../../data/vector.ts';
import { arrayLength } from '../../std/array.ts';
import { bitcast } from '../../std/bitcast.ts';
import { all, any, select } from '../../std/boolean.ts';
import * as numeric from '../../std/numeric.ts';
import * as packing from '../../std/packing.ts';

type Columns = { columns: number[][] };
type Operand = number | number[] | Columns;

function flatten(value: Operand): number | number[] {
  return typeof value === 'object' && 'columns' in value ? value.columns.flat() : value;
}

/** TypeGPU has native square f32 matrices. Other shapes use the same column interface. */
function matrix(cols: number, rows: number, half: boolean, ...args: Operand[]) {
  const values = args.flatMap(flatten);
  if (!half && cols === rows) {
    const make = cols === 2 ? mat2x2f : cols === 3 ? mat3x3f : mat4x4f;
    return (make as (...values: number[]) => unknown)(...values);
  }
  const column = half
    ? [vectors.vec2h, vectors.vec3h, vectors.vec4h]
    : [vectors.vec2f, vectors.vec3f, vectors.vec4f];
  return {
    columns: Array.from({ length: cols }, (_, i) =>
      (column[rows - 2] as (...values: number[]) => unknown)(
        ...values.slice(i * rows, (i + 1) * rows),
      ),
    ),
  };
}

function lanes(fn: (...args: number[]) => number, ...args: Operand[]) {
  const values = args.map(flatten);
  const vector = values.find(Array.isArray);
  if (!vector) return fn(...(values as number[]));
  return Array.from(vector, (_, i) =>
    fn(...values.map((v) => (typeof v === 'number' ? v : (v[i] as number)))),
  );
}

function product(a: Columns | number[], b: Columns | number[], round: (x: number) => number) {
  const lhs = Array.isArray(a) ? Array.from(a, (x) => [x]) : a.columns;
  const rhs = Array.isArray(b) ? [b] : b.columns;
  return rhs.flatMap((col) =>
    Array.from(lhs[0] as number[], (_, row) =>
      col.reduce(
        (sum, value, k) => round(sum + round(((lhs[k] as number[])[row] as number) * value)),
        0,
      ),
    ),
  );
}

function determinant([row, ...rest]: number[][]): number {
  if (!row) return 1;
  return row.reduce(
    (sum, x, i) =>
      sum +
      (i % 2 ? -x : x) * determinant(rest.map((r) => Array.from(r).filter((_, j) => i !== j))),
    0,
  );
}

function split(value: number | number[], exponent: boolean) {
  const second = lanes(
    (x) => (exponent ? (x === 0 ? 0 : Math.floor(Math.log2(Math.abs(x))) + 1) : Math.trunc(x)),
    value,
  );
  const fract = lanes((x, y) => (exponent ? x / 2 ** y : x - y), value, second);
  return exponent ? { fract, exp: second } : { fract, whole: second };
}

function packedDot(x: number, y: number, signed: boolean) {
  const byte = (n: number) => (signed ? (n << 24) >> 24 : n & 255);
  let sum = 0;
  for (let i = 0; i < 32; i += 8) sum += byte(x >>> i) * byte(y >>> i);
  return sum;
}

function fieldMask(offset: number, count: number) {
  return 2 ** Math.max(0, Math.min(32 - offset, count)) - 1;
}

const discarded = Symbol('discarded fragment');

// These descriptors have no CPU implementation, or only a scalar one. The printer maps
// component-wise builtins over lanes before reconstructing the result vector.
const builtins = {
  ...numeric,
  discard(): never {
    throw discarded;
  },
  ...packing,
  all,
  any,
  select,
  arrayLength,
  determinant: (m: Columns) => determinant(m.columns),
  transpose: (m: Columns) =>
    Array.from(m.columns[0] as number[], (_, row) => m.columns.map((c) => c[row] as number)).flat(),
  faceForward: (n: number[], i: number[], ref: number[]) =>
    i.reduce((s, x, k) => s + x * (ref[k] as number), 0) < 0 ? n : Array.from(n, (x) => -x),
  refract(i: number[], n: number[], eta: number) {
    const d = i.reduce((s, x, k) => s + x * (n[k] as number), 0);
    const k = 1 - eta * eta * (1 - d * d);
    return Array.from(i, (x, j) =>
      k < 0 ? 0 : eta * x - (eta * d + Math.sqrt(k)) * (n[j] as number),
    );
  },
  frexp: (v: number | number[]) => split(v, true),
  modf: (v: number | number[]) => split(v, false),
  trunc: Math.trunc,
  quantizeToF16: f16,
  ldexp: (x: number, exp: number) => x * 2 ** exp,
  dot4U8Packed: (x: number, y: number) => packedDot(x, y, false),
  dot4I8Packed: (x: number, y: number) => packedDot(x, y, true),
  countLeadingZeros: Math.clz32,
  countTrailingZeros: (x: number) => (x ? 31 - Math.clz32(x & -x) : 32),
  firstTrailingBit: (x: number) => (x ? 31 - Math.clz32(x & -x) : -1),
  firstLeadingBit: (x: number) => 31 - Math.clz32(x < 0 ? ~x : x),
  countOneBits(x: number) {
    let count = 0;
    for (; x; x &= x - 1) ++count;
    return count;
  },
  reverseBits(x: number) {
    let result = 0;
    for (let i = 0; i < 32; i++) result = (result << 1) | ((x >>> i) & 1);
    return result;
  },
  insertBits(x: number, bits: number, offset: number, count: number) {
    const mask = fieldMask(offset, count) << offset;
    return (x & ~mask) | ((bits << offset) & mask);
  },
  extractBits(x: number, offset: number, count: number, signed: boolean) {
    const mask = fieldMask(offset, count);
    const bits = (x >>> offset) & mask;
    return signed && bits > mask / 2 ? bits | ~mask : bits;
  },
};

function binding(values: Record<string, unknown>, key: string) {
  if (!Object.hasOwn(values, key)) throw new Error(`Missing JavaScript shader binding '${key}'`);
  return values[key];
}

/** The only free variables of the printed code are $, $buffers and $overrides. */
export const jsRuntime = {
  ...vectors,
  discarded,
  f16,
  f32,
  i32,
  u32,
  bitcast,
  builtins,
  matrix,
  lanes,
  product,
  binding,
  divide: (a: number, b: number) => (b === 0 ? a : Math.trunc(a / b)),
  toSigned: (x: number) => Math.trunc(Math.max(-2147483648, Math.min(2147483647, x))),
  toUnsigned: (x: number) => Math.trunc(Math.max(0, Math.min(4294967295, x))),
  integerDot: (a: number[], b: number[]) =>
    a.reduce((sum, x, i) => sum + Math.imul(x, b[i] as number), 0),
  storage(values: Record<string, unknown>, key: string, value: unknown) {
    const original = values[key];
    if (
      original &&
      typeof original === 'object' &&
      value &&
      typeof value === 'object' &&
      Object.getPrototypeOf(original) === Object.getPrototypeOf(value)
    ) {
      Object.assign(original, value);
    } else {
      values[key] = value;
    }
  },
  assert(condition: boolean) {
    if (!condition) throw new Error('JavaScript shader const_assert failed');
  },
  ref(object: Record<string, unknown>, key: string) {
    return {
      get $() {
        return object[key];
      },
      set $(v: unknown) {
        object[key] = v;
      },
    };
  },
};
