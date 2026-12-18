import { numberLiteral } from '../tgsl/generationHelpers.ts';
import * as wgsir from '../wgsir/index.ts';
// A named import: bundlers keep top-level reads of a namespace member, see the signatures below
import { f32 as f32Node } from '../wgsir/index.ts';
import { matOf, vecOf } from '../wgsir/typeNodes.ts';
import { comptime } from '../core/function/comptime.ts';
import { callableSchema } from '../core/function/createCallableSchema.ts';
import { dualImpl } from '../core/function/dualImpl.ts';
import {
  lowerTranslation4,
  lowerScaling4,
  lowerRotationX4,
  lowerRotationY4,
  lowerRotationZ4,
} from '../tgsl/stdLowering.ts';
import { $repr } from '../shared/symbols.ts';
import { $internal, $resolve } from '../shared/symbols.ts';
import type { ResolutionCtx, SelfResolvable } from '../types.ts';
import { f32 } from './numeric.ts';
import { vec2f, vec3f, vec4f } from './vector.ts';
import {
  type BaseData,
  isMatInstance,
  type m2x2f,
  type m3x3f,
  type m4x4f,
  type Mat2x2f,
  type Mat3x3f,
  type Mat4x4f,
  type NumberArrayView,
  type v2f,
  type v3f,
  type v4f,
  type VecKind,
} from './wgslTypes.ts';

// --------------
// Implementation
// --------------

type vBase = {
  kind: VecKind;
  length: number;
  [n: number]: number;
};

/** A matrix value, as the matrix types of `wgslTypes.ts` describe it */
interface MatValue<TColumn> extends NumberArrayView {
  readonly [$internal]: true;
  readonly columns: readonly TColumn[];
}

export abstract class MatBase<TColumn> implements MatValue<TColumn>, SelfResolvable {
  abstract readonly [$internal]: true;
  abstract readonly columns: readonly TColumn[];
  /** Set on the prototype of each matrix class by its schema */
  declare readonly schema: BaseData;
  /** Indices of the elements passed to the WGSL constructor (3-row columns skip their padding) */
  abstract readonly elementIndices: readonly number[];

  abstract readonly length: number;
  abstract [Symbol.iterator](): Iterator<number>;
  [n: number]: number;

  [$resolve](ctx: ResolutionCtx): wgsir.ConstructNode {
    return [
      wgsir.constructKind,
      ctx.resolveType(this.schema),
      this.elementIndices.map((i) => numberLiteral(this[i] as number)),
    ];
  }
}

interface MatSchemaOptions<TType extends string, ColumnType> {
  type: TType;
  rows: 2 | 3 | 4;
  columns: 2 | 3 | 4;
  column: (x: number, y: number, z: number, w: number) => ColumnType;
}

type MatConstructor<ValueType extends MatValue<ColumnType>, ColumnType extends vBase> = (
  ...args: (number | ColumnType)[]
) => ValueType;

function createMatSchema<
  TType extends string,
  ValueType extends MatValue<ColumnType>,
  ColumnType extends vBase,
>(
  options: MatSchemaOptions<TType, ColumnType>,
): { type: TType; [$repr]: ValueType } & MatConstructor<ValueType, ColumnType> {
  const { rows, columns } = options;
  const stride = rows === 3 ? 4 : rows;
  const indices: number[] = [];

  class Matrix extends MatBase<ColumnType> {
    readonly [$internal] = true;
    readonly columns: ColumnType[] = [];
    readonly length = columns * stride;
    readonly kind = options.type;

    constructor(...elements: number[]) {
      super();
      for (let i = 0; i < columns; i++) {
        const base = i * rows;
        this.columns.push(
          options.column(
            elements[base] as number,
            elements[base + 1] as number,
            elements[base + 2] as number,
            elements[base + 3] as number,
          ),
        );
      }
    }

    get elementIndices() {
      return indices;
    }

    *[Symbol.iterator]() {
      for (let i = 0; i < this.length; i++) yield this[i] as number;
    }

    toString() {
      return `${this.kind}(${indices.map((i) => this[i]).join(', ')})`;
    }
  }

  // CPU indexing includes the padding of three-row columns. WGSL construction skips it.
  for (let c = 0; c < columns; c++) {
    for (let row = 0; row < stride; row++) {
      const i = c * stride + row;
      if (row < rows) indices.push(i);
      Object.defineProperty(Matrix.prototype, i, {
        configurable: true,
        get(this: Matrix) {
          return row < rows ? (this.columns[c] as ColumnType)[row] : 0;
        },
        set(this: Matrix, value: number) {
          if (row < rows) (this.columns[c] as ColumnType)[row] = value;
        },
      });
    }
  }

  const construct = callableSchema({
    name: options.type,
    schema: () => schema,
    normalImpl: (...args: (number | ColumnType | ValueType)[]): ValueType => {
      const elements: number[] = [];

      for (const arg of args) {
        if (isMatInstance(arg)) {
          for (const column of arg.columns) {
            for (const elem of column) {
              elements.push(elem);
            }
          }
        } else if (typeof arg === 'number') {
          elements.push(arg);
        } else {
          for (let i = 0; i < arg.length; ++i) {
            elements.push(arg[i] as number);
          }
        }
      }

      if (elements.length !== 0 && elements.length !== columns * rows) {
        throw new Error(`'${options.type}' constructor called with invalid number of arguments.`);
      }

      for (let i = elements.length; i < columns * rows; ++i) {
        elements.push(0);
      }

      return new Matrix(...elements) as unknown as ValueType;
    },
  });

  const schema = Object.assign(construct, {
    [$internal]: {},
    '~wgsir': matOf(columns, rows, f32Node),
    type: options.type,
    primitive: f32,
    identity: identityFunctions[columns],
    translation: columns === 4 ? translation4 : undefined,
    scaling: columns === 4 ? scaling4 : undefined,
    rotationX: columns === 4 ? rotationX4 : undefined,
    rotationY: columns === 4 ? rotationY4 : undefined,
    rotationZ: columns === 4 ? rotationZ4 : undefined,
  }) as unknown as BaseData & {
    type: TType;
    [$repr]: ValueType;
  } & MatConstructor<ValueType, ColumnType>;

  Object.assign(Matrix.prototype, { schema });

  return schema;
}

