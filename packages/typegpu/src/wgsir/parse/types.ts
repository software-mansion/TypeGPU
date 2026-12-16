import * as ir from '../index.ts';

type Type = ir.TypeNode;

export function unwrap(type: Type): Type {
  return typeof type !== 'number' && type[0] === ir.ptrKind ? type[2] : type;
}

export function array(
  type: Type,
): type is Extract<Type, readonly [typeof ir.arrayKind | typeof ir.arrayExprKind, ...unknown[]]> {
  return typeof type !== 'number' && (type[0] === ir.arrayKind || type[0] === ir.arrayExprKind);
}

// The IR spells both abstract vector types as [vecNKind]. Remember which
// ones have a floating-point basis until an enclosing expression converts them.
let floats: WeakSet<Type & object> | undefined;
export function basis(t: Type): Type {
  if (ir.isVectorType(t)) return t[1] ?? (floats?.has(t) ? ir.abstractFloat : ir.abstractInt);
  return ir.isMatrixType(t) ? (t[1] ?? ir.abstractFloat) : t;
}

export function shape(kind: number, scalar: Type): Type {
  if (scalar === ir.abstractInt || scalar === ir.abstractFloat || scalar === ir.voidType) {
    const t = [kind] as ir.VectorTypeNode | ir.MatrixTypeNode;
    if (scalar === ir.abstractFloat) (floats ??= new WeakSet()).add(t);
    return t;
  }
  return [kind, scalar] as ir.VectorTypeNode | ir.MatrixTypeNode;
}

export function vector(size: number, scalar: Type): Type {
  return size === 1 ? scalar : shape(ir.vec2Kind + size - 2, scalar);
}

function changeBasis(type: Type, scalar: Type): Type {
  return ir.isVectorType(type) || ir.isMatrixType(type) ? shape(type[0], scalar) : scalar;
}

export function concrete(t: Type): Type {
  if (array(t)) {
    const inner = concrete(t[1]);
    return inner === t[1] ? t : ([t[0], inner, t[2]] as Type);
  }
  if (typeof t !== 'number' && t[0] === ir.intrinsicTypeKind) {
    const s = t[1];
    if (typeof s !== 'number' && s[0] === ir.structKind && s[1]?.endsWith('_abstract')) {
      return [
        ir.intrinsicTypeKind,
        [
          ir.structKind,
          s[1].slice(0, -8) + 'f32',
          s[2].map(([n, type, attrs]) => [n, concrete(type), attrs]),
        ],
      ];
    }
  }
  const b = basis(t);
  return b === ir.abstractFloat
    ? changeBasis(t, ir.f32)
    : b === ir.abstractInt
      ? changeBasis(t, ir.i32)
      : t;
}

// Only literals and inferred constructors can safely take the expected
// type here. For instance, converting the operands of 3 / 2 to f32 would
// change the result. Never rewrite a declaration shared by other references.
export function convert(expr: ir.Expr, to: Type): ir.Expr {
  if (expr[1] === to) return expr;
  const b = basis(to);
  if (b === ir.bool) return expr;
  if (
    expr[0] === ir.literalKind &&
    (ir.isScalarType(b) || b === ir.abstractFloat) &&
    (expr[1] === ir.abstractInt || (expr[1] === ir.abstractFloat && (b === ir.f32 || b === ir.f16)))
  ) {
    return [ir.literalKind, b, expr[2]];
  }
  if (
    expr[0] === ir.constructKind &&
    (ir.isVectorType(expr[1]) || ir.isMatrixType(expr[1])) &&
    expr[1][1] === undefined &&
    ir.isScalarType(b)
  ) {
    return [ir.constructKind, shape(expr[1][0], b), expr[2].map((x) => convert(x, b))];
  }
  if (expr[0] === ir.constructKind && array(expr[1]) && array(to)) {
    return [ir.constructKind, to, expr[2].map((x) => convert(x, to[1]))];
  }
  return expr;
}

function shared(a: Type, b: Type): Type {
  return a === ir.voidType || a === ir.abstractInt || (a === ir.abstractFloat && ir.isScalarType(b))
    ? b
    : a;
}

export function infer(args: ir.Expr[], float = false, count = args.length): Type {
  let type: Type = float ? ir.abstractFloat : ir.abstractInt;
  for (let i = 0; i < count; i++) type = shared(type, basis((args[i] as ir.Expr)[1]));
  for (let i = 0; i < count; i++) args[i] = convert(args[i] as ir.Expr, type);
  return type;
}

export function rows(m: ir.MatrixTypeNode) {
  return 2 + ((m[0] - ir.mat2x2Kind) % 3);
}

function cols(m: ir.MatrixTypeNode) {
  return 2 + Math.floor((m[0] - ir.mat2x2Kind) / 3);
}

