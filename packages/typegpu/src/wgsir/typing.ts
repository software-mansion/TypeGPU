/**
 * Type rules over IR type nodes only (no schemas): categories, equality, conversion ranks,
 * unification, operator and std signature results, access and swizzle types, size and alignment.
 *
 * Mirrors the schema-based rules in `src/tgsl/conversion.ts`, `src/std/operators.ts`,
 * `src/std/numeric.ts`, `src/tgsl/swizzle.ts` and the `access*` helpers. Where the schema rules
 * compare type tags only (arrays, pointers, atomics, textures), these rules compare the whole type.
 */
import {
  abstractFloat,
  abstractInt,
  alignKind,
  arrayKind,
  atomicKind,
  bool,
  bufferKind,
  externalNameKind,
  f16,
  f32,
  i32,
  intrinsicTypeKind,
  mat2x2Kind,
  mat4x4Kind,
  ptrKind,
  sizeKind,
  structKind,
  u32,
  vec2Kind,
  vec4Kind,
  type AccessMode,
  type AddressSpace,
  type ArrayTypeNode,
  type MatrixTypeNode,
  type PtrTypeNode,
  type ScalarTypeNode,
  type StructTypeNode,
  type TypeNode,
  type VectorTypeNode,
} from './index.ts';

// #region Categories

/** abstractInt, abstractFloat, f32, i32, u32, f16 (contiguous, see `index.ts`). */
export function isNumericScalar(t: TypeNode): boolean {
  return typeof t === 'number' && t >= abstractInt && t <= f16;
}

export function isScalar(t: TypeNode): boolean {
  return typeof t === 'number' && t >= abstractInt && t <= bool;
}

export function isAbstractScalar(t: TypeNode): boolean {
  return t === abstractInt || t === abstractFloat;
}

export function isFloatScalar(t: TypeNode): boolean {
  return t === f32 || t === f16 || t === abstractFloat;
}

export function isIntegerScalar(t: TypeNode): boolean {
  return t === i32 || t === u32 || t === abstractInt;
}

export function isVector(t: TypeNode): t is VectorTypeNode {
  return typeof t === 'object' && t[0] >= vec2Kind && t[0] <= vec4Kind;
}

export function isMatrix(t: TypeNode): t is MatrixTypeNode {
  return typeof t === 'object' && t[0] >= mat2x2Kind && t[0] <= mat4x4Kind;
}

export function isStruct(t: TypeNode): t is StructTypeNode {
  return typeof t === 'object' && t[0] === structKind;
}

export function isArray(t: TypeNode): t is ArrayTypeNode {
  return typeof t === 'object' && t[0] === arrayKind;
}

export function isPtr(t: TypeNode): t is PtrTypeNode {
  return typeof t === 'object' && t[0] === ptrKind;
}

export function isAtomic(t: TypeNode): boolean {
  return typeof t === 'object' && t[0] === atomicKind;
}

export function isBuffer(t: TypeNode): boolean {
  return typeof t === 'object' && t[0] === bufferKind;
}

/** The scalar of a scalar, vector or matrix, otherwise `undefined`. */
export function scalarOf(t: TypeNode): ScalarTypeNode | undefined {
  if (typeof t === 'number') {
    return t >= f32 && t <= bool ? (t as ScalarTypeNode) : undefined;
  }
  const kind = t[0];
  return kind >= vec2Kind && kind <= mat4x4Kind
    ? ((t as VectorTypeNode | MatrixTypeNode)[1] as ScalarTypeNode)
    : undefined;
}

/** Like `scalarOf`, but abstract scalars are their own scalar. */
function primitiveOf(t: TypeNode): TypeNode {
  return typeof t === 'object' && t[0] >= vec2Kind && t[0] <= mat4x4Kind
    ? ((t as VectorTypeNode)[1] as TypeNode)
    : t;
}

export function componentCount(t: VectorTypeNode): 2 | 3 | 4 {
  return (t[0] - vec2Kind + 2) as 2 | 3 | 4;
}

export function matrixColumns(t: MatrixTypeNode): 2 | 3 | 4 {
  return ((((t[0] - mat2x2Kind) / 3) | 0) + 2) as 2 | 3 | 4;
}

export function matrixRows(t: MatrixTypeNode): 2 | 3 | 4 {
  return (((t[0] - mat2x2Kind) % 3) + 2) as 2 | 3 | 4;
}

