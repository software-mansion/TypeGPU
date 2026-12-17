// Random well-typed IR modules that print to valid WGSL. Every Naga rejection of one is a printer
// bug, a bug in this generator, or a gap in the IR spec.
import * as ir from '../../../src/wgsir/index.ts';
import { forEachChild } from '../../../src/wgsir/meta.ts';

type Rand = () => number;

export function mulberry32(seed: number): Rand {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Stage = 'compute' | 'vertex' | 'fragment' | 'helper';

interface Value {
  readonly node: ir.ExprNode;
  readonly type: ir.TypeNode;
  /** Not a const-expression, so operations on it aren't evaluated when the shader is created */
  readonly runtime: boolean;
  readonly writable: boolean;
  /** Only usable in compute entry points */
  readonly computeOnly?: boolean;
}

interface Expr {
  readonly node: ir.ExprNode;
  readonly runtime: boolean;
}

interface Fn {
  readonly node: ir.FnDecl;
  readonly params: readonly ir.ParamDecl[];
  readonly returnType: ir.TypeNode;
}

const STRUCT_HINTS = [
  'S',
  'Data',
  'Particle',
  'Item',
  'result',
  undefined,
  'my struct!',
  'loop',
  '__x',
];
const GLOBAL_HINTS = [
  'value',
  'result',
  'x',
  'data',
  'count',
  'S',
  'main',
  'f32',
  'sin',
  'i',
  undefined,
  'tmp',
  '1bad',
  'ünïcode',
  'a',
];
const FN_HINTS = [
  'helper',
  'compute',
  'f',
  'main',
  'value',
  'result',
  'select',
  'S',
  undefined,
  'x',
];
const LOCAL_HINTS = [
  'x',
  'i',
  'result',
  'value',
  'tmp',
  'v',
  'data',
  'count',
  'sin',
  'f32',
  'loop',
  'main',
  'helper',
  '_',
  'a b',
  undefined,
  'a',
  'S',
];
const MEMBER_NAMES = ['a', 'b', 'pos', 'color', 'value', 'n', 'weights'];
const COMMENTS = ['a comment', 'two\nlines', '*/ not a block', 'ünïcode'];

const SCALARS = [ir.f32, ir.i32, ir.u32, ir.bool] as const;

function isInt(t: ir.TypeNode) {
  return t === ir.i32 || t === ir.u32;
}
function isFloat(t: ir.TypeNode) {
  return t === ir.f32 || t === ir.f16;
}
function isNumericScalar(t: ir.TypeNode) {
  return isInt(t) || isFloat(t);
}
function isVector(t: ir.TypeNode): t is ir.VectorTypeNode {
  return ir.isVectorType(t);
}
function isMatrix(t: ir.TypeNode): t is ir.MatrixTypeNode {
  return ir.isMatrixType(t);
}
function vecSize(t: ir.VectorTypeNode) {
  return t[0] - ir.vec2Kind + 2;
}
function vec(n: number, component: ir.TypeNode): ir.VectorTypeNode {
  return [ir.vec2Kind + n - 2, component] as unknown as ir.VectorTypeNode;
}
/** Columns and rows of a matrix */
function matSize(t: ir.MatrixTypeNode): [number, number] {
  const i = t[0] - ir.mat2x2Kind;
  return [Math.floor(i / 3) + 2, (i % 3) + 2];
}
function mat(cols: number, rows: number, component: ir.TypeNode): ir.MatrixTypeNode {
  return [ir.mat2x2Kind + (cols - 2) * 3 + (rows - 2), component] as unknown as ir.MatrixTypeNode;
}
function scalarOf(t: ir.TypeNode): ir.TypeNode {
  return isVector(t) || isMatrix(t) ? t[1] : t;
}

function typesEqual(a: ir.TypeNode, b: ir.TypeNode): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a[0] !== b[0]) return false;
  if (a[0] === ir.structKind) return false;
  for (let i = 1; i < a.length; i++) {
    const x = a[i];
    const y = (b as readonly unknown[])[i];
    if (x === y) continue;
    if (typeof x !== 'object' || typeof y !== 'object') return false;
    if (!typesEqual(x as ir.TypeNode, y as ir.TypeNode)) return false;
  }
  return true;
}

class Generator {
  readonly #r: Rand;
  readonly f16: boolean;
  readonly structs: ir.StructTypeNode[] = [];
  /** Struct types that can live in buffers (no bools, no f16) */
  readonly hostShareable: ir.StructTypeNode[] = [];
  readonly globals: Value[] = [];
  readonly fns: Fn[] = [];
  readonly roots: ir.RootNode[] = [];
  readonly bindings = new Map<ir.GroupAttributeNode | ir.BindingAttributeNode, number>();
  readonly directives: ir.DirectiveNode[] = [];
  #nextBinding = 0;
  #nextId = 0;
  readonly #group: ir.GroupAttributeNode = [ir.groupKind, undefined];
  readonly #privateRuntime = new Map<string, Value>();
  /** `let`s that only reference globals, put into several functions as the same node */
  readonly #sharedLets: Value[] = [];
  /** Parameters put into several functions as the same node */
  readonly #sharedParams: ir.ParamDecl[] = [];

  // Per function
  #scopes: Value[][] = [];
  #stage: Stage = 'helper';
  #returnType: ir.TypeNode = ir.voidType;
  /** Innermost breakable statement */
  #breakable: ('loop' | 'switch')[] = [];
  #budget = 0;

  constructor(seed: number) {
    this.#r = mulberry32(seed);
    this.f16 = this.#r() < 0.25;
  }

  // -------------------------------------------------------------------------------------------
  // Randomness
  // -------------------------------------------------------------------------------------------