function matrix(c: number, r: number, scalar: Type) {
  return shape(ir.mat2x2Kind + (c - 2) * 3 + r - 2, scalar);
}

export function binary(op: ir.BinaryOperator, lhs: ir.Expr, rhs: ir.Expr): ir.BinaryNode {
  const a = lhs[1];
  const b = rhs[1];
  const shift = op === '<<' || op === '>>';
  const base = shift ? basis(a) : shared(basis(a), basis(b));
  let type: Type;
  if (op === '&&' || op === '||') {
    type = ir.bool;
  } else if (op === '*' && ir.isMatrixType(a) && ir.isMatrixType(b)) {
    type = matrix(cols(b), rows(a), base);
  } else if (op === '*' && ir.isMatrixType(a) && ir.isVectorType(b)) {
    type = vector(rows(a), base);
  } else if (op === '*' && ir.isVectorType(a) && ir.isMatrixType(b)) {
    type = vector(cols(b), base);
  } else {
    const comparison = !shift && (op === '<' || op === '>' || op.endsWith('='));
    type = changeBasis(
      ir.isVectorType(a) || ir.isMatrixType(a) ? a : b,
      comparison ? ir.bool : base,
    );
  }
  return [ir.binaryKind, type, op, convert(lhs, base), convert(rhs, shift ? ir.u32 : base)];
}

export function access(space: ir.AddressSpace): ir.AccessMode {
  return space === 'storage' || space === 'uniform' || space === 'immediate'
    ? 'read'
    : 'read_write';
}

export function pointer(expr: ir.Expr): ir.PtrTypeNode {
  let root = expr;
  while (root[0] === ir.memberKind || root[0] === ir.swizzleKind || root[0] === ir.indexKind) {
    root = root[2];
    const t = root[1];
    if (typeof t !== 'number' && t[0] === ir.ptrKind) return [ir.ptrKind, t[1], expr[1], t[3]];
  }
  if (root[0] === ir.derefKind) {
    const t = root[2][1];
    if (typeof t !== 'number' && t[0] === ir.ptrKind) return [ir.ptrKind, t[1], expr[1], t[3]];
  }
  const space = root[0] === ir.globalVarKind ? (root[3] ?? 'private') : 'function';
  return [ir.ptrKind, space, expr[1], (root[0] === ir.globalVarKind && root[4]) || access(space)];
}

export function member(obj: ir.Expr, name: string): ir.Expr {
  let type = unwrap(obj[1]);
  if (ir.isVectorType(type)) return [ir.swizzleKind, vector(name.length, basis(type)), obj, name];
  if (typeof type !== 'number' && type[0] === ir.intrinsicTypeKind) type = type[1];
  const field =
    typeof type !== 'number' && type[0] === ir.structKind
      ? type[2].find((m) => m[0] === name)?.[1]
      : undefined;
  return [ir.memberKind, field ?? ir.voidType, obj, name];
}

export function index(obj: ir.Expr, at: ir.Expr): ir.IndexNode {
  const t = unwrap(obj[1]);
  const type = array(t)
    ? t[1]
    : ir.isVectorType(t)
      ? basis(t)
      : ir.isMatrixType(t)
        ? vector(rows(t), basis(t))
        : ir.voidType;
  return [ir.indexKind, type, obj, at];
}

// Fold common integer counts. Keep the expression for overrides, calls,
// and cases where JavaScript arithmetic would lose information.
export function integer(expr: ir.Expr): number | undefined {
  return fold(expr);
}

function fold(expr: ir.Expr, values?: Map<ir.Expr, number | undefined>): number | undefined {
  switch (expr[0]) {
    case ir.globalConstKind:
    case ir.constKind: {
      // Reusing a constant twice at each step must not double the work.
      values ??= new Map();
      if (values.has(expr)) return values.get(expr);
      values.set(expr, undefined);
      const value = fold(expr[3], values);
      values.set(expr, value);
      return value;
    }
    case ir.literalKind:
      return typeof expr[2] === 'number' && Number.isSafeInteger(expr[2]) ? expr[2] : undefined;
    case ir.unaryKind: {
      const n = fold(expr[3], values);
      return n !== undefined && expr[2] === '-' ? -n : undefined;
    }
    case ir.binaryKind: {
      const a = fold(expr[3], values);
      const b = fold(expr[4], values);
      if (a === undefined || b === undefined) return undefined;
      let n: number;
      switch (expr[2]) {
        case '+':
          n = a + b;
          break;
        case '-':
          n = a - b;
          break;
        case '*':
          n = a * b;
          break;
        case '/':
          n = Math.trunc(a / b);
          break;
        case '%':
          n = a % b;
          break;
        case '<<':
          n = a * 2 ** b;
          break;
        case '>>':
          n = Math.floor(a / 2 ** b);
          break;
        default:
          return undefined;
      }
      return Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff ? n : undefined;
    }
  }
}