// ----------
// Matrix ops
// ----------

/**
 * Returns a 2-by-2 identity matrix.
 * @returns {m2x2f} The result matrix.
 */
export const identity2 = /* @__PURE__ */ comptime(() => mat2x2f(1, 0, 0, 1)).$name('identity2');

/**
 * Returns a 3-by-3 identity matrix.
 * @returns {m3x3f} The result matrix.
 */
export const identity3 = /* @__PURE__ */ comptime(() => mat3x3f(1, 0, 0, 0, 1, 0, 0, 0, 1)).$name(
  'identity3',
);

/**
 * Returns a 4-by-4 identity matrix.
 * @returns {m4x4f} The result matrix.
 */
export const identity4 = /* @__PURE__ */ comptime(() =>
  mat4x4f(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1),
).$name('identity4');

const identityFunctions = {
  2: identity2,
  3: identity3,
  4: identity4,
};

/**
 * Creates a 4-by-4 matrix which translates by the given vector v.
 * @param {v3f} vector - The vector by which to translate.
 * @returns {m4x4f} The translation matrix.
 */
export const translation4 = /* @__PURE__ */ dualImpl({
  name: 'translation4',
  arity: 1,
  normalImpl: (vector: v3f) =>
    // oxfmt-ignore
    mat4x4f(
      1, 0, 0, 0,
      0, 1, 0, 0,
      0, 0, 1, 0,
      vector.x, vector.y, vector.z, 1,
    ),
  signature: { argTypes: [vecOf(3, f32Node)], returnType: matOf(4, 4, f32Node) },
  codegenImpl: lowerTranslation4,
  sideEffects: false,
});

/**
 * Creates a 4-by-4 matrix which scales in each dimension by an amount given by the corresponding entry in the given vector.
 * @param {v3f} vector - A vector of three entries specifying the factor by which to scale in each dimension.
 * @returns {m4x4f} The scaling matrix.
 */
export const scaling4 = /* @__PURE__ */ dualImpl({
  name: 'scaling4',
  arity: 1,
  normalImpl: (vector: v3f) =>
    // oxfmt-ignore
    mat4x4f(
      vector.x, 0, 0, 0,
      0, vector.y, 0, 0,
      0, 0, vector.z, 0,
      0, 0, 0, 1,
    ),
  signature: { argTypes: [vecOf(3, f32Node)], returnType: matOf(4, 4, f32Node) },
  codegenImpl: lowerScaling4,
  sideEffects: false,
});

/**
 * Creates a 4-by-4 matrix which rotates around the x-axis by the given angle.
 * @param {number} angle - The angle by which to rotate (in radians).
 * @returns {m4x4f} The rotation matrix.
 */
export const rotationX4 = /* @__PURE__ */ dualImpl({
  name: 'rotationX4',
  arity: 1,
  normalImpl: (a: number) =>
    // oxfmt-ignore
    mat4x4f(
      1, 0, 0, 0,
      0, Math.cos(a), Math.sin(a), 0,
      0, -Math.sin(a), Math.cos(a), 0,
      0, 0, 0, 1,
    ),
  signature: { argTypes: [f32Node], returnType: matOf(4, 4, f32Node) },
  codegenImpl: lowerRotationX4,
  sideEffects: false,
});

/**
 * Creates a 4-by-4 matrix which rotates around the y-axis by the given angle.
 * @param {number} angle - The angle by which to rotate (in radians).
 * @returns {m4x4f} The rotation matrix.
 */
export const rotationY4 = /* @__PURE__ */ dualImpl({
  name: 'rotationY4',
  arity: 1,
  normalImpl: (a: number) =>
    // oxfmt-ignore
    mat4x4f(
      Math.cos(a), 0, -Math.sin(a), 0,
      0, 1, 0, 0,
      Math.sin(a), 0, Math.cos(a), 0,
      0, 0, 0, 1,
    ),
  signature: { argTypes: [f32Node], returnType: matOf(4, 4, f32Node) },
  codegenImpl: lowerRotationY4,
  sideEffects: false,
});

