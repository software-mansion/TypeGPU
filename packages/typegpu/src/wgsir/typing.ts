/**
 * Type rules over IR type nodes only (no schemas), for the generator: categories, equality,
 * conversion ranks, best conversion, unification, operator and constructor signatures, access
 * and pointer types. Follows WGSL, except where a TypeGPU rule says otherwise (noted on each).
 *
 * Whether a pointer reads as its pointee (an implicit pointer) is a property of the expression,
 * not of its type, so the functions that need it take it as an argument.
 */
import {
  abstractFloat,
  abstractInt,
  arrayKind,
  atomicKind,
  bufferKind,
  bool,
  f16,
  f32,
  i32,
  intrinsicTypeKind,
  memberKind,
  swizzleKind,
  indexKind,
  unaryKind,
  globalVarKind,
  type ExprNode,
  mat2x2Kind,
  mat4x4Kind,
  ptrKind,
  structKind,
  texture1dKind,
  textureStorage3dKind,
  u32,
  unknownType,
  vec2Kind,
  vec4Kind,
  type AccessMode,
  type AddressSpace,
  type ArrayTypeNode,
  type MatrixTypeNode,
  type PtrTypeNode,
  type StructTypeNode,
  type TypeNode,
  type VectorTypeNode,
} from './index.ts';
import { matOf, vecOf } from './typeNodes.ts';

type Component = VectorTypeNode[1];
type Dim = 2 | 3 | 4;

// #region Categories

/** abstractInt, abstractFloat, f32, i32, u32 or f16 (contiguous, see `index.ts`). */
export function isNumericScalar(t: TypeNode): boolean {
  return typeof t === 'number' && t >= abstractInt && t <= f16;
}

/** A numeric scalar or bool. */
export function isScalar(t: TypeNode): t is Component {
  return typeof t === 'number' && t >= abstractInt && t <= bool;
}

/** abstractFloat, f32 or f16. */
export function isFloatScalar(t: TypeNode): boolean {
  return t === f32 || t === f16 || t === abstractFloat;
}

/** abstractInt, i32 or u32. */
export function isIntegerScalar(t: TypeNode): boolean {
  return t === i32 || t === u32 || t === abstractInt;
}

/** An abstract scalar, or a vector or matrix of one. */
export function isAbstract(t: TypeNode): boolean {
  const c = componentOf(t);
  return c === abstractInt || c === abstractFloat;
}

/** `vecN<T>`, concrete or abstract. */
export function isVector(t: TypeNode): t is VectorTypeNode {
  return typeof t === 'object' && t[0] >= vec2Kind && t[0] <= vec4Kind;
}

/** `matCxR<T>`, concrete or abstract. */
export function isMatrix(t: TypeNode): t is MatrixTypeNode {
  return typeof t === 'object' && t[0] >= mat2x2Kind && t[0] <= mat4x4Kind;
}

/** A struct node (not an intrinsic one, see `structOf`). */
export function isStruct(t: TypeNode): t is StructTypeNode {
  return typeof t === 'object' && t[0] === structKind;
}

/** `array<T, N>`, fixed, override-sized or runtime-sized. */
export function isArray(t: TypeNode): t is ArrayTypeNode {
  return typeof t === 'object' && t[0] === arrayKind;
}

/** `ptr<AS, T, AM>`. */
export function isPtr(t: TypeNode): t is PtrTypeNode {
  return typeof t === 'object' && t[0] === ptrKind;
}

/** `atomic<T>`. */
export function isAtomic(t: TypeNode): boolean {
  return typeof t === 'object' && t[0] === atomicKind;
}

/** The scalar of a scalar, vector or matrix (abstract ones included), otherwise `undefined`. */
export function componentOf(t: TypeNode): Component | undefined {
  if (typeof t === 'number') {
    return t >= abstractInt && t <= bool ? (t as Component) : undefined;
  }
  return isComposite(t) ? (t as VectorTypeNode)[1] : undefined;
}

/** N of `vecN<T>`. */
export function componentCount(t: VectorTypeNode): Dim {
  return (t[0] - vec2Kind + 2) as Dim;
}

/** C of `matCxR<T>`. */
export function matrixColumns(t: MatrixTypeNode): Dim {
  return ((((t[0] - mat2x2Kind) / 3) | 0) + 2) as Dim;
}

/** R of `matCxR<T>`. */
export function matrixRows(t: MatrixTypeNode): Dim {
  return (((t[0] - mat2x2Kind) % 3) + 2) as Dim;
}