/** Scalars and abstract scalars, which JS holds by value. Mirrors `isNaturallyEphemeral`. */
export function isNaturallyEphemeral(t: TypeNode): boolean {
  return isScalar(t);
}

// #endregion

// #region Canonical nodes and equality

const canonicalVectors: VectorTypeNode[] = [];
const canonicalMatrices: MatrixTypeNode[] = [];

/** The shared node of `vec{count}<scalar>`. Equal vectors made here are identical. */
export function vecOf(count: 2 | 3 | 4, scalar: ScalarTypeNode): VectorTypeNode {
  const key = (count - 2) * 8 + (scalar - abstractInt);
  return (canonicalVectors[key] ??= [(vec2Kind + count - 2) as VectorTypeNode[0], scalar]);
}

/** The shared node of `mat{columns}x{rows}<scalar>`. */
export function matOf(
  columns: 2 | 3 | 4,
  rows: 2 | 3 | 4,
  scalar: typeof f32 | typeof f16,
): MatrixTypeNode {
  const kind = mat2x2Kind + (columns - 2) * 3 + (rows - 2);
  const key = (kind - mat2x2Kind) * 2 + (scalar === f16 ? 1 : 0);
  return (canonicalMatrices[key] ??= [kind as MatrixTypeNode[0], scalar]);
}

/**
 * Type equality. Structs are nominal (node identity, and each struct schema caches one node),
 * everything else is structural, so two `arrayOf(f32, 4)` schemas are the same type.
 */
export function typesEqual(a: TypeNode, b: TypeNode): boolean {
  if (a === b) {
    return true;
  }
  if (typeof a === 'number' || typeof b === 'number') {
    return false;
  }
  const kind = a[0];
  if (kind !== b[0] || a.length !== b.length || kind === structKind) {
    return false;
  }
  if (kind === externalNameKind) {
    return a[1] === b[1];
  }
  for (let i = 1; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (x === y) continue;
    if (typeof x !== 'object' || typeof y !== 'object' || x === null || y === null) {
      return false;
    }
    if (!typesEqual(x as TypeNode, y as TypeNode)) {
      return false;
    }
  }
  return true;
}

// #endregion

// #region Conversion ranks

export const ACTION_NONE = 0;
export const ACTION_REF = 1;
export const ACTION_DEREF = 2;
export const ACTION_CAST = 3;
export const ACTION_ABSTRACT_CAST = 4;

/**
 * A conversion is packed into one integer, `rank * 8 + action`, so ranking allocates nothing.
 * The cast target is always the destination type, except for a cast to abstractFloat, which
 * lands on f32 (see `castTarget`).
 */
export const NO_CONVERSION = 0x7fffffff;

const pack = (rank: number, action: number) => rank * 8 + action;

export const rankOf = (conversion: number): number =>
  conversion === NO_CONVERSION ? Number.POSITIVE_INFINITY : conversion >>> 3;

export const actionOf = (conversion: number): number => conversion & 7;

export function castTarget(dest: TypeNode): TypeNode {
  return dest === abstractFloat ? f32 : dest;
}

function autoConversion(src: TypeNode, dest: TypeNode): number {
  if (src === dest) {
    return 0;
  }

  if (typeof src === 'number') {
    if (src === abstractFloat) {
      if (dest === f32) return pack(1, ACTION_NONE);
      if (dest === f16) return pack(2, ACTION_NONE);
    } else if (src === abstractInt) {
      if (dest === i32) return pack(3, ACTION_ABSTRACT_CAST);
      if (dest === u32) return pack(4, ACTION_ABSTRACT_CAST);
      if (dest === abstractFloat) return pack(5, ACTION_NONE);
      if (dest === f32) return pack(6, ACTION_NONE);
      if (dest === f16) return pack(7, ACTION_NONE);
    }
    return NO_CONVERSION;
  }

  if (typeof dest === 'number') {
    return NO_CONVERSION;
  }

  const kind = src[0];
  if (kind !== dest[0]) {
    return NO_CONVERSION;
  }

  if (kind >= vec2Kind && kind <= vec4Kind) {
    return autoConversion(src[1] as TypeNode, dest[1] as TypeNode);
  }

  if (kind >= mat2x2Kind && kind <= mat4x4Kind) {
    return src[1] === dest[1] ? 0 : NO_CONVERSION;
  }

  if (kind === structKind) {
    // Different struct types with the same props can be cast into one another
    return pack(1, ACTION_CAST);
  }

  if (kind === arrayKind) {
    // array<S, N> converts to array<T, N> when S converts to T (WGSL's ConversionRank)
    if (src[2] !== dest[2]) return NO_CONVERSION;
    return autoConversion(src[1] as TypeNode, dest[1] as TypeNode);
  }

  if (kind === ptrKind) {
    const srcInner = (src as PtrTypeNode)[2];
    const destInner = (dest as PtrTypeNode)[2];
    if (isBuffer(destInner) && src[1] === dest[1]) {
      // A buffer view can look at any memory in the same address space that's large enough
      const destSize = (destInner as readonly [number, number])[1];
      const srcSize = isBuffer(srcInner)
        ? (srcInner as readonly [number, number])[1]
        : byteSize(srcInner);
      return destSize === 0 || (srcSize !== 0 && destSize <= srcSize) ? 0 : NO_CONVERSION;
    }
  }

  return typesEqual(src, dest) ? 0 : NO_CONVERSION;
}