/**
 * Creates a 4-by-4 matrix which rotates around the z-axis by the given angle.
 * @param {number} angle - The angle by which to rotate (in radians).
 * @returns {m4x4f} The rotation matrix.
 */
export const rotationZ4 = /* @__PURE__ */ dualImpl({
  name: 'rotationZ4',
  arity: 1,
  normalImpl: (a: number) =>
    // oxfmt-ignore
    mat4x4f(
      Math.cos(a), Math.sin(a), 0, 0,
      -Math.sin(a), Math.cos(a), 0, 0,
      0, 0, 1, 0,
      0, 0, 0, 1,
    ),
  signature: { argTypes: [f32Node], returnType: matOf(4, 4, f32Node) },
  codegenImpl: lowerRotationZ4,
  sideEffects: false,
});

// ----------
// Public API
// ----------

/**
 * Schema representing mat2x2f - a matrix with 2 rows and 2 columns, with elements of type f32.
 * Also a constructor function for this matrix type.
 *
 * @example
 * const zero2x2 = mat2x2f(); // filled with zeros
 *
 * @example
 * const mat = mat2x2f(0, 1, 2, 3);
 * mat.columns[0] // vec2f(0, 1)
 * mat.columns[1] // vec2f(2, 3)
 *
 * @example
 * const mat = mat2x2f(
 *  vec2f(0, 1), // column 0
 *  vec2f(1, 2), // column 1
 * );
 *
 * @example
 * const buffer = root.createBuffer(d.mat2x2f, d.mat2x2f(0, 1, 2, 3)); // buffer holding a d.mat2x2f value, with an initial value of ((0, 1), (2, 3))
 */
export const mat2x2f = /* @__PURE__ */ createMatSchema<'mat2x2f', m2x2f, v2f>({
  type: 'mat2x2f',
  rows: 2,
  columns: 2,
  column: (x, y) => vec2f(x, y),
}) as Mat2x2f;

/**
 * Schema representing mat3x3f - a matrix with 3 rows and 3 columns, with elements of type f32.
 * Also a constructor function for this matrix type.
 *
 * @example
 * const zero3x3 = mat3x3f(); // filled with zeros
 *
 * @example
 * const mat = mat3x3f(0, 1, 2, 3, 4, 5, 6, 7, 8);
 * mat.columns[0] // vec3f(0, 1, 2)
 * mat.columns[1] // vec3f(3, 4, 5)
 * mat.columns[2] // vec3f(6, 7, 8)
 *
 * @example
 * const mat = mat3x3f(
 *  vec3f(0, 1, 2), // column 0
 *  vec3f(2, 3, 4), // column 1
 *  vec3f(5, 6, 7), // column 2
 * );
 *
 * @example
 * const buffer = root.createBuffer(d.mat3x3f, d.mat3x3f()); // buffer holding a d.mat3x3f value, with an initial value of mat3x3f filled with zeros
 */
export const mat3x3f = /* @__PURE__ */ createMatSchema<'mat3x3f', m3x3f, v3f>({
  type: 'mat3x3f',
  rows: 3,
  columns: 3,
  column: (x, y, z) => vec3f(x, y, z),
}) as Mat3x3f;

/**
 * Schema representing mat4x4f - a matrix with 4 rows and 4 columns, with elements of type f32.
 * Also a constructor function for this matrix type.
 *
 * @example
 * const zero4x4 = mat4x4f(); // filled with zeros
 *
 * @example
 * const mat = mat4x4f(0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15);
 * mat.columns[0] // vec4f(0, 1, 2, 3)
 * mat.columns[1] // vec4f(4, 5, 6, 7)
 * mat.columns[2] // vec4f(8, 9, 10, 11)
 * mat.columns[3] // vec4f(12, 13, 14, 15)
 *
 * @example
 * const mat = mat4x4f(
 *  vec4f(0, 1, 2, 3),     // column 0
 *  vec4f(4, 5, 6, 7),     // column 1
 *  vec4f(8, 9, 10, 11),   // column 2
 *  vec4f(12, 13, 14, 15), // column 3
 * );
 *
 * @example
 * const buffer = root.createBuffer(d.mat4x4f, d.mat4x4f()); // buffer holding a d.mat4x4f value, with an initial value of mat4x4f filled with zeros
 */
export const mat4x4f = /* @__PURE__ */ createMatSchema<'mat4x4f', m4x4f, v4f>({
  type: 'mat4x4f',
  rows: 4,
  columns: 4,
  column: vec4f,
}) as Mat4x4f;

export function matToArray(mat: m2x2f | m3x3f | m4x4f): number[] {
  if (mat.kind === 'mat3x3f') {
    return [mat[0], mat[1], mat[2], mat[4], mat[5], mat[6], mat[8], mat[9], mat[10]] as number[];
  }

  return Array.from({ length: mat.length }).map((_, idx) => mat[idx] as number);
}
