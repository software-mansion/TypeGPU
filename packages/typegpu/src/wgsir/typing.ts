/**
 * Type rules over IR type nodes only (no schemas), in two layers that are kept apart on purpose:
 *
 * - **WGSL rules** answer "what type does WGSL give this expression, or is it ill-typed". They
 *   only apply WGSL's feasible automatic conversions (from abstract types). A `SignatureError`
 *   means WGSL rejects the expression. The parser and the validator use only these:
 *   `typesEqual`, `autoConversion` (or `conversion(src, dest, false)`), `argumentConversion`,
 *   `concretize`, `isConstructible`, `constantInt`, `evaluationStage`, `unarySignature`,
 *   `binarySignature`, `constructorSignature`, `commonType`, `commonBasis`, and the access and
 *   pointer queries.
 * - **TypeGPU calls** answer "which conversions does TypeGPU insert to make this call
 *   well-typed": scalar casts the user didn't write, taking a reference, reading an implicit
 *   pointer, casting one struct into another, splatting a shift amount. The generator uses these:
 *   `conversion(src, dest, true)`, `convertTo`, `bestConversion`, `unify`, `unifyStrict`,
 *   `addSignature`, `mulSignature`, `divSignature`, `bitShiftSignature`, the std families,
 *   `castConstructorSignature` and `matchesAccessor`. Concrete schema calls go through
 *   `schemaSignature`: their result type is known and only the argument shapes need checking.
 *
 * Whether a pointer reads as its pointee (an implicit pointer) is a property of the expression,
 * not of its type, so the functions that need it take it as an argument.
 */