// f32, f16, i32, u32, bool. Indexed by `node - abstractInt`, -1 for the abstract scalars.
const primitivePreference = [-1, -1, 0, 2, 3, 1, 4];

function implicitConversion(src: TypeNode, dest: TypeNode, srcImplicitPtr: boolean): number {
  if (srcImplicitPtr && isPtr(src) && autoConversion(src[2], dest) !== NO_CONVERSION) {
    return pack(0, ACTION_DEREF);
  }

  if (isPtr(dest) && autoConversion(src, dest[2]) !== NO_CONVERSION) {
    return pack(1, ACTION_REF);
  }

  if (typeof src !== 'number' || typeof dest !== 'number') {
    return NO_CONVERSION;
  }

  const srcPref = primitivePreference[src - abstractInt] ?? -1;
  const destPref = primitivePreference[dest - abstractInt] ?? -1;
  if (srcPref >= 0 && destPref >= 0 && srcPref !== destPref) {
    return pack(destPref < srcPref ? 10 : 20, ACTION_CAST);
  }

  if ((src === u32 || src === i32) && dest === abstractFloat) {
    // Converting a float to an integer loses precision, so the common type is f32 instead
    return pack(1, ACTION_CAST);
  }

  if (src === abstractFloat) {
    if (dest === i32) return pack(2, ACTION_CAST);
    if (dest === u32) return pack(3, ACTION_CAST);
  }

  return NO_CONVERSION;
}

/**
 * Small integer ids for scalars, vectors and matrices, so their conversions are a table lookup.
 * 0..6 scalars (`node - abstractInt`), 8..31 vectors, 32..49 matrices, -1 for everything else.
 */
export function typeId(t: TypeNode): number {
  if (typeof t === 'number') {
    return t >= abstractInt && t <= bool ? t - abstractInt : -1;
  }
  const kind = t[0];
  if (kind >= vec2Kind && kind <= vec4Kind) {
    const scalar = t[1] as number;
    return scalar >= f32 && scalar <= bool
      ? 8 + (kind - vec2Kind) * 8 + (scalar - abstractInt)
      : -1;
  }
  if (kind >= mat2x2Kind && kind <= mat4x4Kind) {
    return 32 + (kind - mat2x2Kind) * 2 + (t[1] === f16 ? 1 : 0);
  }
  return -1;
}

const TYPE_IDS = 50;
let conversionTable: Int32Array | undefined;
const idToType: TypeNode[] = [];

function getConversionTable(): Int32Array {
  if (conversionTable) {
    return conversionTable;
  }
  for (let s = 0; s <= 6; s++) idToType[s] = (abstractInt + s) as TypeNode;
  for (let count = 2; count <= 4; count++) {
    for (let s = f32; s <= bool; s++) {
      const v = vecOf(count as 2 | 3 | 4, s as ScalarTypeNode);
      idToType[typeId(v)] = v;
    }
  }
  for (let c = 2; c <= 4; c++) {
    for (let r = 2; r <= 4; r++) {
      for (const s of [f32, f16] as const) {
        const m = matOf(c as 2 | 3 | 4, r as 2 | 3 | 4, s);
        idToType[typeId(m)] = m;
      }
    }
  }
  const table = new Int32Array(TYPE_IDS * TYPE_IDS * 2).fill(NO_CONVERSION);
  for (let a = 0; a < TYPE_IDS; a++) {
    const src = idToType[a];
    if (src === undefined) continue;
    for (let b = 0; b < TYPE_IDS; b++) {
      const dest = idToType[b];
      if (dest === undefined) continue;
      const auto = autoConversion(src, dest);
      table[(a * TYPE_IDS + b) * 2] = auto;
      table[(a * TYPE_IDS + b) * 2 + 1] =
        auto !== NO_CONVERSION ? auto : implicitConversion(src, dest, false);
    }
  }
  conversionTable = table;
  return table;
}