  chance(p: number) {
    return this.#r() < p;
  }
  int(lo: number, hi: number) {
    return lo + Math.floor(this.#r() * (hi - lo + 1));
  }
  pick<T>(items: readonly T[]): T {
    return items[Math.floor(this.#r() * items.length)] as T;
  }

  shuffle<T>(items: readonly T[]): T[] {
    const copy = items.slice();
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(this.#r() * (i + 1));
      [copy[i], copy[j]] = [copy[j] as T, copy[i] as T];
    }
    return copy;
  }

  // -------------------------------------------------------------------------------------------
  // Types
  // -------------------------------------------------------------------------------------------

  scalar(withBool = true): ir.TypeNode {
    const choices: ir.TypeNode[] = withBool ? [...SCALARS] : [ir.f32, ir.i32, ir.u32];
    if (this.f16 && withBool) choices.push(ir.f16);
    return this.pick(choices);
  }

  /** A constructible type for locals and private variables */
  type(depth = 0): ir.TypeNode {
    const roll = this.#r();
    if (roll < 0.35 || depth > 1) return this.scalar();
    if (roll < 0.65) return vec(this.int(2, 4), this.scalar());
    if (roll < 0.75)
      return mat(this.int(2, 4), this.int(2, 4), this.f16 && this.chance(0.3) ? ir.f16 : ir.f32);
    if (roll < 0.85 && this.structs.length > 0) return this.pick(this.structs);
    return [ir.arrayKind, this.type(depth + 1), this.int(1, 4)];
  }

  /** A host-shareable type for buffers */
  shareable(depth = 0): ir.TypeNode {
    const roll = this.#r();
    if (roll < 0.3 || depth > 1) return this.scalar(false);
    if (roll < 0.6) return vec(this.int(2, 4), this.scalar(false));
    if (roll < 0.7) return mat(this.int(2, 4), this.int(2, 4), ir.f32);
    if (roll < 0.85 && this.hostShareable.length > 0) return this.pick(this.hostShareable);
    return [ir.arrayKind, this.shareable(depth + 1), this.int(1, 4)];
  }

  makeStruct(shareable: boolean): ir.StructTypeNode {
    const names = this.shuffle(MEMBER_NAMES).slice(0, this.int(1, 4));
    const members: ir.StructMemberNode[] = names.map((name) => [
      name,
      shareable ? this.shareable(1) : this.type(1),
      [],
    ]);
    const node: ir.StructTypeNode = [ir.structKind, this.pick(STRUCT_HINTS), members];
    this.structs.push(node);
    if (shareable) this.hostShareable.push(node);
    return node;
  }

  // -------------------------------------------------------------------------------------------
  // Values in scope
  // -------------------------------------------------------------------------------------------

  #visible(): Value[] {
    const values = this.globals.filter((g) => !g.computeOnly || this.#stage === 'compute');
    for (const scope of this.#scopes) values.push(...scope);
    return values;
  }

  #declare(value: Value) {
    (this.#scopes[this.#scopes.length - 1] as Value[]).push(value);
  }

  /** A value of exactly `type` that isn't a const-expression, made a private variable if needed */
  runtimeLeaf(type: ir.TypeNode, noLets = false): ir.ExprNode {
    const candidates = this.#visible().filter(
      (v) => v.runtime && typesEqual(v.type, type) && !(noLets && v.node[0] === ir.letKind),
    );
    if (candidates.length > 0 && this.chance(0.85)) {
      return this.pick(candidates).node;
    }
    const key = JSON.stringify(type, (_, v) =>
      Array.isArray(v) && v[0] === ir.structKind ? this.structs.indexOf(v as never) : v,
    );
    let value = this.#privateRuntime.get(key);
    if (!value) {
      const decl: ir.GlobalVarDecl = [
        ir.globalVarKind,
        type,
        this.pick(GLOBAL_HINTS),
        undefined,
        [],
        'private',
        undefined,
      ];
      value = { node: decl, type, runtime: true, writable: true };
      this.#privateRuntime.set(key, value);
      this.globals.push(value);
    }
    return value.node;
  }

  // -------------------------------------------------------------------------------------------
  // Expressions
  // -------------------------------------------------------------------------------------------

  /** A literal of `type`. `wide` allows extreme values, which overflow in arithmetic. */
  literal(type: ir.TypeNode, wide: boolean): ir.LiteralNode {
    const lit = (value: number | boolean | bigint): ir.LiteralNode => [ir.literalKind, type, value];
    switch (type) {
      case ir.bool:
        return lit(this.chance(0.5));
      case ir.i32:
        if (wide && this.chance(0.2)) return lit(this.pick([-2147483648, 2147483647, -1, 0]));
        return lit(this.int(-9, 9));
      case ir.u32:
        if (wide && this.chance(0.2)) return lit(this.pick([4294967295, 0, 2147483648]));
        return lit(this.int(0, 9));
      case ir.abstractInt:
        if (wide && this.chance(0.1))
          return lit(this.pick([9007199254740993n, 2n ** 62n, -(2n ** 63n)]));
        return lit(this.int(0, 9));
      case ir.f32:
        if (wide && this.chance(0.15))
          return lit(
            this.pick([3.4028234663852886e38, -1.1754943508222875e-38, -0, 1e-7, 123456789]),
          );
        return lit(Math.fround((this.#r() - 0.5) * 20));
      case ir.f16:
        if (wide && this.chance(0.15)) return lit(this.pick([65504, -0, 0.000061035156]));
        return lit(Math.round((this.#r() - 0.5) * 40) / 4);
      case ir.abstractFloat:
        if (wide && this.chance(0.15)) return lit(this.pick([1e300, 2, -0.5, 1e-300]));
        return lit(Math.round((this.#r() - 0.5) * 80) / 8);
    }
    throw new Error(`no literal of ${JSON.stringify(type)}`);
  }

  /** A const-expression of a constructible concrete type (literals and constructors of them) */
  constant(type: ir.TypeNode, wide = false): ir.ExprNode {
    if (typeof type === 'number') return this.literal(type, wide);
    if (isVector(type)) {
      if (this.chance(0.2)) return [ir.constructKind, type, []];
      if (this.chance(0.3)) return [ir.constructKind, type, [this.literal(type[1], wide)]];
      return [
        ir.constructKind,
        type,
        Array.from({ length: vecSize(type) }, () => this.literal(type[1], wide)),
      ];
    }
    if (isMatrix(type)) {
      const [cols, rows] = matSize(type);
      if (this.chance(0.4)) return [ir.constructKind, type, []];
      return [
        ir.constructKind,
        type,
        Array.from({ length: cols }, () => this.constant(vec(rows, type[1]), wide)),
      ];
    }
    if (type[0] === ir.structKind) {
      if (this.chance(0.3)) return [ir.constructKind, type, []];
      return [ir.constructKind, type, type[2].map(([, member]) => this.constant(member, wide))];
    }
    if (type[0] === ir.arrayKind) {
      if (this.chance(0.3)) return [ir.constructKind, type, []];
      const count = type[2] as number;
      return [
        ir.constructKind,
        type,
        Array.from({ length: count }, () => this.constant(type[1], wide)),
      ];
    }
    throw new Error(`no constant of ${JSON.stringify(type)}`);
  }

  /**
   * An expression of `type`.
   * - `wide`: literals may be extreme (the expression isn't an operand of arithmetic)
   * - `abstract`: a leaf may be an abstract value that converts to `type`
   */
  expr(type: ir.TypeNode, depth: number, wide = false, abstract = false): Expr {
    if (depth <= 0 || this.#budget-- <= 0) return this.leaf(type, wide, abstract);
    const roll = this.#r();
    if (typeof type === 'number') {
      if (type === ir.bool) return this.boolExpr(depth);
      if (roll < 0.5) return this.arith(type, depth);
      if (roll < 0.6 && isInt(type)) return this.bits(type, depth);
      if (roll < 0.7) return this.builtinScalar(type, depth);
      if (roll < 0.8) return this.access(type, depth) ?? this.leaf(type, wide, abstract);
      if (roll < 0.87) return this.callTo(type, depth) ?? this.leaf(type, wide, abstract);
      if (roll < 0.92) return this.conversion(type, depth);
      return this.select(type, depth, wide);
    }
    if (isVector(type) && type[1] === ir.bool) {
      if (roll < 0.3) return this.boolVector(type, depth);
      if (roll < 0.5) return this.constructVector(type, depth, wide);
      if (roll < 0.7) return this.access(type, depth) ?? this.leaf(type, wide, abstract);
      return this.select(type, depth, wide);
    }
    if (isVector(type)) {
      if (roll < 0.3) return this.arith(type, depth);
      if (roll < 0.45) return this.constructVector(type, depth, wide);
      if (roll < 0.55) return this.access(type, depth) ?? this.leaf(type, wide, abstract);
      if (roll < 0.65 && isMatrixVectorPossible(type)) return this.matVec(type, depth);
      if (roll < 0.75) return this.builtinVector(type, depth);
      if (roll < 0.82) return this.callTo(type, depth) ?? this.leaf(type, wide, abstract);
      if (roll < 0.9 && type[1] === ir.bool) return this.boolVector(type, depth);
      return this.select(type, depth, wide);
    }
    if (isMatrix(type)) {
      if (roll < 0.3) return this.matMat(type, depth);
      if (roll < 0.5) {
        const lhs = this.expr(type, depth - 1);
        const rhs = this.expr(type, depth - 1);
        return this.guardRuntime(type, '+', lhs, rhs, depth, this.pick(['+', '-']));
      }
      if (roll < 0.6) {
        const [cols, rows] = matSize(type);
        const inner = this.expr(mat(rows, cols, type[1]), depth - 1);
        return {
          node: [ir.builtinCallKind, type, 'transpose', [inner.node]],
          runtime: inner.runtime,
        };
      }
      if (roll < 0.75) {
        const [cols, rows] = matSize(type);
        const columns = Array.from({ length: cols }, () =>
          this.expr(vec(rows, type[1]), depth - 1, wide),
        );
        return {
          node: [ir.constructKind, type, columns.map((c) => c.node)],
          runtime: columns.some((c) => c.runtime),
        };
      }
      return this.access(type, depth) ?? this.leaf(type, wide, abstract);
    }
    if (type[0] === ir.structKind || type[0] === ir.arrayKind) {
      if (roll < 0.4) {
        const parts =
          type[0] === ir.structKind
            ? type[2].map(([, member]) => this.expr(member, depth - 1, wide, true))
            : Array.from({ length: type[2] as number }, () =>
                this.expr(type[1], depth - 1, wide, true),
              );
        return {
          node: [ir.constructKind, type, parts.map((p) => p.node)],
          runtime: parts.some((p) => p.runtime),
        };
      }
      if (roll < 0.6) return this.callTo(type, depth) ?? this.leaf(type, wide, abstract);
      return this.access(type, depth) ?? this.leaf(type, wide, abstract);
    }
    return this.leaf(type, wide, abstract);
  }

  leaf(type: ir.TypeNode, wide: boolean, abstract: boolean): Expr {
    const values = this.#visible().filter((v) => typesEqual(v.type, type));
    const roll = this.#r();
    if (abstract && roll < 0.15 && isNumericScalar(type)) {
      const abstracts = this.#visible().filter(
        (v) => v.type === ir.abstractInt || (v.type === ir.abstractFloat && isFloat(type)),
      );
      if (abstracts.length > 0 && this.chance(0.5))
        return { node: this.pick(abstracts).node, runtime: false };
      return {
        node: this.literal(
          isFloat(type) && this.chance(0.5) ? ir.abstractFloat : ir.abstractInt,
          false,
        ),
        runtime: false,
      };
    }
    if (values.length > 0 && roll < 0.7) {
      const value = this.pick(values);
      return { node: value.node, runtime: value.runtime };
    }
    if (roll < 0.85 || typeof type === 'object') {
      return { node: this.constant(type, wide), runtime: false };
    }
    return { node: this.runtimeLeaf(type), runtime: true };
  }

  /** `lhs op rhs`, with one operand made a runtime value when both are constants */
  guardRuntime(
    type: ir.TypeNode,
    _: string,
    lhs: Expr,
    rhs: Expr,
    _depth: number,
    op: ir.BinaryOperator,
    lhsType = type,
  ): Expr {
    let left = lhs;
    if (!lhs.runtime && !rhs.runtime) {
      left = { node: this.runtimeLeaf(lhsType), runtime: true };
    }
    return { node: [ir.binaryKind, type, op, left.node, rhs.node], runtime: true };
  }

  arith(type: ir.TypeNode, depth: number): Expr {
    const scalar = scalarOf(type);
    const ops: ir.BinaryOperator[] = ['+', '-', '*'];
    if (isFloat(scalar) || this.chance(0.5)) ops.push('/', '%');
    const op = this.pick(ops);
    if (this.chance(0.1) && scalar !== ir.u32) {
      // A negated constant can overflow at shader creation
      const inner = this.expr(type, depth - 1);
      return {
        node: [ir.unaryKind, type, '-', inner.runtime ? inner.node : this.runtimeLeaf(type)],
        runtime: true,
      };
    }
    const lhs = this.expr(type, depth - 1);
    let rhs: Expr;
    let rhsType = type;
    if (isVector(type) && (op === '*' || op === '/') && this.chance(0.3)) {
      rhsType = scalar;
    }
    if ((op === '/' || op === '%') && isInt(scalar)) {
      // Never a constant zero, never `MIN / -1` evaluated at shader creation
      const divisor = this.int(1, 9);
      rhs = this.chance(0.5)
        ? {
            node:
              rhsType === scalar
                ? [ir.literalKind, scalar, divisor]
                : [ir.constructKind, rhsType, [[ir.literalKind, scalar, divisor]]],
            runtime: false,
          }
        : // Naga sees literal zeros in a `let` initializer, `let d = vec2i(x, 0); y / d` fails
          { node: this.runtimeLeaf(rhsType, true), runtime: true };
    } else {
      rhs = this.expr(rhsType, depth - 1, false, rhsType === scalar && scalar !== ir.bool);
    }
    return this.guardRuntime(type, op, lhs, rhs, depth, op);
  }

  bits(type: ir.TypeNode, depth: number): Expr {
    const roll = this.#r();
    if (roll < 0.3) {
      const op = this.pick(['<<', '>>'] as const);
      const lhs = this.expr(type, depth - 1);
      const shift = this.chance(0.5)
        ? {
            node: this.literal(this.chance(0.3) ? ir.abstractInt : ir.u32, false) as ir.ExprNode,
            runtime: false,
          }
        : { node: this.runtimeLeaf(ir.u32), runtime: true };
      return this.guardRuntime(type, op, lhs, shift, depth, op);
    }
    if (roll < 0.45) {
      const inner = this.expr(type, depth - 1);
      return { node: [ir.unaryKind, type, '~', inner.node], runtime: inner.runtime };
    }
    const op = this.pick(['&', '|', '^'] as const);
    const lhs = this.expr(type, depth - 1);
    const rhs = this.expr(type, depth - 1, false, true);
    return {
      node: [ir.binaryKind, type, op, lhs.node, rhs.node],
      runtime: lhs.runtime || rhs.runtime,
    };
  }

  boolExpr(depth: number): Expr {
    const roll = this.#r();
    if (roll < 0.4) {
      const t = this.chance(0.8) ? this.scalar(false) : ir.bool;
      const ops: ir.BinaryOperator[] =
        t === ir.bool ? ['==', '!='] : ['==', '!=', '<', '<=', '>', '>='];
      const lhs = this.expr(t, depth - 1, true);
      const rhs = this.expr(t, depth - 1, true, t !== ir.bool);
      return {
        node: [ir.binaryKind, ir.bool, this.pick(ops), lhs.node, rhs.node],
        runtime: lhs.runtime || rhs.runtime,
      };
    }
    if (roll < 0.6) {
      const lhs = this.expr(ir.bool, depth - 1);
      const rhs = this.expr(ir.bool, depth - 1);
      return {
        node: [
          ir.binaryKind,
          ir.bool,
          this.pick(['&&', '||', '&', '|', '==', '!=']),
          lhs.node,
          rhs.node,
        ],
        runtime: lhs.runtime || rhs.runtime,
      };
    }
    if (roll < 0.7) {
      const inner = this.expr(ir.bool, depth - 1);
      return { node: [ir.unaryKind, ir.bool, '!', inner.node], runtime: inner.runtime };
    }
    if (roll < 0.8) {
      const inner = this.expr(vec(this.int(2, 4), ir.bool), depth - 1);
      return {
        node: [ir.builtinCallKind, ir.bool, this.pick(['any', 'all']), [inner.node]],
        runtime: inner.runtime,
      };
    }
    if (roll < 0.9) return this.access(ir.bool, depth) ?? this.leaf(ir.bool, true, false);
    return this.callTo(ir.bool, depth) ?? this.leaf(ir.bool, true, false);
  }

  boolVector(type: ir.VectorTypeNode, depth: number): Expr {
    const operand = vec(vecSize(type), this.scalar(false));
    const lhs = this.expr(operand, depth - 1);
    const rhs = this.expr(operand, depth - 1);
    return {
      node: [ir.binaryKind, type, this.pick(['==', '!=', '<', '>=']), lhs.node, rhs.node],
      runtime: lhs.runtime || rhs.runtime,
    };
  }

  builtinScalar(type: ir.TypeNode, depth: number): Expr {
    if (isFloat(type)) {
      const roll = this.#r();
      if (roll < 0.4) {
        const name = this.pick(['abs', 'sin', 'cos', 'floor', 'ceil', 'fract', 'sqrt', 'exp']);
        const arg = this.expr(type, depth - 1);
        const node =
          name === 'sqrt' || name === 'exp'
            ? arg.runtime
              ? arg.node
              : this.runtimeLeaf(type)
            : arg.node;
        return {
          node: [ir.builtinCallKind, type, name, [node]],
          runtime: arg.runtime || node !== arg.node,
        };
      }
      if (roll < 0.6) {
        const a = this.expr(type, depth - 1, true);
        const b = this.expr(type, depth - 1, true, true);
        return {
          node: [ir.builtinCallKind, type, this.pick(['min', 'max']), [a.node, b.node]],
          runtime: a.runtime || b.runtime,
        };
      }
      if (roll < 0.8) {
        const v = vec(this.int(2, 4), type);
        const a = this.expr(v, depth - 1);
        const b = this.expr(v, depth - 1);
        return {
          node: [ir.builtinCallKind, type, 'dot', [a.node, b.node]],
          runtime: a.runtime || b.runtime,
        };
      }
      if (type === ir.f32 && roll < 0.9) {
        const bits = this.expr(ir.u32, depth - 1);
        return {
          node: [
            ir.builtinCallKind,
            ir.f32,
            'bitcast',
            [bits.runtime ? bits.node : this.runtimeLeaf(ir.u32)],
          ],
          runtime: true,
        };
      }
      const v = this.expr(vec(this.int(2, 4), type), depth - 1);
      return { node: [ir.builtinCallKind, type, 'length', [v.node]], runtime: v.runtime };
    }
    const name = this.pick(['abs', 'min', 'max', 'countOneBits', 'reverseBits', 'clamp']);
    if (name === 'clamp') {
      // Constant bounds have to be in order
      const x = this.expr(type, depth - 1);
      const lo = this.int(0, 4);
      return {
        node: [
          ir.builtinCallKind,
          type,
          name,
          [x.node, [ir.literalKind, type, lo], [ir.literalKind, type, lo + this.int(0, 4)]],
        ],
        runtime: x.runtime,
      };
    }
    if (name === 'abs') {
      return { node: [ir.builtinCallKind, type, name, [this.runtimeLeaf(type)]], runtime: true };
    }
    const args = Array.from({ length: name === 'min' || name === 'max' ? 2 : 1 }, () =>
      this.expr(type, depth - 1),
    );
    return {
      node: [ir.builtinCallKind, type, name, args.map((a) => a.node)],
      runtime: args.some((a) => a.runtime),
    };
  }

  builtinVector(type: ir.VectorTypeNode, depth: number): Expr {
    const component = type[1];
    if (isFloat(component)) {
      if (vecSize(type) === 3 && this.chance(0.3)) {
        const a = this.expr(type, depth - 1);
        const b = this.expr(type, depth - 1);
        return {
          node: [ir.builtinCallKind, type, 'cross', [a.node, b.node]],
          runtime: a.runtime || b.runtime,
        };
      }
      if (this.chance(0.3)) {
        // `normalize` of a constant zero vector is an error at shader creation
        return {
          node: [ir.builtinCallKind, type, 'normalize', [this.runtimeLeaf(type)]],
          runtime: true,
        };
      }
      const a = this.expr(type, depth - 1);
      const b = this.expr(type, depth - 1);
      const t = this.expr(type, depth - 1);
      return {
        node: [ir.builtinCallKind, type, 'mix', [a.node, b.node, t.node]],
        runtime: a.runtime || b.runtime || t.runtime,
      };
    }
    if (component === ir.bool) {
      return this.boolVector(type, depth);
    }
    const a = this.expr(type, depth - 1);
    return {
      node: [ir.builtinCallKind, type, this.pick(['abs', 'countOneBits', 'reverseBits']), [a.node]],
      runtime: a.runtime,
    };
  }

  conversion(type: ir.TypeNode, depth: number): Expr {
    const from = this.scalar();
    const inner = this.expr(from, depth - 1);
    // Float to integer conversions of constants out of range are errors at shader creation
    const node =
      isFloat(from) && !isFloat(type) && !inner.runtime ? this.runtimeLeaf(from) : inner.node;
    return {
      node: [ir.constructKind, type, [node]],
      runtime: inner.runtime || node !== inner.node,
    };
  }

  select(type: ir.TypeNode, depth: number, wide = false): Expr {
    const f = this.expr(type, depth - 1, wide);
    const t = this.expr(type, depth - 1, wide);
    const condType = isVector(type) && this.chance(0.3) ? vec(vecSize(type), ir.bool) : ir.bool;
    const c = this.expr(condType, depth - 1);
    // Naga 30 fails to evaluate a constant `select` of vectors when an argument is built from a
    // smaller vector: `select(vec4f(vec3f(1f), 2f), vec4f(1f), vec4<bool>(true))` panics
    const fNode =
      isVector(type) && !f.runtime && !t.runtime && !c.runtime ? this.runtimeLeaf(type) : f.node;
    return {
      node: [ir.builtinCallKind, type, 'select', [fNode, t.node, c.node]],
      runtime: f.runtime || t.runtime || c.runtime || fNode !== f.node,
    };
  }

  constructVector(type: ir.VectorTypeNode, depth: number, wide = false): Expr {
    const n = vecSize(type);
    const component = type[1];
    const roll = this.#r();
    let parts: Expr[];
    if (roll < 0.2) {
      parts = [this.expr(component, depth - 1, wide, true)];
    } else if (roll < 0.5 && n > 2) {
      parts = [
        this.expr(vec(n - 1, component), depth - 1, wide),
        this.expr(component, depth - 1, wide, true),
      ];
    } else {
      parts = Array.from({ length: n }, () => this.expr(component, depth - 1, wide, true));
    }
    return {
      node: [ir.constructKind, type, parts.map((p) => p.node)],
      runtime: parts.some((p) => p.runtime),
    };
  }

  matVec(type: ir.VectorTypeNode, depth: number): Expr {
    const rows = vecSize(type);
    const cols = this.int(2, 4);
    const m = this.expr(mat(cols, rows, type[1]), depth - 1);
    const v = this.expr(vec(cols, type[1]), depth - 1);
    return this.guardRuntime(type, '*', m, v, depth, '*', mat(cols, rows, type[1]));
  }

  matMat(type: ir.MatrixTypeNode, depth: number): Expr {
    const [cols, rows] = matSize(type);
    const k = this.int(2, 4);
    const a = this.expr(mat(k, rows, type[1]), depth - 1);
    const b = this.expr(mat(cols, k, type[1]), depth - 1);
    return this.guardRuntime(type, '*', a, b, depth, '*', mat(k, rows, type[1]));
  }

  /** A member, swizzle or index of something in scope that yields `type` */
  access(type: ir.TypeNode, depth: number): Expr | undefined {
    const values = this.#visible();
    const options: (() => Expr)[] = [];
    for (const value of values) {
      const t = value.type;
      if (
        isVector(t) &&
        (typesEqual(t[1], type) || (isVector(type) && typesEqual(type[1], t[1])))
      ) {
        const letters = this.chance(0.5) ? 'xyzw' : 'rgba';
        const size = typeof type === 'number' ? 1 : vecSize(type as ir.VectorTypeNode);
        options.push(() => {
          let components = '';
          for (let i = 0; i < size; i++) components += letters[this.int(0, vecSize(t) - 1)];
          if (size === 1 && this.chance(0.3)) {
            return {
              node: [ir.indexKind, type, value.node, this.index(vecSize(t), depth)],
              runtime: value.runtime,
            };
          }
          return { node: [ir.swizzleKind, type, value.node, components], runtime: value.runtime };
        });
      }
      if (typeof t === 'object' && t[0] === ir.structKind) {
        for (const [name, memberType] of t[2]) {
          if (typesEqual(memberType, type)) {
            options.push(() => ({
              node: [ir.memberKind, type, value.node, name],
              runtime: value.runtime,
            }));
          }
        }
      }
      if (typeof t === 'object' && t[0] === ir.arrayKind && typesEqual(t[1], type)) {
        const count = t[2] as number;
        options.push(() => ({
          node: [ir.indexKind, type, value.node, this.index(count, depth)],
          runtime: value.runtime || count === 0,
        }));
      }
      if (isMatrix(t) && isVector(type) && typesEqual(vec(matSize(t)[1], t[1]), type)) {
        options.push(() => ({
          node: [ir.indexKind, type, value.node, this.index(matSize(t)[0], depth)],
          runtime: value.runtime,
        }));
      }
    }
    return options.length > 0 ? this.pick(options)() : undefined;
  }

  /** An index below `count` if it's a constant (0 for runtime-sized arrays) */
  index(count: number, depth: number): ir.ExprNode {
    if (count > 0 && this.chance(0.6)) {
      return [ir.literalKind, this.pick([ir.u32, ir.i32, ir.abstractInt]), this.int(0, count - 1)];
    }
    return this.runtimeLeaf(this.pick([ir.u32, ir.i32]));
  }

  callTo(type: ir.TypeNode, depth: number): Expr | undefined {
    const candidates = this.fns.filter((f) => typesEqual(f.returnType, type));
    if (candidates.length === 0) return undefined;
    const fn = this.pick(candidates);
    return { node: [ir.callKind, type, fn.node, this.args(fn, depth)], runtime: true };
  }

  args(fn: Fn, depth: number): ir.ExprNode[] {
    return fn.params.map((param) => {
      const t = param[1];
      if (typeof t === 'object' && t[0] === ir.ptrKind) {
        return [ir.unaryKind, t, '&', this.pointee(t)];
      }
      return this.expr(t, depth - 1, true, true).node;
    });
  }

  /** A variable a pointer of type `ptr` can point at, declared if there's none */
  pointee(ptr: ir.PtrTypeNode): ir.ExprNode {
    const [, space, inner] = ptr;
    const candidates = this.#visible().filter(
      (v) =>
        v.writable &&
        typesEqual(v.type, inner) &&
        ((space === 'function' && v.node[0] === ir.varKind) ||
          (space === 'private' && v.node[0] === ir.globalVarKind && v.node[5] === 'private')),
    );
    if (candidates.length > 0 && this.chance(0.8)) return this.pick(candidates).node;
    if (space === 'private') {
      const decl: ir.GlobalVarDecl = [
        ir.globalVarKind,
        inner,
        this.pick(GLOBAL_HINTS),
        undefined,
        [],
        'private',
        undefined,
      ];
      this.globals.push({ node: decl, type: inner, runtime: true, writable: true });
      return decl;
    }
    // A local declared right before the statement that needs it
    const decl: ir.VarDecl = [ir.varKind, inner, this.pick(LOCAL_HINTS), undefined];
    this.#pending.push(decl);
    this.#declare({ node: decl, type: inner, runtime: true, writable: true });
    return decl;
  }

  #pending: ir.StmtNode[] = [];

  // -------------------------------------------------------------------------------------------
  // Statements
  // -------------------------------------------------------------------------------------------

  /** Statements of a block, in a new scope */
  block(count: number, depth: number, extra?: (out: ir.StmtNode[]) => void): ir.BlockNode {
    // Declarations needed by the statement that contains this block go before that statement
    const outer = this.#pending;
    this.#pending = [];
    this.#scopes.push([]);
    const out: ir.StmtNode[] = [];
    for (let i = 0; i < count; i++) {
      const stmt = this.stmt(depth);
      out.push(...this.#pending.splice(0), stmt);
      if (typeof stmt === 'number' || stmt[0] === ir.returnKind) break;
    }
    extra?.(out);
    out.unshift(...this.#pending.splice(0));
    this.#pending = outer;
    this.#scopes.pop();
    return [ir.blockKind, out];
  }

  #writable(): Value[] {
    return this.#visible().filter((v) => v.writable);
  }

  /** Something assignable: a variable, or a member, element or component of one */
  #target(): { node: ir.ExprNode; type: ir.TypeNode } | undefined {
    const vars = this.#writable();
    if (vars.length === 0) return undefined;
    const v = this.pick(vars);
    let node: ir.ExprNode = v.node;
    let type = v.type;
    for (let i = 0; i < 2 && this.chance(0.4); i++) {
      if (typeof type !== 'object') break;
      if (type[0] === ir.structKind) {
        const [name, memberType] = this.pick(type[2]);
        node = [ir.memberKind, memberType, node, name];
        type = memberType;
      } else if (type[0] === ir.arrayKind) {
        const element = type[1];
        node = [ir.indexKind, element, node, this.index(type[2] as number, 1)];
        type = element;
      } else if (isVector(type)) {
        const component = type[1];
        node = [ir.swizzleKind, component, node, 'xyzw'[this.int(0, vecSize(type) - 1)] as string];
        type = component;
      } else if (isMatrix(type)) {
        const column = vec(matSize(type)[1], type[1]);
        node = [ir.indexKind, column, node, this.index(matSize(type)[0], 1)];
        type = column;
      }
    }
    if (
      typeof type === 'object' &&
      (type[0] === ir.atomicKind || (type[0] === ir.arrayKind && type[2] === 0))
    ) {
      return undefined;
    }
    return { node, type };
  }

  hint(): string | undefined {
    return this.pick(LOCAL_HINTS);
  }

  stmt(depth: number): ir.StmtNode {
    this.#budget = 30;
    const roll = this.#r();
    const e = Math.min(depth + 1, 3);
    if (roll < 0.18) {
      const type = this.type();
      if (this.chance(0.15)) {
        // An abstract initializer for a concrete let, `let v: vec2u = vec2(1, 2);`
        const element = isVector(type)
          ? type[1]
          : typeof type === 'object' && type[0] === ir.arrayKind
            ? type[1]
            : undefined;
        if (element !== undefined && isNumericScalar(element)) {
          const size = isVector(type) ? vecSize(type) : ((type as ir.ArrayTypeNode)[2] as number);
          const abstractType: ir.TypeNode = isVector(type)
            ? vec(size, ir.abstractInt)
            : [ir.arrayKind, ir.abstractInt, size];
          const values = Array.from({ length: size }, () => this.literal(ir.abstractInt, false));
          const decl: ir.LetDecl = [
            ir.letKind,
            type,
            this.hint(),
            [ir.constructKind, abstractType, values],
          ];
          this.#declare({ node: decl, type, runtime: true, writable: false });
          return decl;
        }
      }
      const init = this.expr(type, e, true);
      const decl: ir.LetDecl = [ir.letKind, type, this.hint(), init.node];
      // Naga folds a `let` with a constant initializer like a `const`, so `x / zeroLet` fails
      this.#declare({ node: decl, type, runtime: init.runtime, writable: false });
      return decl;
    }
    if (roll < 0.3) {
      const type = this.type();
      const init = this.chance(0.7) ? this.expr(type, e, true).node : undefined;
      const decl: ir.VarDecl = [ir.varKind, type, this.hint(), init];
      this.#declare({ node: decl, type, runtime: true, writable: true });
      return decl;
    }
    if (roll < 0.34) {
      const type = this.pick<ir.TypeNode>([
        ir.abstractInt,
        ir.abstractFloat,
        ir.f32,
        ir.i32,
        ir.u32,
      ]);
      const decl: ir.ConstDecl = [ir.constKind, type, this.hint(), this.literal(type, false)];
      this.#declare({ node: decl, type, runtime: false, writable: false });
      return decl;
    }
    if (roll < 0.5) {
      const target = this.#target();
      if (target) {
        const t = target.type;
        const scalar = scalarOf(t);
        if (isNumericScalar(scalar) && !isMatrix(t) && this.chance(0.4)) {
          const op = this.pick(
            isInt(scalar)
              ? (['+=', '-=', '*=', '&=', '|=', '^='] as const)
              : (['+=', '-=', '*='] as const),
          );
          return [ir.assignKind, op, target.node, this.expr(t, e, false, true).node];
        }
        if (isInt(t) && this.chance(0.3)) {
          return [ir.incDecKind, this.pick(['++', '--']), target.node];
        }
        return [ir.assignKind, '=', target.node, this.expr(t, e, true, true).node];
      }
    }
    if (roll < 0.58 && depth > 0) {
      const cond = this.expr(ir.bool, e);
      const then = this.block(this.int(0, 3), depth - 1);
      let otherwise: ir.BlockNode | ir.IfNode | undefined;
      if (this.chance(0.3)) {
        otherwise = [
          ir.ifKind,
          this.expr(ir.bool, e).node,
          this.block(this.int(0, 2), depth - 1),
          this.chance(0.5) ? this.block(1, depth - 1) : undefined,
        ];
      } else if (this.chance(0.4)) {
        otherwise = this.block(this.int(0, 2), depth - 1);
      }
      return [ir.ifKind, cond.node, then, otherwise];
    }
    if (roll < 0.62 && depth > 0) {
      const t = this.pick<ir.TypeNode>([ir.i32, ir.u32]);
      const selector = this.expr(t, e);
      const values = [...new Set(Array.from({ length: this.int(1, 3) }, () => this.int(0, 6)))];
      this.#breakable.push('switch');
      const clauses: ir.CaseClauseNode[] = values.map((v) => [
        ir.caseClauseKind,
        false,
        [[ir.literalKind, this.chance(0.2) ? ir.abstractInt : t, v]],
        this.block(this.int(0, 2), depth - 1),
      ]);
      if (this.chance(0.5) && clauses.length > 0) {
        const last = clauses.pop() as ir.CaseClauseNode;
        clauses.push([ir.caseClauseKind, true, last[2], last[3]]);
      } else {
        clauses.splice(this.int(0, clauses.length), 0, [
          ir.caseClauseKind,
          true,
          [],
          this.block(this.int(0, 1), depth - 1),
        ]);
      }
      this.#breakable.pop();
      return [ir.switchKind, selector.node, clauses];
    }
    if (roll < 0.7 && depth > 0) {
      return this.loopStmt(depth, e);
    }
    if (roll < 0.74 && this.#breakable.length > 0) {
      if (this.#breakable[this.#breakable.length - 1] === 'loop' && this.chance(0.4))
        return ir.continueStmt;
      return ir.breakStmt;
    }
    if (roll < 0.82) {
      return this.callStmt(e);
    }
    if (roll < 0.85) {
      const a = this.int(0, 5);
      return [
        ir.constAssertKind,
        [
          ir.binaryKind,
          ir.bool,
          '<',
          [ir.literalKind, ir.abstractInt, a],
          [ir.literalKind, ir.abstractInt, a + 1],
        ],
      ];
    }
    if (roll < 0.87) {
      return [ir.commentKind, this.pick(COMMENTS)];
    }
    if (roll < 0.9 && depth > 0) {
      return this.block(this.int(0, 3), depth - 1);
    }
    if (roll < 0.92) {
      // A pointer through a let
      const type = this.type();
      const target = this.pointee([ir.ptrKind, 'function', type, 'read_write']);
      const ptrType: ir.PtrTypeNode = [ir.ptrKind, 'function', type, 'read_write'];
      const p: ir.LetDecl = [
        ir.letKind,
        ptrType,
        this.hint(),
        [ir.unaryKind, ptrType, '&', target],
      ];
      this.#pending.push(p);
      return [
        ir.assignKind,
        '=',
        [ir.unaryKind, type, '*', p],
        this.expr(type, e, true, true).node,
      ];
    }
    if (roll < 0.94) {
      return this.rawStmt(e);
    }
    if (roll < 0.96 && this.#stage === 'fragment') {
      return ir.discardStmt;
    }
    if (roll < 0.98 && this.#stage === 'compute') {
      const atomics = this.#visible().filter(
        (v) => typeof v.type === 'object' && v.type[0] === ir.atomicKind,
      );
      if (atomics.length > 0) {
        const a = this.pick(atomics);
        const inner = (a.type as ir.AtomicTypeNode)[1];
        const ptr: ir.PtrTypeNode = [
          ir.ptrKind,
          (a.node as ir.GlobalVarDecl)[5] as ir.AddressSpace,
          a.type,
          'read_write',
        ];
        return [
          ir.exprStmtKind,
          [
            ir.builtinCallKind,
            inner,
            this.pick(['atomicAdd', 'atomicMax', 'atomicOr']),
            [[ir.unaryKind, ptr, '&', a.node], this.expr(inner, e, true, true).node],
          ],
        ];
      }
    }
    if (this.#returnType !== ir.voidType && this.chance(0.3)) {
      return [ir.returnKind, this.expr(this.#returnType, e, true, true).node];
    }
    return [ir.exprStmtKind, this.expr(this.type(), e, true).node];
  }

  rawStmt(e: number): ir.StmtNode {
    const target = this.#target();
    if (!target || typeof target.type !== 'number' || target.type === ir.bool) {
      return [ir.rawStmtKind, 'wgsl', ['// raw']];
    }
    const value = this.expr(target.type, e, true, true).node;
    if (this.chance(0.5)) {
      return [
        ir.rawStmtKind,
        'wgsl',
        [target.node, ' = ', [ir.rawExprKind, target.type, 'wgsl', ['(', value, ')']], ';'],
      ];
    }
    return [ir.rawStmtKind, 'wgsl', [target.node, ' = ', value, ';']];
  }

  loopStmt(depth: number, e: number): ir.StmtNode {
    const kind = this.pick(['loop', 'for', 'while'] as const);
    this.#breakable.push('loop');
    let stmt: ir.StmtNode;
    if (kind === 'loop') {
      const exit = this.expr(ir.bool, e).node;
      const body = this.block(this.int(0, 3), depth - 1, (out) => {
        out.unshift([ir.ifKind, exit, [ir.blockKind, [ir.breakStmt]], undefined]);
      });
      // A continuing block holds no break, continue or return, but may end with `break if`
      const saved = this.#breakable;
      this.#breakable = [];
      const savedReturn = this.#returnType;
      const continuing = this.chance(0.5)
        ? this.block(this.int(0, 2), 0, (out) => {
            for (let i = out.length - 1; i >= 0; i--) {
              const s = out[i] as ir.StmtNode;
              if (typeof s === 'number' || s[0] === ir.returnKind) out.splice(i, 1);
            }
            if (this.chance(0.6)) out.push([ir.breakIfKind, this.expr(ir.bool, e).node]);
          })
        : undefined;
      this.#breakable = saved;
      this.#returnType = savedReturn;
      stmt = [ir.loopKind, body, continuing];
    } else if (kind === 'for') {
      this.#scopes.push([]);
      const counter: ir.VarDecl = [ir.varKind, ir.i32, this.hint(), [ir.literalKind, ir.i32, 0]];
      this.#declare({ node: counter, type: ir.i32, runtime: true, writable: true });
      const cond: ir.ExprNode = [
        ir.binaryKind,
        ir.bool,
        '<',
        counter,
        [ir.literalKind, ir.i32, this.int(1, 4)],
      ];
      const update: ir.StmtNode = this.chance(0.5)
        ? [ir.incDecKind, '++', counter]
        : [ir.assignKind, '+=', counter, [ir.literalKind, ir.i32, 1]];
      const body = this.block(this.int(0, 3), depth - 1);
      this.#scopes.pop();
      stmt = [
        ir.forKind,
        this.chance(0.9) ? counter : undefined,
        this.chance(0.9) ? cond : undefined,
        update,
        body,
      ];
      if (stmt[1] === undefined) {
        // The counter has to be declared somewhere
        this.#pending.push(counter);
      }
    } else {
      const cond = this.expr(ir.bool, e);
      stmt = [ir.whileKind, cond.node, this.block(this.int(0, 3), depth - 1)];
    }
    this.#breakable.pop();
    return stmt;
  }

  callStmt(e: number): ir.StmtNode {
    if (this.fns.length > 0 && this.chance(0.7)) {
      const fn = this.pick(this.fns);
      const call: ir.CallNode = [ir.callKind, fn.returnType, fn.node, this.args(fn, e)];
      return [ir.exprStmtKind, call];
    }
    const type = this.type();
    return [ir.exprStmtKind, this.expr(type, e, true).node];
  }

  // -------------------------------------------------------------------------------------------
  // Declarations
  // -------------------------------------------------------------------------------------------

  #enterFunction(stage: Stage, returnType: ir.TypeNode, params: Value[]) {
    this.#stage = stage;
    this.#returnType = returnType;
    this.#scopes = [params];
    this.#breakable = [];
    this.#pending = [];
  }

  /**
   * `let`s shared with other functions, for the start of a function's body: maybe a new one,
   * then up to two from the pool. Some get a local before them named like a global they
   * reference, with another type, so that a local that captures the global's name is a type error.
   */
  #sharedStatements(): ir.StmtNode[] {
    if (this.chance(0.5)) {
      const scopes = this.#scopes;
      const stage = this.#stage;
      const pending = this.#pending;
      this.#scopes = [[]];
      this.#stage = 'helper';
      this.#pending = [];
      this.#budget = 30;
      const type = this.type();
      const init = this.expr(type, 2, true);
      // A `var` that a pointer argument needed belongs to this function only
      if (this.#pending.length === 0) {
        const node: ir.LetDecl = [ir.letKind, type, this.hint(), init.node];
        this.#sharedLets.push({ node, type, runtime: init.runtime, writable: false });
      }
      this.#scopes = scopes;
      this.#stage = stage;
      this.#pending = pending;
    }
    const out: ir.StmtNode[] = [];
    const count = Math.min(this.int(0, 2), this.#sharedLets.length);
    for (const shared of this.shuffle(this.#sharedLets).slice(0, count)) {
      const globals = globalsIn(shared.node);
      if (globals.length > 0 && this.chance(0.5)) {
        const global = this.pick(globals);
        const other = global[1] === ir.bool ? ir.i32 : ir.bool;
        out.push([ir.letKind, other, global[2], this.literal(other, false)]);
      }
      out.push(shared.node as ir.LetDecl);
      this.#declare(shared);
    }
    return out;
  }

  helper(): Fn {
    const params: ir.ParamDecl[] = [];
    const values: Value[] = [];
    for (let i = this.int(0, 3); i > 0; i--) {
      if (this.#sharedParams.length > 0 && this.chance(0.25)) {
        const param = this.pick(this.#sharedParams);
        if (!params.includes(param)) {
          params.push(param);
          values.push({ node: param, type: param[1], runtime: true, writable: false });
          continue;
        }
      }
      let type: ir.TypeNode = this.type();
      if (this.chance(0.15)) {
        type = [ir.ptrKind, this.chance(0.7) ? 'function' : 'private', type, 'read_write'];
      }
      const param: ir.ParamDecl = [ir.paramKind, type, this.hint(), []];
      params.push(param);
      if (typeof type === 'object' && type[0] === ir.ptrKind) {
        const inner = type[2];
        // `*p` reads and writes through the pointer
        values.push({
          node: [ir.unaryKind, inner, '*', param],
          type: inner,
          runtime: true,
          writable: true,
        });
      } else {
        values.push({ node: param, type, runtime: true, writable: false });
        this.#sharedParams.push(param);
      }
    }
    const returnType = this.chance(0.3) ? ir.voidType : this.type();
    this.#enterFunction('helper', returnType, values);
    const shared = this.#sharedStatements();
    const body = this.block(this.int(1, 6), 2);
    (body[1] as ir.StmtNode[]).unshift(...shared);
    if (returnType !== ir.voidType) {
      const last = body[1][body[1].length - 1];
      if (!(typeof last === 'object' && last[0] === ir.returnKind)) {
        const value = this.expr(returnType, 2, true, true).node;
        (body[1] as ir.StmtNode[]).push(...this.#pending.splice(0), [ir.returnKind, value]);
      }
    }
    const attributes: ir.AttributeNode[] =
      returnType !== ir.voidType && this.chance(0.3) ? [ir.mustUse] : [];
    const node: ir.FnDecl = [
      ir.fnKind,
      returnType,
      this.pick(FN_HINTS),
      params,
      body,
      attributes,
      [],
    ];
    const fn = { node, params, returnType };
    this.fns.push(fn);
    return fn;
  }

  resource(
    type: ir.TypeNode,
    space: 'storage' | 'uniform' | 'handle',
    access?: ir.AccessMode,
    computeOnly = false,
  ): Value {
    const binding: ir.BindingAttributeNode = [
      ir.bindingKind,
      this.chance(0.2) ? this.#nextBinding : undefined,
    ];
    this.bindings.set(binding, this.#nextBinding++);
    const group = this.chance(0.2) ? ([ir.groupKind, 0] as ir.GroupAttributeNode) : this.#group;
    const decl: ir.GlobalVarDecl = [
      ir.globalVarKind,
      type,
      this.pick(GLOBAL_HINTS),
      undefined,
      [group, binding],
      space,
      access,
    ];
    const value = {
      node: decl,
      type,
      runtime: true,
      writable: access === 'read_write',
      computeOnly,
    };
    this.globals.push(value);
    return value;
  }

  globalsAndStructs() {
    for (let i = this.int(0, 3); i > 0; i--) this.makeStruct(this.chance(0.5));
    this.bindings.set(this.#group, 0);
    for (let i = this.int(0, 4); i > 0; i--) {
      const roll = this.#r();
      if (roll < 0.25) {
        const type = this.pick<ir.TypeNode>([
          ir.abstractInt,
          ir.abstractFloat,
          ir.f32,
          ir.i32,
          ir.u32,
          ir.bool,
        ]);
        const wide = this.chance(0.3);
        const decl: ir.GlobalConstDecl = [
          ir.globalConstKind,
          type,
          this.pick(GLOBAL_HINTS),
          this.literal(type, wide),
        ];
        if (wide) {
          // Extreme constants would overflow wherever they're used, so they're only declared
          this.roots.push(decl);
        } else {
          this.globals.push({ node: decl, type, runtime: false, writable: false });
        }
      } else if (roll < 0.4) {
        const type = this.scalar();
        const attrs: ir.AttributeNode[] = this.chance(0.5) ? [[ir.idKind, this.#nextId++]] : [];
        const decl: ir.OverrideDecl = [
          ir.overrideKind,
          type,
          this.pick(GLOBAL_HINTS),
          this.chance(0.5) ? this.literal(type, false) : undefined,
          attrs,
        ];
        this.globals.push({ node: decl, type, runtime: true, writable: false });
      } else if (roll < 0.6) {
        const type = this.type();
        const decl: ir.GlobalVarDecl = [
          ir.globalVarKind,
          type,
          this.pick(GLOBAL_HINTS),
          this.chance(0.5) ? this.constant(type, true) : undefined,
          [],
          'private',
          undefined,
        ];
        this.globals.push({ node: decl, type, runtime: true, writable: true });
      } else if (roll < 0.7) {
        const type: ir.TypeNode = this.chance(0.4)
          ? [ir.atomicKind, this.pick([ir.u32, ir.i32])]
          : this.type();
        const decl: ir.GlobalVarDecl = [
          ir.globalVarKind,
          type,
          this.pick(GLOBAL_HINTS),
          undefined,
          [],
          'workgroup',
          undefined,
        ];
        this.globals.push({ node: decl, type, runtime: true, writable: true, computeOnly: true });
      } else if (roll < 0.85) {
        const element = this.shareable();
        const runtimeSized = this.chance(0.5);
        const type: ir.TypeNode = runtimeSized ? [ir.arrayKind, element, 0] : element;
        const access = this.chance(0.5) ? 'read' : 'read_write';
        this.resource(type, 'storage', access, access === 'read_write');
      } else {
        const members = Array.from(
          { length: this.int(1, 3) },
          (_, k) =>
            [
              MEMBER_NAMES[k] as string,
              this.pick([ir.f32, ir.u32, vec(4, ir.f32), mat(4, 4, ir.f32)] as ir.TypeNode[]),
              [],
            ] as ir.StructMemberNode,
        );
        const type: ir.StructTypeNode = [ir.structKind, this.pick(STRUCT_HINTS), members];
        this.structs.push(type);
        this.resource(type, 'uniform');
      }
    }
  }

  entry(stage: Exclude<Stage, 'helper'>): ir.FnDecl {
    const params: ir.ParamDecl[] = [];
    const values: Value[] = [];
    const add = (type: ir.TypeNode, attrs: ir.AttributeNode[]) => {
      const p: ir.ParamDecl = [ir.paramKind, type, this.hint(), attrs];
      params.push(p);
      values.push({ node: p, type, runtime: true, writable: false });
    };
    let returnType: ir.TypeNode = ir.voidType;
    let returnAttributes: ir.AttributeNode[] = [];
    let attributes: ir.AttributeNode[];
    if (stage === 'compute') {
      add(vec(3, ir.u32), [[ir.builtinKind, 'global_invocation_id']]);
      if (this.chance(0.5)) add(ir.u32, [[ir.builtinKind, 'local_invocation_index']]);
      const overrides = this.globals.filter(
        (g) => g.node[0] === ir.overrideKind && g.type === ir.u32,
      );
      const size: ir.AttributeValue =
        overrides.length > 0 && this.chance(0.4)
          ? this.pick(overrides).node
          : this.pick([1, 8, 64]);
      attributes = [ir.compute, [ir.workgroupSizeKind, size, this.chance(0.3) ? 2 : 1, 1]];
    } else if (stage === 'vertex') {
      add(ir.u32, [[ir.builtinKind, 'vertex_index']]);
      if (this.chance(0.5)) add(vec(4, ir.f32), [[ir.locationKind, 0]]);
      returnType = vec(4, ir.f32);
      returnAttributes = [
        [ir.builtinKind, 'position'],
        ...(this.chance(0.3) ? [ir.invariant as ir.AttributeNode] : []),
      ];
      attributes = [ir.vertex];
    } else {
      add(vec(4, ir.f32), [[ir.builtinKind, 'position']]);
      if (this.chance(0.5))
        add(ir.u32, [
          [ir.locationKind, 1],
          [ir.interpolateKind, 'flat'],
        ]);
      if (this.chance(0.5))
        add(vec(2, ir.f32), [
          [ir.locationKind, 2],
          [ir.interpolateKind, 'perspective', 'centroid'],
        ]);
      if (this.chance(0.5)) {
        const out: ir.StructTypeNode = [
          ir.structKind,
          this.pick(STRUCT_HINTS),
          [
            ['color', vec(4, ir.f32), [[ir.locationKind, 0]]],
            ['depth', ir.f32, [[ir.builtinKind, 'frag_depth']]],
          ],
        ];
        returnType = out;
      } else {
        returnType = vec(4, ir.f32);
        returnAttributes = [[ir.locationKind, 0]];
      }
      attributes = [ir.fragment];
    }
    this.#enterFunction(stage, returnType, values);
    const shared = this.#sharedStatements();
    const body = this.block(this.int(1, 8), 3);
    (body[1] as ir.StmtNode[]).unshift(...shared);
    if (returnType !== ir.voidType) {
      const last = body[1][body[1].length - 1];
      if (!(typeof last === 'object' && last[0] === ir.returnKind)) {
        const value = this.expr(returnType, 2, true, true).node;
        (body[1] as ir.StmtNode[]).push(...this.#pending.splice(0), [ir.returnKind, value]);
      }
    }
    return [
      ir.fnKind,
      returnType,
      this.pick(['main', 'vs', 'fs', 'main', undefined]),
      params,
      body,
      attributes,
      returnAttributes,
    ];
  }

  module(): ir.Module {
    if (this.chance(0.2)) {
      // Raw code that declares a struct and a value the IR refers to by name
      const prelude: ir.RawDecl = [
        ir.rawDeclKind,
        ir.voidType,
        undefined,
        'wgsl',
        ['struct ExtS {\n  v: f32,\n}\n\nconst ext_k = 3.0;'],
      ];
      this.roots.push(prelude);
      const extS: ir.ExternalNameNode = [ir.externalNameKind, 'ExtS'];
      this.globals.push({
        node: [ir.externalValueKind, ir.abstractFloat, 'ext_k'],
        type: ir.abstractFloat,
        runtime: false,
        writable: false,
      });
      const decl: ir.GlobalVarDecl = [
        ir.globalVarKind,
        extS,
        this.pick(GLOBAL_HINTS),
        undefined,
        [],
        'private',
        undefined,
      ];
      this.globals.push({
        node: [ir.memberKind, ir.f32, decl, 'v'],
        type: ir.f32,
        runtime: true,
        writable: true,
      });
    }
    this.globalsAndStructs();
    if (this.chance(0.3)) {
      const twice: ir.RawDecl = [
        ir.rawDeclKind,
        ir.f32,
        this.pick(FN_HINTS),
        'wgsl',
        ['fn ', ir.rawSelf, '(a: f32) -> f32 {\n  return a * 2.0;\n}'],
      ];
      const a: ir.ParamDecl = [ir.paramKind, ir.f32, 'a', []];
      this.fns.push({ node: twice as unknown as ir.FnDecl, params: [a], returnType: ir.f32 });
    }
    for (let i = this.int(0, 5); i > 0; i--) this.helper();
    const stages: Exclude<Stage, 'helper'>[] = ['compute'];
    if (this.chance(0.4)) stages.push('vertex');
    if (this.chance(0.4)) stages.push('fragment');
    for (const stage of stages) this.roots.push(this.entry(stage));
    if (this.chance(0.2)) {
      this.roots.push([
        ir.constAssertKind,
        [
          ir.binaryKind,
          ir.bool,
          '<',
          [ir.literalKind, ir.abstractInt, 1],
          [ir.literalKind, ir.abstractInt, 2],
        ],
      ]);
    }
    if (this.chance(0.2) && this.structs.length > 0) {
      this.roots.push(this.pick(this.structs));
    }
    if (this.chance(0.2)) {
      this.roots.push([ir.aliasKind, this.type(), this.pick(STRUCT_HINTS) ?? 'Alias']);
    }
    if (this.f16 && this.chance(0.5)) this.directives.push([ir.enableKind, 'f16']);
    if (this.chance(0.1)) this.directives.push([ir.requiresKind, 'pointer_composite_access']);
    if (this.chance(0.1)) this.directives.push([ir.diagnosticKind, 'off', 'derivative_uniformity']);
    if (this.chance(0.3)) this.roots.reverse();
    return { directives: this.directives, roots: this.roots, bindings: this.bindings };
  }
}

/** The global value declarations an expression references */
function globalsIn(node: ir.Node): (ir.GlobalVarDecl | ir.GlobalConstDecl | ir.OverrideDecl)[] {
  const found: (ir.GlobalVarDecl | ir.GlobalConstDecl | ir.OverrideDecl)[] = [];
  const visit = (child: ir.Node) => {
    if (typeof child !== 'object') return;
    const kind = child[0];
    if (kind === ir.globalVarKind || kind === ir.globalConstKind || kind === ir.overrideKind) {
      if (typeof child[2] === 'string' && !found.includes(child as never))
        found.push(child as never);
      return;
    }
    if (kind === ir.fnKind) return;
    forEachChild(child, visit);
  };
  forEachChild(node, visit);
  return found;
}

function isMatrixVectorPossible(type: ir.VectorTypeNode) {
  return type[1] === ir.f32 || type[1] === ir.f16;
}

export function randomModule(seed: number): ir.Module {
  return new Generator(seed).module();
}
