import type { Expression, FunctionBody, ParamPattern } from 'oxc-parser';

export function abstractInt(value: number): boolean {
  return Number.isInteger(value) && value < 2 ** 63;
}

// A node identifies the source of a scalar's type, not its value. Two uses of
// the same argument can specialize together, two different arguments cannot.
type Origin = Expression | ParamPattern;
type Operand = Origin | 'int' | 'float';

export class Scalars {
  private readonly concrete = new Set<Expression>();
  readonly preserving = new Set<Expression>();

  isConcrete(expr: Expression): boolean {
    while (expr.type === 'ParenthesizedExpression') expr = expr.expression;
    return this.concrete.has(expr);
  }

  // Only infer through declarations and returns in the function's own scope.
  // Nested scopes and unknown expressions keep the normal conversion checks.
  analyze(params: ParamPattern[], body: FunctionBody): void {
    const origins = new Map<string, Origin>();
    for (const p of params) {
      if (p.type === 'Identifier' && p.typeAnnotation?.typeAnnotation.type === 'TSNumberKeyword') {
        origins.set(p.name, p);
      }
    }
    if (!origins.size) return;
    for (const stmt of body.body) {
      if (stmt.type === 'VariableDeclaration') {
        for (const { id, init } of stmt.declarations) {
          if (!init || id.typeAnnotation) continue;
          const origin = this.scalar(init, origins);
          if (id.type === 'Identifier' && typeof origin === 'object') origins.set(id.name, origin);
        }
      } else if (stmt.type === 'ReturnStatement' && stmt.argument) {
        this.scalar(stmt.argument, origins);
      }
    }
  }

  private scalar(expr: Expression, origins: Map<string, Origin>): Operand | undefined {
    while (expr.type === 'ParenthesizedExpression') expr = expr.expression;
    if (expr.type === 'Literal' && typeof expr.value === 'number') {
      return abstractInt(expr.value) ? 'int' : 'float';
    }
    if (expr.type === 'Identifier') {
      const origin = origins.get(expr.name);
      if (origin) this.concrete.add(expr);
      return origin;
    }
    if (
      expr.type !== 'BinaryExpression' ||
      expr.left.type === 'PrivateIdentifier' ||
      !['+', '-', '*', '%', '/', '**'].includes(expr.operator)
    )
      return;
    const left = this.scalar(expr.left, origins);
    if (!left) return;
    const right = this.scalar(expr.right, origins);
    if (!right || (typeof left !== 'object' && typeof right !== 'object')) return;

    this.concrete.add(expr);
    // Division and exponentiation may promote to a float, even for x / x.
    if (
      expr.operator !== '/' &&
      expr.operator !== '**' &&
      (left === right || left === 'int' || right === 'int')
    ) {
      this.preserving.add(expr);
      return left === 'int' ? right : left;
    }
    return expr;
  }
}