/**
 * The packed conversion from `src` to `dest`, or `NO_CONVERSION`.
 * `srcImplicitPtr` says whether `src` is a pointer that reads as its pointee (an implicit
 * pointer). That's a property of the expression, not of its type, so it's passed separately.
 */
export function conversion(
  src: TypeNode,
  dest: TypeNode,
  allowImplicit: boolean,
  srcImplicitPtr = false,
): number {
  const a = typeId(src);
  if (a >= 0) {
    const b = typeId(dest);
    if (b >= 0) {
      return getConversionTable()[(a * TYPE_IDS + b) * 2 + (allowImplicit ? 1 : 0)] as number;
    }
  }
  const auto = autoConversion(src, dest);
  if (auto !== NO_CONVERSION || !allowImplicit) {
    return auto;
  }
  return implicitConversion(src, dest, srcImplicitPtr);
}

/** Uncached conversion, used to check the table and to measure it. */
export function conversionUncached(
  src: TypeNode,
  dest: TypeNode,
  allowImplicit: boolean,
  srcImplicitPtr = false,
): number {
  const auto = autoConversion(src, dest);
  if (auto !== NO_CONVERSION || !allowImplicit) {
    return auto;
  }
  return implicitConversion(src, dest, srcImplicitPtr);
}

// #endregion

// #region Best conversion and unification

export interface BestConversion {
  /** Index of the winning candidate. */
  readonly candidateIndex: number;
  /** The type every operand ends up as. */
  readonly targetType: TypeNode;
  /** One packed conversion per operand (see `actionOf`). */
  readonly conversions: readonly number[];
  readonly hasImplicitConversions: boolean;
}

/** Like `bestConversion`, over candidates that are already unique, in one mode. */
export function findBest(
  types: readonly TypeNode[],
  candidates: readonly TypeNode[],
  allowImplicit: boolean,
  implicitPtrMask: number,
): BestConversion | undefined {
  let bestSum = Number.POSITIVE_INFINITY;
  let bestIndex = -1;
  let bestDest: TypeNode = 0 as TypeNode;

  for (let c = 0; c < candidates.length; c++) {
    const candidate = candidates[c] as TypeNode;
    let dest = candidate;
    let sum = 0;
    for (let i = 0; i < types.length; i++) {
      const conv = conversion(
        types[i] as TypeNode,
        candidate,
        allowImplicit,
        ((implicitPtrMask >>> i) & 1) === 1,
      );
      if (conv === NO_CONVERSION) {
        sum = Number.POSITIVE_INFINITY;
        break;
      }
      sum += conv >>> 3;
      const action = conv & 7;
      if (action === ACTION_CAST || action === ACTION_ABSTRACT_CAST) {
        dest = castTarget(candidate);
      }
    }
    // Ties keep the earlier candidate, so callers order their candidates by preference
    if (sum < bestSum) {
      bestSum = sum;
      bestIndex = c;
      bestDest = dest;
    }
  }

  if (bestIndex < 0) {
    return undefined;
  }

  const candidate = candidates[bestIndex] as TypeNode;
  const conversions: number[] = [];
  let hasImplicitConversions = false;
  for (let i = 0; i < types.length; i++) {
    const conv = conversion(
      types[i] as TypeNode,
      candidate,
      allowImplicit,
      ((implicitPtrMask >>> i) & 1) === 1,
    );
    conversions.push(conv);
    if ((conv & 7) === ACTION_CAST) hasImplicitConversions = true;
  }
  return { candidateIndex: bestIndex, targetType: bestDest, conversions, hasImplicitConversions };
}