function isComposite(t: TypeNode): boolean {
  return typeof t === 'object' && t[0] >= vec2Kind && t[0] <= mat4x4Kind;
}

/** The component of a vector or matrix, the type itself otherwise. */
function primitiveOf(t: TypeNode): TypeNode {
  return isComposite(t) ? (t as VectorTypeNode)[1] : t;
}

/** The same vector or matrix shape with another component. */
function withComponent(t: VectorTypeNode | MatrixTypeNode, component: Component): TypeNode {
  return isVector(t)
    ? vecOf(componentCount(t), component)
    : matOf(matrixColumns(t), matrixRows(t), component as MatrixTypeNode[1]);
}

// #endregion

// #region Equality

/**
 * Type equality. Hot call sites check `a === b` inline first, which settles scalars and the
 * shared vector and matrix nodes (`vecOf`, `matOf`). Structs are nominal (node identity). Array
 * counts that are expressions are equal only as the same node, so `array<f32, n>` with one
 * override `n` is one type. External names compare by identifier. Everything else is structural.
 */
export function typesEqual(a: TypeNode, b: TypeNode): boolean {
  if (a === b) {
    return true;
  }
  if (typeof a === 'number' || typeof b === 'number') {
    return false;
  }
  const kind = a[0];
  if (kind !== b[0] || kind === structKind) {
    return false;
  }
  if (kind === atomicKind) return typesEqual(a[1], b[1] as TypeNode);
  if (kind === arrayKind) {
    const x = a[1];
    const y = (b as ArrayTypeNode)[1];
    return a[2] === b[2] && (x === y || typesEqual(x, y));
  }
  if (kind === ptrKind) {
    const x = a[2];
    const y = (b as PtrTypeNode)[2];
    return a[1] === b[1] && a[3] === b[3] && (x === y || typesEqual(x, y));
  }
  if (kind === intrinsicTypeKind) {
    const x = a[1];
    const y = b[1] as TypeNode;
    // Intrinsic structs are language types, named by the spec
    return isStruct(x) && isStruct(y) ? x[1] === y[1] : typesEqual(x, y);
  }
  // The remaining kinds only hold bare numbers and strings
  if (a.length !== b.length) {
    return false;
  }
  for (let i = 1; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * Accessors accept independently constructed schemas of the same structure (e.g. two
 * calls of a runtime-sized struct factory). Only the outer array may vary in length.
 * This rule does not make the provided and expected types interchangeable in WGSL.
 */
export function matchesAccessor(expected: TypeNode, provided: TypeNode): boolean {
  if (isArray(expected) && expected[2] === 0 && isArray(provided)) {
    expected = expected[1];
    provided = provided[1];
  }
  if (typesEqual(expected, provided)) return true;

  const pairs: [TypeNode, TypeNode][] = [[expected, provided]];
  const seen = new Map<StructTypeNode, Set<StructTypeNode>>();
  for (const [a, b] of pairs) {
    if (a === b) continue;
    if (isArray(a) && isArray(b) && a[2] === b[2]) {
      pairs.push([a[1], b[1]]);
    } else if (isStruct(a) && isStruct(b)) {
      if (a[2].length !== b[2].length) return false;
      const matches = seen.get(a) ?? new Set();
      if (matches.has(b)) continue;
      seen.set(a, matches.add(b));
      for (const [i, [key, type, attrs]] of a[2].entries()) {
        const other = b[2][i];
        if (!other || key !== other[0] || attrs.length !== other[2].length) return false;
        for (const attr of attrs) {
          if (
            !other[2].some(
              (candidate) =>
                attr === candidate ||
                (typeof attr === 'object' &&
                  typeof candidate === 'object' &&
                  attr.length === candidate.length &&
                  attr.every((part, j) => part === candidate[j])),
            )
          )
            return false;
        }
        pairs.push([type, other[1]]);
      }
    } else if (!typesEqual(a, b)) {
      return false;
    }
  }
  return true;
}

// #endregion

// #region Conversion

/** The value is used as is. */
export const ACTION_NONE = 0;
/** The value is turned into a pointer to it. */
export const ACTION_REF = 1;
/** An implicit pointer is read through. */
export const ACTION_DEREF = 2;
/** A cast the user didn't write (e.g. `i32` to `f32`), worth a warning. */
export const ACTION_CAST = 3;
/** An abstract integer becomes concrete, which is always exact. */
export const ACTION_ABSTRACT_CAST = 4;

/** No conversion exists. Larger than every packed conversion. */
export const NO_CONVERSION = 0x7fffffff;

const pack = (rank: number, action: number) => rank * 8 + action;

/** The rank of a packed conversion (lower is better), `Infinity` for `NO_CONVERSION`. */
export const rankOf = (conversion: number): number =>
  conversion === NO_CONVERSION ? Number.POSITIVE_INFINITY : conversion >>> 3;

/** The action of a packed conversion, one of the `ACTION_*` constants. */
export const actionOf = (conversion: number): number => conversion & 7;

/** The type a cast to `dest` lands on: a cast never produces an abstractFloat, it gives f32. */
export function castTarget(dest: TypeNode): TypeNode {
  return dest === abstractFloat ? f32 : dest;
}

function autoConversion(src: TypeNode, dest: TypeNode): number {
  if (src === dest) {
    return src === unknownType ? NO_CONVERSION : 0;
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

  if (kind >= vec2Kind && kind <= mat4x4Kind) {
    // vecN<S> to vecN<T> and matCxR<S> to matCxR<T> rank like S to T
    return autoConversion(src[1] as TypeNode, dest[1] as TypeNode);
  }

  if (kind === structKind) {
    // TypeGPU rule: one struct casts into another member by member, which fails later if the
    // members don't match. WGSL has no struct conversions.
    return pack(1, ACTION_CAST);
  }

  if (kind === arrayKind) {
    // array<S, N> converts to array<T, N> with the rank of S to T, and N must be the same
    if (src[2] !== dest[2]) return NO_CONVERSION;
    const element = src[1];
    const destElement = (dest as ArrayTypeNode)[1];
    if (element === destElement) return 0;
    const conv = autoConversion(element, destElement);
    return (conv & 7) === ACTION_CAST ? NO_CONVERSION : conv;
  }

  // A buffer parameter may require a smaller prefix, or leave its size unspecified.
  if (kind === ptrKind && isPtr(dest) && src[1] === dest[1] && src[3] === dest[3]) {
    const from = bufferSize(src[2]);
    const to = bufferSize(dest[2]);
    if (from !== undefined && to === 0) return 0;
    if (typeof from === 'number' && typeof to === 'number' && from >= to) return 0;
  }

  return typesEqual(src, dest) ? 0 : NO_CONVERSION;
}

function bufferSize(type: TypeNode) {
  return typeof type === 'object' && type[0] === bufferKind ? type[1] : undefined;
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

  // TypeGPU rule: only scalars convert implicitly, vectors don't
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
 * The packed conversion (`rank * 8 + action`) from `src` to `dest`, or `NO_CONVERSION`.
 * `allowImplicit` also allows the conversions TypeGPU inserts that WGSL doesn't have (scalar
 * casts, taking a reference, reading an implicit pointer).
 */
export function conversion(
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

/**
 * The loose rule of the old generator: arrays, pointers, atomics and textures of the same kind
 * convert into each other with rank 0, whatever their parameters. WGSL doesn't allow that. Three
 * places depend on it: `arrayLength`'s signature (a pointer in another address space), pointer
 * parameters given a pointer in another address space, and nested comptime arrays with no common
 * element type. Use it as a fallback where `conversion` says no, until those places are fixed.
 */
export function legacyTagCompatible(src: TypeNode, dest: TypeNode): boolean {
  if (typeof src !== 'object' || typeof dest !== 'object' || src[0] !== dest[0]) {
    return false;
  }
  const kind = src[0];
  return (
    kind === arrayKind ||
    kind === ptrKind ||
    kind === atomicKind ||
    (kind >= texture1dKind && kind <= textureStorage3dKind)
  );
}

/** The result of `convertTo` and `bestConversion`. */
export interface BestConversion {
  /** Index of the winning candidate. */
  readonly candidateIndex: number;
  /** The type every operand ends up as. */
  readonly targetType: TypeNode;
  /** One packed conversion per operand (see `actionOf`). */
  readonly conversions: readonly number[];
  /** Whether any operand needs a cast the user didn't write. */
  readonly hasImplicitConversions: boolean;
}

const isPtrBit = (mask: number, i: number) => ((mask >>> i) & 1) === 1;

function conversionsTo(
  types: readonly TypeNode[],
  candidate: TypeNode,
  candidateIndex: number,
  allowImplicit: boolean,
  implicitPtrMask: number,
): BestConversion {
  const conversions: number[] = [];
  let hasImplicitConversions = false;
  let targetType = candidate;
  for (let i = 0; i < types.length; i++) {
    const conv = conversion(
      types[i] as TypeNode,
      candidate,
      allowImplicit,
      isPtrBit(implicitPtrMask, i),
    );
    conversions.push(conv);
    const action = conv & 7;
    if (action === ACTION_CAST) hasImplicitConversions = true;
    if (action === ACTION_CAST || action === ACTION_ABSTRACT_CAST) {
      targetType = castTarget(candidate);
    }
  }
  return { candidateIndex, targetType, conversions, hasImplicitConversions };
}

function findBest(
  types: readonly TypeNode[],
  candidates: readonly TypeNode[],
  allowImplicit: boolean,
  implicitPtrMask: number,
): BestConversion | undefined {
  let bestSum = Number.POSITIVE_INFINITY;
  let bestIndex = -1;

  for (let c = 0; c < candidates.length; c++) {
    const candidate = candidates[c] as TypeNode;
    let sum = 0;
    for (let i = 0; i < types.length; i++) {
      const conv = conversion(
        types[i] as TypeNode,
        candidate,
        allowImplicit,
        isPtrBit(implicitPtrMask, i),
      );
      if (conv === NO_CONVERSION) {
        sum = Number.POSITIVE_INFINITY;
        break;
      }
      sum += conv >>> 3;
    }
    // Ties keep the earlier candidate, so callers order their candidates by preference
    if (sum < bestSum) {
      bestSum = sum;
      bestIndex = c;
    }
  }

  return bestIndex < 0
    ? undefined
    : conversionsTo(
        types,
        candidates[bestIndex] as TypeNode,
        bestIndex,
        allowImplicit,
        implicitPtrMask,
      );
}

function uniqueTypes(types: readonly TypeNode[]): TypeNode[] {
  const unique: TypeNode[] = [];
  outer: for (const t of types) {
    for (const u of unique) {
      if (t === u || typesEqual(t, u)) continue outer;
    }
    unique.push(t);
  }
  return unique;
}

/**
 * How every operand converts to one `target`, first without implicit conversions, then with
 * them. Bit `i` of `implicitPtrMask` marks operand `i` as an implicit pointer.
 */
export function convertTo(
  types: readonly TypeNode[],
  target: TypeNode,
  implicitPtrMask = 0,
): BestConversion | undefined {
  for (const allowImplicit of [false, true]) {
    const result = conversionsTo(types, target, 0, allowImplicit, implicitPtrMask);
    if (!result.conversions.includes(NO_CONVERSION)) return result;
  }
  return undefined;
}

/**
 * The type `types` convert to with the lowest total rank, among `candidates` (or the types
 * themselves), first without implicit conversions, then with them. Earlier candidates win ties.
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

// #endregion

// #region Unification

/**
 * The types operands take to meet: vectors and matrices keep their own type, every other operand
 * takes the best common type (implicit conversions allowed). `undefined` if there is none.
 */
export function unify(
  types: readonly TypeNode[],
  restrictTo?: readonly TypeNode[],
): TypeNode[] | undefined {
  const best = bestConversion(types, restrictTo);
  if (!best) return undefined;
  return types.map((t) => (isComposite(t) ? t : best.targetType));
}

/** Like `unify`, without implicit conversions. */
export function unifyStrict(
  types: readonly TypeNode[],
  restrictTo?: readonly TypeNode[],
): TypeNode[] | undefined {
  const best = findBest(types, uniqueTypes(restrictTo ?? types), false, 0);
  if (!best) return undefined;
  return types.map((t) => (isComposite(t) ? t : best.targetType));
}

/**
 * The concrete type an abstract value takes when nothing else decides (WGSL's concretization):
 * abstractInt becomes i32, abstractFloat f32, also inside vectors, matrices and arrays.
 */
export function concretize(t: TypeNode): TypeNode {
  if (typeof t === 'number') {
    return t === abstractFloat ? f32 : t === abstractInt ? i32 : t;
  }
  if (isComposite(t)) {
    const c = (t as VectorTypeNode)[1];
    return c === abstractInt || c === abstractFloat
      ? withComponent(t as VectorTypeNode, c === abstractInt ? i32 : f32)
      : t;
  }
  if (t[0] === intrinsicTypeKind && isStruct(t[1]) && t[1][1]?.endsWith('_abstract')) {
    const [, name, fields] = t[1];
    return [
      intrinsicTypeKind,
      [
        structKind,
        name.slice(0, -8) + 'f32',
        fields.map(([field, type, attrs]) => [field, concretize(type), attrs]),
      ],
    ];
  }
  if (t[0] === arrayKind) {
    const element = concretize(t[1]);
    return element === t[1] ? t : [arrayKind, element, t[2]];
  }
  return t;
}

// #endregion

// #region Operators

/** The types arguments convert to, and the result type. */
export interface Signature {
  readonly argTypes: readonly TypeNode[];
  readonly returnType: TypeNode;
}

/** Thrown when no overload accepts the argument types. */
export class SignatureError extends Error {}

/** The common component of two components, without implicit conversions. */
function commonComponent(a: TypeNode, b: TypeNode): Component | undefined {
  if (a === b) return a as Component;
  return findBest([a, b], [a, b], false, 0)?.targetType as Component | undefined;
}

interface ArithmeticOptions {
  /** `*`: matrix times vector, vector times matrix and matrix times matrix. */
  readonly products?: boolean;
  readonly noMat?: boolean;
  /** Candidates for two scalar operands. */
  readonly restrict?: readonly TypeNode[];
}

function arithmetic(lhs: TypeNode, rhs: TypeNode, opts: ArithmeticOptions): Signature {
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
    if (opts.products && (isMatrix(lhs) || isMatrix(rhs))) {
      return product(
        lhs as VectorTypeNode | MatrixTypeNode,
        rhs as VectorTypeNode | MatrixTypeNode,
      );
    }
    const l = lhs as VectorTypeNode | MatrixTypeNode;
    const r = rhs as VectorTypeNode | MatrixTypeNode;
    const component = l[0] === r[0] ? commonComponent(l[1], r[1]) : undefined;
    if (component === undefined) throw new SignatureError('operands must have the same type');
    const t = withComponent(l, component);
    return { argTypes: [t, t], returnType: t };
  }

  // A scalar meets a vector or matrix
  const scalar = lhsC ? rhs : lhs;
  let composite = (lhsC ? lhs : rhs) as VectorTypeNode;
  if (isAbstract(composite)) {
    const common = bestConversion([scalar, composite[1]], undefined)?.targetType;
    if (common === undefined || !isScalar(common)) {
      throw new SignatureError('scalar not convertible to the component type');
    }
    composite = withComponent(composite, common) as VectorTypeNode;
  }
  const unified = unify([scalar], [composite[1]]);
  if (!unified) throw new SignatureError('scalar not convertible to the component type');
  const s = unified[0] as TypeNode;
  return { argTypes: lhsC ? [composite, s] : [s, composite], returnType: composite };
}

/**
 * `matCxR * vecC` is `vecR`, `vecR * matCxR` is `vecC`, `matKxR * matCxK` is `matCxR`, with one
 * component type.
 */
function product(
  lhs: VectorTypeNode | MatrixTypeNode,
  rhs: VectorTypeNode | MatrixTypeNode,
): Signature {
  const component = commonComponent(lhs[1], rhs[1]);
  if (component === undefined || !isFloatScalar(component)) {
    throw new SignatureError('operands must have the same float component type');
  }
  const c = component as MatrixTypeNode[1];
  let result: TypeNode;
  if (isMatrix(lhs) && isMatrix(rhs)) {
    if (matrixColumns(lhs) !== matrixRows(rhs)) throw new SignatureError('dimension mismatch');
    result = matOf(matrixColumns(rhs), matrixRows(lhs), c);
  } else if (isMatrix(lhs)) {
    if (matrixColumns(lhs) !== componentCount(rhs as VectorTypeNode)) {
      throw new SignatureError('dimension mismatch');
    }
    result = vecOf(matrixRows(lhs), c);
  } else {
    const m = rhs as MatrixTypeNode;
    if (matrixRows(m) !== componentCount(lhs)) {
      throw new SignatureError('dimension mismatch');
    }
    result = vecOf(matrixColumns(m), c);
  }
  return {
    argTypes: [withComponent(lhs, c), withComponent(rhs, c)],
    returnType: result,
  };
}

const anyFloatPrimitive: readonly TypeNode[] = [f32, f16, abstractFloat];
const addOptions: ArithmeticOptions = {};
const mulOptions: ArithmeticOptions = { products: true };
const divOptions: ArithmeticOptions = { noMat: true, restrict: anyFloatPrimitive };
const remOptions: ArithmeticOptions = { noMat: true };

/** `std.add` and `std.sub`: WGSL `+` and `-`. */
export function addSignature(lhs: TypeNode, rhs: TypeNode): Signature {
  return arithmetic(lhs, rhs, addOptions);
}

/** `std.mul`: WGSL `*`, products of matrices and vectors included. */
export function mulSignature(lhs: TypeNode, rhs: TypeNode): Signature {
  return arithmetic(lhs, rhs, mulOptions);
}

/** `std.div` and `std.mod`, and JS `/`: two scalars divide as floats (TypeGPU rule). */
export function divSignature(lhs: TypeNode, rhs: TypeNode): Signature {
  return arithmetic(lhs, rhs, divOptions);
}

const intVecs: readonly TypeNode[] = [
  vecOf(2, i32),
  vecOf(3, i32),
  vecOf(4, i32),
  vecOf(2, u32),
  vecOf(3, u32),
  vecOf(4, u32),
];

/** `std.bitShiftLeft` and `std.bitShiftRight`: an integer vector, and a u32 count or vector. */
export function bitShiftSignature(lhs: TypeNode, rhs: TypeNode): Signature {
  const lhsUnified = unify([lhs], intVecs)?.[0];
  if (!lhsUnified || !isVector(lhsUnified)) {
    throw new SignatureError('expected an integer vector');
  }
  const rhsUnified = unify([rhs], [u32, vecOf(componentCount(lhsUnified), u32)])?.[0];
  if (!rhsUnified) throw new SignatureError('expected u32 or an unsigned vector');
  return { argTypes: [lhsUnified, rhsUnified], returnType: lhsUnified };
}

/** Unary operators with a value result (`&` needs an address space, see `pointerTo`). */
export type UnaryOperator = '-' | '!' | '~' | '*';

/** A WGSL unary operator (`&` is `pointerTo`, since the address space isn't part of a value). */
export function unarySignature(op: UnaryOperator, operand: TypeNode): Signature {
  if (op === '*') {
    if (!isPtr(operand)) throw new SignatureError('only pointers can be dereferenced');
    return { argTypes: [operand], returnType: operand[2] };
  }
  const c = componentOf(operand);
  const valid =
    c !== undefined &&
    (op === '!'
      ? c === bool
      : op === '~'
        ? isIntegerScalar(c) && !isMatrix(operand)
        : c !== bool && c !== u32);
  if (!valid) throw new SignatureError(`unary ${op} cannot be applied to this type`);
  return { argTypes: [operand], returnType: operand };
}

/** WGSL binary operators. */
export type BinaryOperator =
  | '+'
  | '-'
  | '*'
  | '/'
  | '%'
  | '<<'
  | '>>'
  | '&'
  | '|'
  | '^'
  | '=='
  | '!='
  | '<'
  | '<='
  | '>'
  | '>='
  | '&&'
  | '||';

/**
 * A WGSL binary operator, with WGSL's rules: integer `/` and `%` stay integer, comparisons give
 * `bool` or `vecN<bool>`. JS operators with other meanings (`/` on integers) map to other
 * signatures in the generator, e.g. `divSignature`.
 */
export function binarySignature(op: BinaryOperator, lhs: TypeNode, rhs: TypeNode): Signature {
  switch (op) {
    case '+':
    case '-':
      return arithmetic(lhs, rhs, addOptions);
    case '*':
      return arithmetic(lhs, rhs, mulOptions);
    case '/':
    case '%': {
      const sig = arithmetic(lhs, rhs, remOptions);
      if (componentOf(sig.returnType) === bool) throw new SignatureError('expected numbers');
      return sig;
    }
    case '<<':
    case '>>': {
      const l = lhs;
      const lc = componentOf(l);
      if (lc !== abstractInt && lc !== i32 && lc !== u32)
        throw new SignatureError('expected an integer');
      const amount = isVector(l) ? vecOf(componentCount(l), u32) : u32;
      if (conversion(rhs, amount, false) === NO_CONVERSION) {
        throw new SignatureError('expected an unsigned shift amount of the same shape');
      }
      return { argTypes: [l, amount], returnType: l };
    }
    case '&&':
    case '||':
      if (lhs !== bool || rhs !== bool) throw new SignatureError('expected bool operands');
      return { argTypes: [bool, bool], returnType: bool };
  }
  // Bitwise operators and comparisons take two operands of one type
  if (isComposite(lhs) !== isComposite(rhs) || isMatrix(lhs) || isMatrix(rhs)) {
    throw new SignatureError('operands must have the same type');
  }
  const sig = arithmetic(lhs, rhs, remOptions);
  const t = sig.argTypes[0] as TypeNode;
  const c = componentOf(t);
  if (op === '&' || op === '|' || op === '^') {
    if (c !== bool && !isIntegerScalar(c as TypeNode)) {
      throw new SignatureError('expected integers or booleans');
    }
    return sig;
  }
  if (c === bool && op !== '==' && op !== '!=') {
    throw new SignatureError('booleans can only be compared for equality');
  }
  return {
    argTypes: sig.argTypes,
    returnType: isVector(t) ? vecOf(componentCount(t), bool) : bool,
  };
}

// #endregion

// #region Standard library signature families

/** Every argument takes the common type, which is also the result (`std.max`, `std.min`). */
export function variadicUnifySignature(args: readonly TypeNode[]): Signature {
  const unified = unify(args) ?? args;
  return { argTypes: unified, returnType: unified[0] as TypeNode };
}

/** Like `variadicUnifySignature`, with the common type taken from `restrict`. */
export function unifyRestrictedSignature(
  args: readonly TypeNode[],
  restrict: readonly TypeNode[],
): Signature {
  const unified = unify(args, restrict);
  if (!unified) throw new SignatureError('no matching overload');
  return { argTypes: unified, returnType: unified[0] as TypeNode };
}

/** `length` and `distance`: float arguments, a scalar result of the same precision. */
export function floatReductionSignature(args: readonly TypeNode[]): Signature {
  const unified = unify(args, anyFloat);
  if (!unified) throw new SignatureError('no matching overload');
  return {
    argTypes: unified,
    returnType: primitiveOf(unified[0] as TypeNode) === f16 ? f16 : f32,
  };
}

/** Float scalars and vectors, as the std candidate set. */
export const anyFloat: readonly TypeNode[] = [
  ...anyFloatPrimitive,
  vecOf(2, f32),
  vecOf(3, f32),
  vecOf(4, f32),
  vecOf(2, f16),
  vecOf(3, f16),
  vecOf(4, f16),
];
/** Float vectors. */
export const anyFloatVec: readonly TypeNode[] = anyFloat.slice(3);
/** i32, u32 and their vectors. */
export const anyConcreteInteger: readonly TypeNode[] = [i32, u32, ...intVecs];

// #endregion

// #region Constructors

/** Inference for WGSL constructors without an explicit template list. */
export function commonType(args: readonly TypeNode[]): TypeNode {
  const match = findBest(args, uniqueTypes(args), false, 0);
  if (!match) throw new SignatureError('expected a common type');
  return match.targetType;
}

export function commonBasis(args: readonly TypeNode[], floating = false): Component {
  const component = commonType(args.map(primitiveOf));
  if (!isScalar(component)) throw new SignatureError('expected numeric or boolean components');
  return floating && component === abstractInt ? abstractFloat : component;
}

/**
 * A value constructor or conversion call `target(...args)`, following the WGSL overloads (zero
 * value, splat, component-wise, from columns, member-wise, element-wise, same-shape conversion).
 * Scalar casts keep their argument type, vectors among vector or matrix arguments keep theirs,
 * scalars convert to the component type.
 */
export function constructorSignature(target: TypeNode, args: readonly TypeNode[]): Signature {
  const returnType = target;
  if (isScalar(target)) {
    if (args.length > 1 || (args.length === 1 && !isScalar(args[0] as TypeNode))) {
      throw new SignatureError('a scalar takes zero arguments or one scalar');
    }
    return { argTypes: args.slice(), returnType };
  }
  if (isStruct(target)) {
    const members = target[2];
    if (args.length !== 0 && args.length !== members.length) {
      throw new SignatureError(`expected ${members.length} arguments`);
    }
    return { argTypes: args.length === 0 ? [] : members.map((m) => m[1]), returnType };
  }
  if (isArray(target)) {
    const count = target[2];
    if (typeof count === 'number' && args.length !== 0 && args.length !== count) {
      throw new SignatureError('the arguments must match the element count');
    }
    return { argTypes: args.map(() => target[1]), returnType };
  }
  if (!isComposite(target) || !constructorArityValid(target, args)) {
    throw new SignatureError('no matching constructor overload');
  }
  const scalar = primitiveOf(target);
  const matrix = isMatrix(target);
  return {
    argTypes: args.map((arg) => (isVector(arg) || (matrix && isMatrix(arg)) ? arg : scalar)),
    returnType,
  };
}

function constructorArityValid(target: TypeNode, args: readonly TypeNode[]): boolean {
  if (args.length === 0) return true;
  const arg = args[0] as TypeNode;
  if (isMatrix(target)) {
    const columns = matrixColumns(target);
    const rows = matrixRows(target);
    if (args.length === 1) return isMatrix(arg) && arg[0] === target[0];
    // Every component, or every column
    return args.length === columns * rows
      ? args.every(isScalar)
      : args.length === columns && args.every((a) => isVector(a) && componentCount(a) === rows);
  }
  const expected = componentCount(target as VectorTypeNode);
  if (args.length === 1) {
    return isScalar(arg) || (isVector(arg) && componentCount(arg) === expected);
  }
  let total = 0;
  for (const a of args) {
    if (isScalar(a)) total += 1;
    else if (isVector(a)) total += componentCount(a);
    else return false;
  }
  return total === expected;
}

// #endregion

// #region Access

const SWIZZLE_RE = /^[xyzw]{1,4}$|^[rgba]{1,4}$/;

/** Whether `prop` is a swizzle (`xyzw` or `rgba`, one to four components, not mixed). */
export function isValidSwizzle(prop: string): boolean {
  return SWIZZLE_RE.test(prop);
}

/** The type of `vector.<swizzle>` with `length` components: the component or a shared vector. */
export function swizzleType(vector: VectorTypeNode, length: number): TypeNode {
  return length === 1 ? vector[1] : vecOf(length as Dim, vector[1]);
}

/** The type of `matrix[i]` and `matrix.columns[i]`: a column vector. */
export function matrixColumnType(matrix: MatrixTypeNode): VectorTypeNode {
  return vecOf(matrixRows(matrix), matrix[1]);
}

/** The struct behind a struct or intrinsic struct node, otherwise `undefined`. */
export function structOf(t: TypeNode): StructTypeNode | undefined {
  if (typeof t !== 'object') return undefined;
  if (t[0] === structKind) return t;
  if (t[0] === intrinsicTypeKind) return structOf(t[1]);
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

/**
 * The type of `target[index]` for an array, vector or matrix, or a pointer to one (indexing
 * reads through it). `undefined` if `target` can't be indexed.
 */
export function indexType(target: TypeNode): TypeNode | undefined {
  const t = derefType(target);
  if (typeof t === 'number') return undefined;
  const kind = t[0];
  if (kind === arrayKind) return t[1];
  if (kind >= vec2Kind && kind <= vec4Kind) return t[1] as TypeNode;
  if (kind >= mat2x2Kind && kind <= mat4x4Kind) return matrixColumnType(t as MatrixTypeNode);
  return undefined;
}

/**
 * The type of `array.length`: u32 at runtime for runtime-sized arrays, the override's type for
 * override-sized ones, otherwise a comptime abstractInt.
 */
export function arrayLengthType(array: ArrayTypeNode): TypeNode {
  const count = array[2];
  return typeof count === 'object' ? count[1] : count === 0 ? u32 : abstractInt;
}

// #endregion

// #region Pointers

/** The pointee of a pointer, the type itself otherwise. */
export function derefType(t: TypeNode): TypeNode {
  return isPtr(t) ? t[2] : t;
}

/** The type of `&value` for a value of type `inner` that lives in `space`. */
export function pointerTo(inner: TypeNode, space: AddressSpace, access: AccessMode): PtrTypeNode {
  return [ptrKind, space, inner, access];
}

/** Whether a pointer may be written through (`read_write` or `write`). */
export function isWritablePtr(t: PtrTypeNode): boolean {
  return t[3] !== 'read';
}

export function defaultAccess(space: AddressSpace): AccessMode {
  return space === 'function' || space === 'workgroup' || space === 'private'
    ? 'read_write'
    : 'read';
}

/** Follow a chain of accesses back to the variable or pointer that owns the storage. */
export function addressOf(expr: ExprNode): PtrTypeNode {
  let root = expr;
  while (root[0] === memberKind || root[0] === swizzleKind || root[0] === indexKind) {
    root = root[2];
    if (isPtr(root[1])) return pointerTo(expr[1], root[1][1], root[1][3]);
  }
  if (root[0] === unaryKind && root[2] === '*' && isPtr(root[3][1]))
    return pointerTo(expr[1], root[3][1][1], root[3][1][3]);
  if (root[0] === globalVarKind)
    return pointerTo(expr[1], root[5], root[6] ?? defaultAccess(root[5]));
  return pointerTo(expr[1], 'function', 'read_write');
}

// #endregion