import {
  abstractFloat,
  abstractInt,
  arrayKind,
  atomicKind,
  binaryKind,
  bufferKind,
  bool,
  builtinCallKind,
  constKind,
  constructKind,
  externalNameKind,
  externalValueKind,
  f16,
  f32,
  globalConstKind,
  i32,
  indexKind,
  intrinsicTypeKind,
  globalVarKind,
  literalKind,
  mat2x2Kind,
  mat4x4Kind,
  memberKind,
  overrideKind,
  ptrKind,
  rawExprKind,
  structKind,
  swizzleKind,
  u32,
  unaryKind,
  unknownType,
  vec2Kind,
  vec4Kind,
  type AccessMode,
  type AddressSpace,
  type ArrayTypeNode,
  type ExprNode,
  type IntrinsicTypeNode,
  type MatrixTypeNode,
  type PtrTypeNode,
  type StructMemberNode,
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

// #region Constant expressions (WGSL)

/** The value is known when the shader is created (a const-expression). */
export const STAGE_CONST = 0;
/** The value is known when the pipeline is created (an override-expression). */
export const STAGE_OVERRIDE = 1;
/** Raw code or an external value with a concrete type: the IR can't tell. */
export const STAGE_UNKNOWN = 2;
/** The value is only known when the shader runs. */
export const STAGE_RUNTIME = 3;

/**
 * When the value of `expr` is known, one of the `STAGE_*` constants (a later stage is a larger
 * number). References to `const` declarations are const-expressions, references to overrides
 * override-expressions, and other references runtime ones. Builtin calls are assumed to be
 * evaluable as early as their arguments, which holds for the builtins that take values (the
 * others take a pointer, a texture or nothing, which are runtime).
 */
export function evaluationStage(expr: ExprNode): number {
  switch (expr[0]) {
    case literalKind:
    case constKind:
    case globalConstKind:
      return STAGE_CONST;
    case overrideKind:
      return STAGE_OVERRIDE;
    case rawExprKind:
    case externalValueKind:
      // Only const-expressions have an abstract type
      return isAbstract(expr[1]) ? STAGE_CONST : STAGE_UNKNOWN;
    case constructKind:
      return latestStage(expr[2], STAGE_CONST);
    case builtinCallKind:
      return expr[3].length === 0 ? STAGE_RUNTIME : latestStage(expr[3], STAGE_CONST);
    case unaryKind:
      return expr[2] === '&' || expr[2] === '*' ? STAGE_RUNTIME : evaluationStage(expr[3]);
    case binaryKind:
      return Math.max(evaluationStage(expr[3]), evaluationStage(expr[4]));
    case memberKind:
    case swizzleKind:
      return evaluationStage(expr[2]);
    case indexKind:
      return Math.max(evaluationStage(expr[2]), evaluationStage(expr[3]));
  }
  return STAGE_RUNTIME;
}

function latestStage(args: readonly ExprNode[], stage: number): number {
  for (const arg of args) {
    if (stage === STAGE_RUNTIME) break;
    stage = Math.max(stage, evaluationStage(arg));
  }
  return stage;
}

/**
 * The value of an integer count or attribute slot when it's known at shader creation: a number,
 * or an integer const-expression made of literals, `const` declarations, integer conversions and
 * unary and binary integer operators, abs, min, max and clamp. `undefined` otherwise
 * (overrides, runtime values and unsupported const-expressions).
 */
export function constantInt(value: number | ExprNode): number | undefined {
  return typeof value === 'number' ? value : evaluateInt(value, 0);
}

const I32_MIN = -(2 ** 31);
const I32_MAX = 2 ** 31 - 1;
const U32_MAX = 2 ** 32 - 1;

function inRange(value: number, type: TypeNode): number | undefined {
  if (!Number.isSafeInteger(value)) return undefined;
  if (type === i32) return value >= I32_MIN && value <= I32_MAX ? value : undefined;
  if (type === u32) return value >= 0 && value <= U32_MAX ? value : undefined;
  return value;
}

function evaluateInt(e: ExprNode, depth: number): number | undefined {
  const type = e[1];
  // A const can't refer to itself in valid IR, the depth only guards against invalid input
  if (depth > 256 || (type !== i32 && type !== u32 && type !== abstractInt)) {
    return undefined;
  }
  switch (e[0]) {
    case literalKind:
      return typeof e[2] === 'number' ? e[2] : undefined;
    case constKind:
    case globalConstKind:
      return evaluateInt(e[3], depth + 1);
    case constructKind: {
      const arg = e[2][0];
      if (e[2].length !== 1 || arg === undefined) return undefined;
      const value = evaluateInt(arg, depth + 1);
      return value === undefined ? undefined : inRange(value, type);
    }
    case builtinCallKind: {
      const [a, b, c] = e[3].map((arg) => evaluateInt(arg, depth + 1));
      if (a === undefined) return undefined;
      if (e[2] === 'abs') return inRange(Math.abs(a), type);
      if (b === undefined) return undefined;
      if (e[2] === 'min') return Math.min(a, b);
      if (e[2] === 'max') return Math.max(a, b);
      if (e[2] === 'clamp' && c !== undefined && b <= c) return Math.min(Math.max(a, b), c);
      return undefined;
    }
    case unaryKind: {
      const value = evaluateInt(e[3], depth + 1);
      if (value === undefined) return undefined;
      if (e[2] === '-') return inRange(-value, type);
      if (e[2] === '~') return type === u32 ? ~value >>> 0 : inRange(-value - 1, type);
      return undefined;
    }
    case binaryKind: {
      const a = evaluateInt(e[3], depth + 1);
      const b = evaluateInt(e[4], depth + 1);
      if (a === undefined || b === undefined) return undefined;
      switch (e[2]) {
        case '+':
          return inRange(a + b, type);
        case '-':
          return inRange(a - b, type);
        case '*':
          return inRange(a * b, type);
        case '/':
          return b === 0 ? undefined : inRange(Math.trunc(a / b), type);
        case '%':
          return b === 0 ? undefined : inRange(a % b, type);
        case '<<':
          return inRange(a * 2 ** b, type);
        case '>>':
          return inRange(Math.floor(a / 2 ** b), type);
        case '&':
        case '|':
        case '^': {
          const x = BigInt(a);
          const y = BigInt(b);
          const r = e[2] === '&' ? x & y : e[2] === '|' ? x | y : x ^ y;
          return inRange(Number(r), type);
        }
      }
      return undefined;
    }
  }
  return undefined;
}

// #endregion

// #region Equality (WGSL)

/**
 * Type equality. Hot call sites check `a === b` inline first, which settles scalars and the
 * shared vector and matrix nodes (`vecOf`, `matOf`). Structs are nominal (node identity), except
 * intrinsic structs, which are language types and compare by their name in the spec. External
 * names compare by identifier. Array counts compare like WGSL's array types do: counts known at
 * shader creation by value (`2`, `2u` and a `const` of 2 are one count), pipeline-overridable
 * counts only as the same identifier of the same override. Any other override-expression is a
 * new type in each array node that holds it, even when two nodes share the expression. One array
 * node is always equal to itself. Everything else is structural.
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
    return countsEqual(a[2], (b as ArrayTypeNode)[2]) && (x === y || typesEqual(x, y));
  }
  if (kind === ptrKind) {
    const x = a[2];
    const y = (b as PtrTypeNode)[2];
    return a[1] === b[1] && a[3] === b[3] && (x === y || typesEqual(x, y));
  }
  if (kind === intrinsicTypeKind) {
    const x = a[1];
    const y = b[1] as TypeNode;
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

function countsEqual(x: number | ExprNode, y: number | ExprNode): boolean {
  if (typeof x === 'number' && typeof y === 'number') {
    return x === y;
  }
  const a = constantInt(x);
  const b = constantInt(y);
  if (a !== undefined || b !== undefined) {
    return a === b;
  }
  return x === y && (x as ExprNode)[0] === overrideKind;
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

const ABSTRACT_SUFFIX = 'abstract';

/**
 * WGSL's feasible automatic conversions: the packed conversion (`rank * 8 + action`, with WGSL's
 * ranks) from `src` to `dest`, or `NO_CONVERSION`. The same as `conversion(src, dest, false)`,
 * without pulling TypeGPU's conversions into a bundle.
 */
export function autoConversion(src: TypeNode, dest: TypeNode): number {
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

  if (kind === arrayKind) {
    // array<S, N> converts to array<T, N> with the rank of S to T, and N must be the same
    if (!countsEqual(src[2], (dest as ArrayTypeNode)[2])) return NO_CONVERSION;
    const element = src[1];
    const destElement = (dest as ArrayTypeNode)[1];
    return element === destElement ? 0 : autoConversion(element, destElement);
  }

  if (kind === intrinsicTypeKind && !typesEqual(src, dest)) {
    // __frexp_result_abstract to __frexp_result_f32 (rank 1) and _f16 (rank 2), likewise for
    // the vector forms and modf
    const from = structOf(src)?.[1];
    const to = structOf(dest)?.[1];
    if (from?.endsWith(ABSTRACT_SUFFIX) && to !== undefined) {
      const prefix = from.slice(0, -ABSTRACT_SUFFIX.length);
      if (to === `${prefix}f32`) return pack(1, ACTION_NONE);
      if (to === `${prefix}f16`) return pack(2, ACTION_NONE);
    }
    return NO_CONVERSION;
  }

  // Structs, pointers, atomics, textures and the rest only "convert" to an equal type
  return typesEqual(src, dest) ? 0 : NO_CONVERSION;
}

/**
 * The conversion from an argument of type `src` to a parameter of type `dest` in a function call:
 * the automatic conversions, plus a pointer to a fixed-size buffer passed for a pointer to a
 * smaller or runtime-sized buffer in the same address space with the same access (rank 1, WGSL
 * buffer_view).
 */
export function argumentConversion(src: TypeNode, dest: TypeNode): number {
  const auto = autoConversion(src, dest);
  if (auto !== NO_CONVERSION || !isPtr(src) || !isPtr(dest)) return auto;
  const from = src[2];
  const to = dest[2];
  if (
    src[1] !== dest[1] ||
    src[3] !== dest[3] ||
    typeof from !== 'object' ||
    typeof to !== 'object' ||
    from[0] !== bufferKind ||
    to[0] !== bufferKind
  ) {
    return NO_CONVERSION;
  }
  const n1 = constantInt(from[1]);
  const n2 = constantInt(to[1]);
  return n1 !== undefined && n1 !== 0 && (n2 === 0 || (n2 !== undefined && n2 < n1))
    ? pack(1, ACTION_NONE)
    : NO_CONVERSION;
}

// f32, f16, i32, u32, bool. Indexed by `node - abstractInt`, -1 for the abstract scalars.
const primitivePreference = [-1, -1, 0, 2, 3, 1, 4];

/** The conversions TypeGPU inserts on top of WGSL's. */
function implicitConversion(src: TypeNode, dest: TypeNode, srcImplicitPtr: boolean): number {
  // Reading through or taking a reference is one action, it can't also convert the value
  if (srcImplicitPtr && isPtr(src) && autoConversion(src[2], dest) === 0) {
    return pack(0, ACTION_DEREF);
  }

  if (isPtr(dest) && autoConversion(src, dest[2]) === 0) {
    return pack(1, ACTION_REF);
  }

  if (isStruct(src) && isStruct(dest)) {
    // One struct casts into another member by member, which fails later if the members don't
    // match. WGSL has no struct conversions.
    return pack(1, ACTION_CAST);
  }

  // Only scalars convert implicitly, vectors don't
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
 * Without `allowImplicit`, this is a WGSL rule: the feasible automatic conversions and their
 * ranks. `allowImplicit` adds the conversions TypeGPU inserts that WGSL doesn't have (scalar
 * casts, taking a reference, reading an implicit pointer, casting one struct into another).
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

/** The result of `convertTo` and `bestConversion`. */
export interface BestConversion {
  /** Index of the winning candidate, in the list that was passed. */
  readonly candidateIndex: number;
  /** The type every operand ends up as. */
  readonly targetType: TypeNode;
  /** One packed conversion per operand (see `actionOf`). */
  readonly conversions: readonly number[];
  /** Whether any operand needs a cast the user didn't write. */
  readonly hasImplicitConversions: boolean;
}

// A mask holds 32 operands. Later operands are never implicit pointers (a JS shift by 32 or
// more would wrap around to the first bits).
const isPtrBit = (mask: number, i: number) => i < 32 && ((mask >>> i) & 1) === 1;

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
    // A repeated candidate can't win, ties keep the earlier one
    if (candidates.indexOf(candidate) < c) continue;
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

/**
 * How every operand converts to one `target`, first without implicit conversions, then with
 * them. Bit `i` of `implicitPtrMask` marks operand `i` (below 32) as an implicit pointer.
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
  const list = candidates ?? types;
  return (
    findBest(types, list, false, implicitPtrMask) ?? findBest(types, list, true, implicitPtrMask)
  );
}

// #endregion

// #region WGSL rules

/** The types arguments convert to, and the result type. */
export interface Signature {
  readonly argTypes: readonly TypeNode[];
  readonly returnType: TypeNode;
}

/** Thrown when no overload accepts the argument types. */
export class SignatureError extends Error {}

const concreteResults = /* @__PURE__ */ new Map<string, IntrinsicTypeNode>();

/**
 * The concrete type an abstract value takes when nothing else decides (WGSL's concretization):
 * abstractInt becomes i32, abstractFloat f32, also inside vectors, matrices, arrays and the
 * abstract result structs of `frexp` and `modf` (`__frexp_result_abstract` becomes
 * `__frexp_result_f32`, the same node every time).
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
  if (t[0] === arrayKind) {
    const element = concretize(t[1]);
    return element === t[1] ? t : [arrayKind, element, t[2]];
  }
  if (t[0] === intrinsicTypeKind) {
    const inner = t[1];
    const name = isStruct(inner) ? inner[1] : undefined;
    if (name === undefined || !name.endsWith(ABSTRACT_SUFFIX)) return t;
    const concreteName = `${name.slice(0, -ABSTRACT_SUFFIX.length)}f32`;
    let result = concreteResults.get(concreteName);
    if (result === undefined) {
      const members = (inner as StructTypeNode)[2].map(
        ([member, type, attributes]): StructMemberNode => [member, concretize(type), attributes],
      );
      result = [intrinsicTypeKind, [structKind, concreteName, members]];
      concreteResults.set(concreteName, result);
    }
    return result;
  }
  return t;
}

/**
 * Whether WGSL can construct values of the type: scalars, vectors and matrices (abstract ones
 * included), arrays with a count known at shader creation and a constructible element type, and
 * structs whose members are all constructible. Not atomics, pointers, textures, samplers, runtime-
 * or override-sized arrays. External names are assumed constructible, the IR can't tell.
 */
export function isConstructible(t: TypeNode, seen?: Set<TypeNode>): boolean {
  if (typeof t === 'number') {
    return t >= abstractInt && t <= bool;
  }
  const kind = t[0];
  if (kind >= vec2Kind && kind <= mat4x4Kind) return true;
  if (kind === structKind) {
    // A struct seen before is constructible, or the search would have stopped. Shared nested
    // structs are then visited once.
    const visited = seen ?? new Set<TypeNode>();
    if (visited.has(t)) return true;
    visited.add(t);
    return t[2].every((member) => isConstructible(member[1], visited));
  }
  if (kind === arrayKind) {
    const count = constantInt(t[2]);
    return count !== undefined && count > 0 && isConstructible(t[1], seen);
  }
  if (kind === intrinsicTypeKind) return isConstructible(t[1], seen);
  return kind === externalNameKind;
}

/** The common type of two scalars under WGSL's automatic conversions, if there is one. */
function commonScalar(a: TypeNode | undefined, b: TypeNode | undefined): Component | undefined {
  if (a === undefined || b === undefined || !isScalar(a) || !isScalar(b)) return undefined;
  if (a === b) return a;
  if (autoConversion(a, b) !== NO_CONVERSION) return b;
  if (autoConversion(b, a) !== NO_CONVERSION) return a;
  return undefined;
}

/** Unary operators with a value result (`&` needs an address space, see `pointerTo`). */
export type UnaryOperator = '-' | '!' | '~' | '*';

/**
 * A WGSL unary operator (`&` is `pointerTo`, since the address space isn't part of a value).
 * `-` takes signed and float scalars and vectors (not matrices), `!` bool and `vecN<bool>`, `~`
 * integer scalars and vectors, `*` a pointer.
 */
export function unarySignature(op: UnaryOperator, operand: TypeNode): Signature {
  if (op === '*') {
    if (!isPtr(operand)) throw new SignatureError('only pointers can be dereferenced');
    return { argTypes: [operand], returnType: operand[2] };
  }
  const c = isMatrix(operand) ? undefined : componentOf(operand);
  const valid =
    c !== undefined &&
    (op === '!' ? c === bool : op === '~' ? isIntegerScalar(c) : c !== bool && c !== u32);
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
 * A WGSL binary operator, with WGSL's overloads and only WGSL's automatic conversions:
 * - `+ - * / %` on numeric scalars and vectors of one component type, a vector may meet a
 *   scalar. Integer `/` and `%` stay integer. Matrices: `+` and `-` with an equal matrix, `*`
 *   with a scalar, a vector or a matrix of fitting dimensions.
 * - comparisons on operands of one type, giving `bool` or `vecN<bool>` (`bool` only for `==`
 *   and `!=`). `&&` and `||` on `bool`. `&` and `|` on integers and booleans, `^` on integers.
 * - `<<` and `>>` on integers with a `u32` (or `vecN<u32>`) amount. An abstract left side stays
 *   abstract in a const-expression. Pass `runtime` when an operand isn't a const-expression,
 *   then it takes its concrete type.
 *
 * JS operators with other meanings (`/` on integers) map to other signatures in the generator,
 * e.g. `divSignature`.
 */
export function binarySignature(
  op: BinaryOperator,
  lhs: TypeNode,
  rhs: TypeNode,
  runtime = false,
): Signature {
  switch (op) {
    case '&&':
    case '||':
      if (lhs !== bool || rhs !== bool) throw new SignatureError('expected bool operands');
      return { argTypes: [bool, bool], returnType: bool };
    case '<<':
    case '>>': {
      const l = runtime ? concretize(lhs) : lhs;
      const lc = isMatrix(l) ? undefined : componentOf(l);
      if (lc !== abstractInt && lc !== i32 && lc !== u32) {
        throw new SignatureError('expected an integer');
      }
      const amount = isVector(l) ? vecOf(componentCount(l), u32) : u32;
      if (autoConversion(rhs, amount) === NO_CONVERSION) {
        throw new SignatureError('expected an unsigned shift amount of the same shape');
      }
      return { argTypes: [l, amount], returnType: l };
    }
  }
  if (isMatrix(lhs) || isMatrix(rhs)) {
    return matrixOperator(op, lhs, rhs);
  }
  const arithmetic = op === '+' || op === '-' || op === '*' || op === '/' || op === '%';
  const lv = isVector(lhs);
  const rv = isVector(rhs);
  if ((lv && rv && lhs[0] !== rhs[0]) || (lv !== rv && !arithmetic)) {
    throw new SignatureError('operands must have the same type');
  }
  const c = commonScalar(componentOf(lhs), componentOf(rhs));
  if (c === undefined) {
    throw new SignatureError('operands must have the same type');
  }
  const shape = lv ? lhs : rv ? rhs : undefined;
  const t = shape ? withComponent(shape, c) : c;
  const argTypes = [lv ? t : c, rv ? t : c];
  if (arithmetic) {
    if (c === bool) throw new SignatureError('expected numbers');
    return { argTypes, returnType: t };
  }
  if (op === '&' || op === '|' || op === '^') {
    if (!isIntegerScalar(c) && (c !== bool || op === '^')) {
      throw new SignatureError(op === '^' ? 'expected integers' : 'expected integers or booleans');
    }
    return { argTypes, returnType: t };
  }
  if (c === bool && op !== '==' && op !== '!=') {
    throw new SignatureError('booleans can only be compared for equality');
  }
  return { argTypes, returnType: shape ? vecOf(componentCount(shape), bool) : bool };
}

function matrixOperator(op: BinaryOperator, lhs: TypeNode, rhs: TypeNode): Signature {
  const lm = isMatrix(lhs);
  const rm = isMatrix(rhs);
  if (op === '+' || op === '-') {
    if (!lm || !rm || lhs[0] !== rhs[0]) {
      throw new SignatureError('a matrix only adds to a matrix of the same dimensions');
    }
    const c = commonScalar(lhs[1], rhs[1]);
    if (c === undefined) throw new SignatureError('operands must have the same type');
    const t = withComponent(lhs, c);
    return { argTypes: [t, t], returnType: t };
  }
  if (op !== '*') {
    throw new SignatureError(`${op} cannot be applied to a matrix`);
  }
  if (isComposite(lhs) && isComposite(rhs)) {
    return product(lhs as VectorTypeNode | MatrixTypeNode, rhs as VectorTypeNode | MatrixTypeNode);
  }
  const m = (lm ? lhs : rhs) as MatrixTypeNode;
  const c = commonScalar(m[1], lm ? rhs : lhs);
  if (c === undefined || !isFloatScalar(c)) {
    throw new SignatureError('a matrix only scales by a float of its component type');
  }
  const t = withComponent(m, c);
  return { argTypes: lm ? [t, c] : [c, t], returnType: t };
}

/**
 * `matCxR * vecC` is `vecR`, `vecR * matCxR` is `vecC`, `matKxR * matCxK` is `matCxR`, with one
 * component type.
 */
function product(
  lhs: VectorTypeNode | MatrixTypeNode,
  rhs: VectorTypeNode | MatrixTypeNode,
): Signature {
  const component = commonScalar(lhs[1], rhs[1]);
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

/** The type WGSL infers for the arguments of a constructor without a template list. */
export function commonType(args: readonly TypeNode[]): TypeNode {
  const match = findBest(args, args, false, 0);
  if (!match) throw new SignatureError('expected a common type');
  return match.targetType;
}

/** The common component of scalar, vector and matrix arguments (AbstractFloat for `floating`). */
export function commonBasis(args: readonly TypeNode[], floating = false): Component {
  const component = commonType(args.map(primitiveOf));
  if (!isScalar(component)) throw new SignatureError('expected numeric or boolean components');
  return floating && component === abstractInt ? abstractFloat : component;
}

/**
 * A value constructor or conversion call `target(...args)` with WGSL's overloads: the zero value
 * (of a concrete, constructible type), a scalar conversion from one scalar, a vector splat, a
 * component-wise vector, a matrix from all its components or all its columns, a same-shape vector
 * or matrix conversion, member-wise structs and element-wise fixed arrays. Arguments only take
 * WGSL's automatic conversions: `vec3f(vec2i, f32)` is ill-typed. An abstract target is the
 * inferred form (`vec2(1, 2)`): its component must be what the arguments infer. External names
 * take anything. TypeGPU's casts are in `castConstructorSignature`.
 */
export function constructorSignature(target: TypeNode, args: readonly TypeNode[]): Signature {
  if (isScalar(target)) {
    if (target === abstractInt || target === abstractFloat) {
      throw new SignatureError('an abstract scalar has no constructor');
    }
    return scalarConstructor(target, args);
  }
  if (isComposite(target)) {
    return compositeConstructor(target as VectorTypeNode | MatrixTypeNode, args);
  }
  if (typeof target === 'object' && target[0] === externalNameKind) {
    return { argTypes: args.slice(), returnType: target };
  }
  if (!isConstructible(target) || !(isStruct(target) || isArray(target))) {
    throw new SignatureError('the type has no constructor');
  }
  if (isStruct(target)) {
    const members = target[2];
    if (args.length === 0) return { argTypes: [], returnType: target };
    if (args.length !== members.length) {
      throw new SignatureError(`expected ${members.length} arguments`);
    }
    const argTypes = members.map((member, i) => {
      if (autoConversion(args[i] as TypeNode, member[1]) === NO_CONVERSION) {
        throw new SignatureError(`argument ${i} doesn't convert to member '${member[0]}'`);
      }
      return member[1];
    });
    return { argTypes, returnType: target };
  }
  const array = target;
  const element = array[1];
  const inferred = concretize(element) !== element;
  if (args.length === 0) {
    if (inferred) throw new SignatureError('an abstract array has no zero value');
    return { argTypes: [], returnType: target };
  }
  if (args.length !== constantInt(array[2])) {
    throw new SignatureError('the arguments must match the element count');
  }
  for (const arg of args) {
    if (autoConversion(arg, element) === NO_CONVERSION) {
      throw new SignatureError('every argument must convert to the element type');
    }
  }
  if (inferred && !args.some((arg) => typesEqual(arg, element))) {
    throw new SignatureError('the arguments infer another element type');
  }
  return { argTypes: args.map(() => element), returnType: target };
}

function compositeConstructor(
  target: VectorTypeNode | MatrixTypeNode,
  args: readonly TypeNode[],
): Signature {
  const c = target[1];
  const inferred = c === abstractInt || c === abstractFloat;
  if (args.length === 0) {
    if (inferred) throw new SignatureError('an abstract vector or matrix has no zero value');
    return { argTypes: [], returnType: target };
  }
  const matrix = isMatrix(target);
  const first = args[0] as TypeNode;
  if (args.length === 1 && (matrix ? isMatrix(first) : isVector(first))) {
    // A copy, or a conversion of every component
    const arg = first as VectorTypeNode | MatrixTypeNode;
    if (arg[0] !== target[0]) throw new SignatureError('the argument has another shape');
    if (inferred && autoConversion(arg[1], c) === NO_CONVERSION) {
      throw new SignatureError('the argument infers another component type');
    }
    return {
      argTypes: [autoConversion(arg, target) === NO_CONVERSION ? arg : target],
      returnType: target,
    };
  }
  const rows = matrix ? matrixRows(target) : 0;
  let total = 0;
  let columns = 0;
  for (const arg of args) {
    if (isScalar(arg)) {
      total += 1;
    } else if (isVector(arg) && (!matrix || componentCount(arg) === rows)) {
      total += componentCount(arg);
      columns += 1;
    } else {
      throw new SignatureError('no matching constructor overload');
    }
    if (autoConversion(primitiveOf(arg), c) === NO_CONVERSION) {
      throw new SignatureError('every component must have the component type');
    }
  }
  const valid = matrix
    ? total === matrixColumns(target) * rows && (columns === 0 || columns === args.length)
    : total === componentCount(target) || (args.length === 1 && total === 1);
  if (!valid) throw new SignatureError('no matching constructor overload');
  if (inferred && !matrix && !args.some((arg) => primitiveOf(arg) === c)) {
    throw new SignatureError('the arguments infer another component type');
  }
  return {
    argTypes: args.map((arg) => (isVector(arg) ? vecOf(componentCount(arg), c) : c)),
    returnType: target,
  };
}

// #endregion

// #region TypeGPU calls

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
  const best = findBest(types, restrictTo ?? types, false, 0);
  if (!best) return undefined;
  return types.map((t) => (isComposite(t) ? t : best.targetType));
}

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

/** The casts TypeGPU makes before an arithmetic operator. The WGSL rule checks the result. */
function arithmeticCasts(
  lhs: TypeNode,
  rhs: TypeNode,
  opts: ArithmeticOptions,
): readonly [TypeNode, TypeNode] {
  if (opts.noMat && (isMatrix(lhs) || isMatrix(rhs))) {
    throw new SignatureError('matrices not supported');
  }
  const lhsC = isComposite(lhs);
  const rhsC = isComposite(rhs);

  if (!lhsC && !rhsC) {
    const unified = unify([lhs, rhs], opts.restrict);
    if (!unified) throw new SignatureError('incompatible scalar types');
    return unified as [TypeNode, TypeNode];
  }

  if (lhsC && rhsC) {
    if (opts.products && (isMatrix(lhs) || isMatrix(rhs))) {
      const sig = product(
        lhs as VectorTypeNode | MatrixTypeNode,
        rhs as VectorTypeNode | MatrixTypeNode,
      );
      return sig.argTypes as [TypeNode, TypeNode];
    }
    const l = lhs as VectorTypeNode | MatrixTypeNode;
    const r = rhs as VectorTypeNode | MatrixTypeNode;
    const component = l[0] === r[0] ? commonComponent(l[1], r[1]) : undefined;
    if (component === undefined) throw new SignatureError('operands must have the same type');
    const t = withComponent(l, component);
    return [t, t];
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
  return lhsC ? [composite, s] : [s, composite];
}

const anyFloatPrimitive: readonly TypeNode[] = [f32, f16, abstractFloat];
const addOptions: ArithmeticOptions = {};
const mulOptions: ArithmeticOptions = { products: true };
const divOptions: ArithmeticOptions = { noMat: true, restrict: anyFloatPrimitive };

function withCasts(op: BinaryOperator, [lhs, rhs]: readonly [TypeNode, TypeNode]): Signature {
  return binarySignature(op, lhs, rhs);
}

/** `std.add` and `std.sub`: WGSL `+` and `-`, after TypeGPU's scalar casts. */
export function addSignature(lhs: TypeNode, rhs: TypeNode): Signature {
  return withCasts('+', arithmeticCasts(lhs, rhs, addOptions));
}

/** `std.mul`: WGSL `*`, products of matrices and vectors included, after TypeGPU's casts. */
export function mulSignature(lhs: TypeNode, rhs: TypeNode): Signature {
  return withCasts('*', arithmeticCasts(lhs, rhs, mulOptions));
}

/** `std.div` and `std.mod`, and JS `/`: two scalars divide as floats (TypeGPU rule). */
export function divSignature(lhs: TypeNode, rhs: TypeNode): Signature {
  return withCasts('/', arithmeticCasts(lhs, rhs, divOptions));
}

const intVecs: readonly TypeNode[] = [
  vecOf(2, i32),
  vecOf(3, i32),
  vecOf(4, i32),
  vecOf(2, u32),
  vecOf(3, u32),
  vecOf(4, u32),
];

/**
 * `std.bitShiftLeft` and `std.bitShiftRight`: an integer vector, and a u32 count or vector. A
 * scalar count is splatted (`vecN<u32>(count)`), since WGSL shifts a vector by a vector, so the
 * count's argument type is the vector.
 */
export function bitShiftSignature(lhs: TypeNode, rhs: TypeNode): Signature {
  const lhsUnified = unify([lhs], intVecs)?.[0];
  if (!lhsUnified || !isVector(lhsUnified)) {
    throw new SignatureError('expected an integer vector');
  }
  const amount = vecOf(componentCount(lhsUnified), u32);
  const rhsUnified = unify([rhs], [u32, amount])?.[0];
  if (!rhsUnified) throw new SignatureError('expected u32 or an unsigned vector');
  return withCasts('<<', [lhsUnified, amount]);
}

/** Every argument takes the common type, which is also the result (`std.max`, `std.min`). */
export function variadicUnifySignature(args: readonly TypeNode[]): Signature {
  const unified = unify(args);
  if (!unified) throw new SignatureError('the arguments have no common type');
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

/**
 * `length` and `distance`: every argument takes the best common float type, the result is its
 * component (abstract for abstract arguments, as in WGSL).
 */
export function floatReductionSignature(args: readonly TypeNode[]): Signature {
  const best = bestConversion(args, anyFloat);
  if (!best) throw new SignatureError('no matching overload');
  const t = best.targetType;
  return { argTypes: args.map(() => t), returnType: primitiveOf(t) };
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

/**
 * A constructor call as TypeGPU makes it: like `constructorSignature`, after casting every
 * scalar argument of a vector or matrix to its component, every vector argument to a vector of
 * that component, every struct argument to its member type and every array argument to the
 * element type. The arity rules are WGSL's (a matrix takes all components or all columns).
 */
export function castConstructorSignature(target: TypeNode, args: readonly TypeNode[]): Signature {
  let casts: readonly TypeNode[] = args;
  if (isStruct(target)) {
    const members = target[2];
    if (args.length !== 0 && args.length !== members.length) {
      throw new SignatureError(`expected ${members.length} arguments`);
    }
    casts = args.length === 0 ? [] : members.map((member) => member[1]);
  } else if (isArray(target)) {
    if (args.length !== 0 && args.length !== constantInt(target[2])) {
      throw new SignatureError('the arguments must match the element count');
    }
    casts = args.map(() => target[1]);
  } else if (isComposite(target)) {
    return schemaSignature(target, args);
  }
  return constructorSignature(target, casts);
}

function scalarConstructor(target: TypeNode, args: readonly TypeNode[]): Signature {
  if (args.length > 1) throw new SignatureError('a scalar takes at most one argument');
  if (args.length === 1 && !isScalar(args[0] as TypeNode)) {
    throw new SignatureError('a scalar converts only from a scalar');
  }
  return { argTypes: args.slice(), returnType: target };
}

/**
 * Callable schemas are concrete scalars, vectors and matrices. Struct and array calls go
 * through constructFrom. Only the parser and validator need to infer a constructor's
 * component type or check uncast components against it.
 */
export function schemaSignature(target: TypeNode, args: readonly TypeNode[]): Signature {
  if (isScalar(target)) return scalarConstructor(target, args);
  const shape = target as VectorTypeNode | MatrixTypeNode;
  const c = shape[1];
  if (args.some((arg) => isArray(arg) || isStruct(arg))) {
    // Let convertNode name the offending argument and its type in the diagnostic.
    return {
      argTypes: args.map((arg) => (isArray(arg) || isStruct(arg) ? c : arg)),
      returnType: target,
    };
  }
  const n = args.length;
  const first = args[0];
  if (!first) {
    if (isAbstract(shape))
      throw new SignatureError('an abstract vector or matrix has no zero value');
    return { argTypes: [], returnType: target };
  }
  if (n === 1 && typeof first === 'object' && first[0] === shape[0]) {
    // A same-shape conversion is itself the cast. Preserve its input type unless
    // WGSL would convert the component automatically.
    const converts = autoConversion(first, shape) !== NO_CONVERSION;
    if (!converts && isAbstract(shape)) {
      throw new SignatureError('the argument infers another component type');
    }
    return { argTypes: [converts ? shape : first], returnType: target };
  }

  // Matrices take all columns or all scalars. Vectors mix scalars and shorter
  // vectors up to their width, or splat one scalar.
  const matrix = isMatrix(shape);
  const rows = matrix ? matrixRows(shape) : 0;
  let width = 0;
  const argTypes: TypeNode[] = [];
  for (const arg of args) {
    if (isScalar(arg)) {
      width++;
      argTypes.push(c);
    } else if (isVector(arg) && (!matrix || componentCount(arg) === rows)) {
      width += componentCount(arg);
      argTypes.push(vecOf(componentCount(arg), c));
    } else {
      throw new SignatureError('no matching constructor overload');
    }
  }
  if (
    matrix
      ? width !== rows * matrixColumns(shape) || (n !== matrixColumns(shape) && n !== width)
      : width !== componentCount(shape) && !(n === 1 && width === 1)
  ) {
    throw new SignatureError('no matching constructor overload');
  }
  return { argTypes, returnType: target };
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
 * The type of `array.length`: u32 at runtime for runtime-sized arrays, the count expression's type
 * for override-sized ones, otherwise (counts known at shader creation) a comptime abstractInt.
 */
export function arrayLengthType(array: ArrayTypeNode): TypeNode {
  const count = array[2];
  const value = constantInt(count);
  return value === undefined ? (count as ExprNode)[1] : value === 0 ? u32 : abstractInt;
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
  if (root[0] === rawExprKind && root[4] && root[5]) return pointerTo(expr[1], root[4], root[5]);
  return pointerTo(expr[1], 'function', 'read_write');
}

// #endregion