function uniqueTypes(types: readonly TypeNode[]): TypeNode[] {
  const unique: TypeNode[] = [];
  outer: for (const t of types) {
    for (const u of unique) {
      if (typesEqual(t, u)) continue outer;
    }
    unique.push(t);
  }
  return unique;
}

/**
 * Picks the type that `types` convert to with the lowest total rank, among `candidates` (or
 * the types themselves), first without implicit conversions, then with them.
 * Bit `i` of `implicitPtrMask` marks operand `i` as an implicit pointer.
 */
export function bestConversion(
  types: readonly TypeNode[],
  candidates?: readonly TypeNode[],
  implicitPtrMask = 0,
): BestConversion | undefined {
  if (types.length === 0) return undefined;
  const unique = uniqueTypes(candidates ?? types);
  return (
    findBest(types, unique, false, implicitPtrMask) ??
    findBest(types, unique, true, implicitPtrMask)
  );
}

/**
 * Unifies operand types. Vectors and matrices keep their own type, every other operand
 * takes the common type. Mirrors `unify` in `conversion.ts`.
 */
export function unify(
  types: readonly TypeNode[],
  restrictTo?: readonly TypeNode[],
): TypeNode[] | undefined {
  const best = bestConversion(types, restrictTo);
  if (!best) return undefined;
  return types.map((t) => (isVector(t) || isMatrix(t) ? t : best.targetType));
}

/** Like `unify`, without implicit conversions. */
export function unifyStrict(
  types: readonly TypeNode[],
  restrictTo?: readonly TypeNode[],
): TypeNode[] | undefined {
  const best = findBest(types, uniqueTypes(restrictTo ?? types), false, 0);
  if (!best) return undefined;
  return types.map((t) => (isVector(t) || isMatrix(t) ? t : best.targetType));
}

/** abstractFloat becomes f32 and abstractInt becomes i32, everything else stays. */
export function concretize(t: TypeNode): TypeNode {
  return t === abstractFloat ? f32 : t === abstractInt ? i32 : t;
}

// #endregion

// #region Operators and std signatures

export interface Signature {
  readonly argTypes: readonly TypeNode[];
  readonly returnType: TypeNode;
}

export class SignatureError extends Error {}

const anyFloatPrimitive: readonly TypeNode[] = [f32, f16, abstractFloat];

interface BinaryOptions {
  readonly matVecProduct?: boolean;
  readonly noMat?: boolean;
  readonly restrict?: readonly TypeNode[];
}

function isComposite(t: TypeNode): boolean {
  return typeof t === 'object' && t[0] >= vec2Kind && t[0] <= mat4x4Kind;
}

function binarySignature(lhs: TypeNode, rhs: TypeNode, opts: BinaryOptions): Signature {
  if (opts.noMat && (isMatrix(lhs) || isMatrix(rhs))) {
    throw new SignatureError('matrices not supported');
  }
  const lhsC = isComposite(lhs);
  const rhsC = isComposite(rhs);

  if (!lhsC && !rhsC) {
    const unified = unify([lhs, rhs], opts.restrict);
    if (!unified) throw new SignatureError('incompatible scalar types');
    return { argTypes: unified, returnType: unified[0] as TypeNode };
  }

  if (lhsC && rhsC) {
    if (opts.matVecProduct && isVector(lhs) !== isVector(rhs)) {
      return { argTypes: [lhs, rhs], returnType: isVector(lhs) ? lhs : rhs };
    }
    if (!typesEqual(lhs, rhs)) throw new SignatureError('operands must have the same type');
    return { argTypes: [lhs, rhs], returnType: lhs };
  }

  const scalar = lhsC ? rhs : lhs;
  const composite = lhsC ? lhs : rhs;
  const unified = unify([scalar], [primitiveOf(composite)]);
  if (!unified) throw new SignatureError('scalar not convertible to the component type');
  return {
    argTypes: lhsC ? [lhs, unified[0] as TypeNode] : [unified[0] as TypeNode, rhs],
    returnType: composite,
  };
}

const arithmeticOptions: BinaryOptions = {};
const mulOptions: BinaryOptions = { matVecProduct: true };
const divOptions: BinaryOptions = { noMat: true, restrict: anyFloatPrimitive };

/** `+` and `-` (and `std.add`, `std.sub`). */
export function addSignature(lhs: TypeNode, rhs: TypeNode): Signature {
  return binarySignature(lhs, rhs, arithmeticOptions);
}

/** `*` and `std.mul`. */
export function mulSignature(lhs: TypeNode, rhs: TypeNode): Signature {
  return binarySignature(lhs, rhs, mulOptions);
}

/** `/`, `%`, `std.div` and `std.mod`. */
export function divSignature(lhs: TypeNode, rhs: TypeNode): Signature {
  return binarySignature(lhs, rhs, divOptions);
}

/** Unary `-` and `std.neg`. */
export function negSignature(arg: TypeNode): Signature {
  if (primitiveOf(arg) === u32) {
    throw new SignatureError('unary - cannot be applied to unsigned integers');
  }
  return { argTypes: [arg], returnType: arg };
}

const intVecs: readonly TypeNode[] = [
  vecOf(2, i32),
  vecOf(3, i32),
  vecOf(4, i32),
  vecOf(2, u32),
  vecOf(3, u32),
  vecOf(4, u32),
];

/** `std.bitShiftLeft` and `std.bitShiftRight`. */
export function bitShiftSignature(lhs: TypeNode, rhs: TypeNode): Signature {
  const lhsUnified = unify([lhs], intVecs)?.[0];
  if (!lhsUnified || !isVector(lhsUnified)) {
    throw new SignatureError('expected an integer vector');
  }
  const vecU = vecOf(componentCount(lhsUnified), u32);
  const rhsUnified = unify([rhs], [u32, vecU])?.[0];
  if (!rhsUnified) throw new SignatureError('expected u32 or an unsigned vector');
  return { argTypes: [lhsUnified, rhsUnified], returnType: lhsUnified };
}

/** The right-hand side target of `<<` and `>>` operators, given the left-hand side. */
export function shiftAmountType(lhs: TypeNode): TypeNode {
  return isVector(lhs) ? vecOf(componentCount(lhs), u32) : u32;
}

/** Result type of an operator applied to already converted operands. */
export function operatorResultType(op: string, lhs: TypeNode, rhs?: TypeNode): TypeNode {
  if (rhs === undefined) {
    return op === '!' ? bool : lhs;
  }
  switch (op) {
    case '===':
    case '!==':
    case '==':
    case '!=':
    case '<':
    case '<=':
    case '>':
    case '>=':
    case '&&':
    case '||':
      return bool;
    case '=':
      return rhs;
    default:
      return lhs;
  }
}

/** Comparisons take numeric scalars, equality also takes booleans. */
export function comparisonOperandsValid(lhs: TypeNode, rhs: TypeNode, equality: boolean): boolean {
  return (
    (isNumericScalar(lhs) && isNumericScalar(rhs)) || (equality && lhs === bool && rhs === bool)
  );
}

export function unaryIdentitySignature(arg: TypeNode): Signature {
  return { argTypes: [arg], returnType: arg };
}

export function variadicUnifySignature(args: readonly TypeNode[]): Signature {
  const unified = unify(args) ?? args;
  return { argTypes: unified, returnType: unified[0] as TypeNode };
}

export function unifyRestrictedSignature(
  args: readonly TypeNode[],
  restrict: readonly TypeNode[],
): Signature {
  const unified = unify(args, restrict);
  if (!unified) throw new SignatureError('no matching overload');
  return { argTypes: unified, returnType: unified[0] as TypeNode };
}

/** `length` and `distance`: float arguments, a scalar result of the same precision. */
export function floatReductionSignature(
  args: readonly TypeNode[],
  restrict: readonly TypeNode[],
): Signature {
  const unified = unify(args, restrict);
  if (!unified) throw new SignatureError('no matching overload');
  return {
    argTypes: unified,
    returnType: primitiveOf(unified[0] as TypeNode) === f16 ? f16 : f32,
  };
}

export function dotSignature(args: readonly TypeNode[]): Signature {
  return { argTypes: args, returnType: primitiveOf(args[0] as TypeNode) };
}

/** `mix`: a vector blend may take a scalar factor of the vector's component type. */
export function mixSignature(args: readonly TypeNode[]): Signature {
  const [e1, e2, e3] = args as [TypeNode, TypeNode, TypeNode];
  if (isVector(e1) && !isVector(e3)) {
    const factor = unify([e3], [e1[1] as TypeNode]);
    if (!factor) throw new SignatureError('no matching overload');
    return { argTypes: [e1, e2, factor[0] as TypeNode], returnType: e1 };
  }
  return unifyRestrictedSignature(args, anyFloat);
}

/** Candidate sets used by the std signatures, built from the canonical nodes. */
export const anyFloat: readonly TypeNode[] = [
  f32,
  f16,
  abstractFloat,
  vecOf(2, f32),
  vecOf(3, f32),
  vecOf(4, f32),
  vecOf(2, f16),
  vecOf(3, f16),
  vecOf(4, f16),
];
export const anyFloatVec: readonly TypeNode[] = anyFloat.slice(3);
export const anyConcreteInteger: readonly TypeNode[] = [i32, u32, ...intVecs];

/**
 * Argument targets of a scalar, vector or matrix constructor call. Mirrors the schemas'
 * `argTypes`: scalar casts keep their argument, vector (and, for matrices, matrix) arguments are
 * passed through, and scalars convert to the component type.
 */
export function constructorArgTypes(target: TypeNode, args: readonly TypeNode[]): TypeNode[] {
  if (typeof target === 'number') {
    // Scalar casts take their argument as is, e.g. `u32(1.5)` or `f32(x)`
    return args.slice();
  }
  const scalar = primitiveOf(target);
  const matrix = isMatrix(target);
  return args.map((arg) => (isVector(arg) || (matrix && isMatrix(arg)) ? arg : scalar));
}

/**
 * Whether the components of `args` add up to a valid `target` constructor call, following
 * the WGSL overloads (zero value, splat, component-wise, or a same-shape conversion).
 */
export function constructorArityValid(target: TypeNode, args: readonly TypeNode[]): boolean {
  if (args.length === 0) return true;
  const expected = isVector(target)
    ? componentCount(target)
    : isMatrix(target)
      ? matrixColumns(target) * matrixRows(target)
      : 1;
  if (args.length === 1) {
    const arg = args[0] as TypeNode;
    if (isMatrix(target)) return isMatrix(arg) && arg[0] === target[0];
    return isScalar(arg) || (isVector(arg) && componentCount(arg) === expected);
  }
  let total = 0;
  for (const arg of args) {
    if (isScalar(arg)) total += 1;
    else if (isVector(arg)) total += componentCount(arg);
    else return false;
  }
  return total === expected || (isMatrix(target) && args.length === matrixColumns(target));
}

// #endregion

// #region Access

const SWIZZLE_RE = /^[xyzw]{1,4}$|^[rgba]{1,4}$/;

export function isValidSwizzle(prop: string): boolean {
  return SWIZZLE_RE.test(prop);
}

/** The type of `vector.<swizzle>` with `length` components. */
export function swizzleType(vector: VectorTypeNode, length: number): TypeNode {
  const scalar = vector[1] as ScalarTypeNode;
  return length === 1 ? scalar : vecOf(length as 2 | 3 | 4, scalar);
}

/** The type of `vector[i]` with a runtime index. */
export function vectorElementType(vector: VectorTypeNode): TypeNode {
  return vector[1] as TypeNode;
}

/** The type of `matrix.columns[i]`. */
export function matrixColumnType(matrix: MatrixTypeNode): TypeNode {
  return vecOf(matrixRows(matrix), matrix[1] as ScalarTypeNode);
}

/** The struct behind a struct or intrinsic struct node, otherwise `undefined`. */
export function structOf(t: TypeNode): StructTypeNode | undefined {
  if (typeof t !== 'object') return undefined;
  if (t[0] === structKind) return t as StructTypeNode;
  if (t[0] === intrinsicTypeKind) return structOf(t[1] as TypeNode);
  return undefined;
}

/** The type of `struct.<name>`, or `undefined` if there's no such member. */
export function memberType(struct: StructTypeNode, name: string): TypeNode | undefined {
  const members = struct[2];
  for (let i = 0; i < members.length; i++) {
    const member = members[i] as StructTypeNode[2][number];
    if (member[0] === name) return member[1];
  }
  return undefined;
}

/** Strips one level of pointer (references read as their pointee). */
export function derefType(t: TypeNode): TypeNode {
  return isPtr(t) ? t[2] : t;
}

/** The type of `target[index]`, or `undefined` if `target` can't be indexed at runtime. */
export function indexType(target: TypeNode): TypeNode | undefined {
  const t = derefType(target);
  if (typeof t === 'number') return undefined;
  const kind = t[0];
  if (kind === arrayKind) return t[1] as TypeNode;
  if (kind >= vec2Kind && kind <= vec4Kind) return t[1] as TypeNode;
  return undefined;
}

/** `array.length`: u32 at runtime for runtime-sized arrays, otherwise a comptime abstractInt. */
export function arrayLengthType(array: ArrayTypeNode): TypeNode {
  return array[2] === 0 ? u32 : abstractInt;
}

/** The pointer type of `&value` for a value that lives in `space`. */
export function pointerTo(inner: TypeNode, space: AddressSpace, access: AccessMode): PtrTypeNode {
  return [ptrKind, space, inner, access];
}

// #endregion

// #region Layout

/** Alignment in bytes, per the WGSL spec (`AlignOf`). */
export function alignOf(t: TypeNode): number {
  if (typeof t === 'number') {
    return t === f16 ? 2 : 4;
  }
  const kind = t[0];
  if (kind >= vec2Kind && kind <= vec4Kind) {
    const s = alignOf(t[1] as TypeNode);
    return kind === vec2Kind ? 2 * s : 4 * s;
  }
  if (kind >= mat2x2Kind && kind <= mat4x4Kind) {
    return alignOf(vecOf(matrixRows(t as MatrixTypeNode), t[1] as ScalarTypeNode));
  }
  if (kind === arrayKind) return alignOf(t[1] as TypeNode);
  if (kind === atomicKind) return 4;
  if (kind === bufferKind) return 1;
  if (kind === intrinsicTypeKind) return alignOf(t[1] as TypeNode);
  if (kind === structKind) {
    let align = 1;
    for (const [, type, attributes] of (t as StructTypeNode)[2]) {
      let memberAlign = alignOf(type);
      for (const attr of attributes) {
        if (typeof attr === 'object' && attr[0] === alignKind) memberAlign = attr[1] as number;
      }
      if (memberAlign > align) align = memberAlign;
    }
    return align;
  }
  throw new Error(`No alignment for type node ${JSON.stringify(t)}`);
}

/** Size in bytes, per the WGSL spec (`SizeOf`). Runtime-sized arrays have a size of `NaN`. */
export function sizeOf(t: TypeNode): number {
  if (typeof t === 'number') {
    return t === f16 ? 2 : 4;
  }
  const kind = t[0];
  if (kind >= vec2Kind && kind <= vec4Kind) {
    return componentCount(t as VectorTypeNode) * sizeOf(t[1] as TypeNode);
  }
  if (kind >= mat2x2Kind && kind <= mat4x4Kind) {
    const column = vecOf(matrixRows(t as MatrixTypeNode), t[1] as ScalarTypeNode);
    return matrixColumns(t as MatrixTypeNode) * roundUp(sizeOf(column), alignOf(column));
  }
  if (kind === arrayKind) {
    const element = t[1] as TypeNode;
    const count = t[2] as number;
    return count === 0 ? Number.NaN : count * roundUp(sizeOf(element), alignOf(element));
  }
  if (kind === atomicKind) return 4;
  if (kind === bufferKind) return (t[1] as number) === 0 ? Number.NaN : (t[1] as number);
  if (kind === intrinsicTypeKind) return sizeOf(t[1] as TypeNode);
  if (kind === structKind) {
    let offset = 0;
    let align = 1;
    for (const [, type, attributes] of (t as StructTypeNode)[2]) {
      let memberAlign = alignOf(type);
      let memberSize = sizeOf(type);
      for (const attr of attributes) {
        if (typeof attr !== 'object') continue;
        if (attr[0] === alignKind) memberAlign = attr[1] as number;
        else if (attr[0] === sizeKind) memberSize = attr[1] as number;
      }
      offset = roundUp(offset, memberAlign) + memberSize;
      if (memberAlign > align) align = memberAlign;
    }
    return roundUp(offset, align);
  }
  throw new Error(`No size for type node ${JSON.stringify(t)}`);
}

/** Byte size for buffer views, 0 for runtime-sized types and types without a layout. */
function byteSize(t: TypeNode): number {
  try {
    const size = sizeOf(t);
    return Number.isNaN(size) ? 0 : size;
  } catch {
    return 0;
  }
}

function roundUp(value: number, modulo: number): number {
  return Math.ceil(value / modulo) * modulo;
}

// #endregion
