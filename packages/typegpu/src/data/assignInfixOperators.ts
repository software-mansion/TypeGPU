import { inCodegenMode } from '../execMode.ts';
import { $gpuCallable } from '../shared/symbols.ts';
import type { GPUCallable } from '../types.ts';
import { Operator } from 'tsover-runtime';
import { MatBase } from './matrix.ts';
import { VecBase } from './vectorImpl.ts';
import { add, bitShiftLeft, bitShiftRight, div, mod, mul, sub } from '../std/operators.ts';

export const infixOperators = { add, sub, mul, div, mod, bitShiftLeft, bitShiftRight };

function assignInfixOperator(
  base: typeof MatBase | typeof VecBase,
  name: keyof typeof infixOperators,
  symbol: symbol,
) {
  const operator = infixOperators[name];
  Object.defineProperty(base.prototype, symbol, { value: operator });
  function method(this: unknown, rhs: unknown) {
    return (operator as (lhs: unknown, rhs: unknown) => unknown)(this, rhs);
  }

  Object.defineProperty(base.prototype, name, {
    get() {
      if (!inCodegenMode()) return method;
      // The transform can capture an external vector's method before the call is generated.
      const lhs = this;
      const bound = method.bind(lhs) as typeof method & GPUCallable;
      bound[$gpuCallable] = (ctx, args) => operator[$gpuCallable](ctx, [ctx.valueOf(lhs), ...args]);
      return bound;
    },
  });
}

let infixOperatorsAssigned = false;

export function assignInfixOperators(): void {
  if (infixOperatorsAssigned) {
    return;
  }
  infixOperatorsAssigned = true;

  assignInfixOperator(VecBase, 'add', Operator.plus);
  assignInfixOperator(MatBase, 'add', Operator.plus);
  assignInfixOperator(VecBase, 'sub', Operator.minus);
  assignInfixOperator(MatBase, 'sub', Operator.minus);
  assignInfixOperator(VecBase, 'mul', Operator.star);
  assignInfixOperator(MatBase, 'mul', Operator.star);
  assignInfixOperator(VecBase, 'div', Operator.slash);
  assignInfixOperator(VecBase, 'mod', Operator.percent);
  assignInfixOperator(VecBase, 'bitShiftLeft', Symbol()); // bitShift does not yet have tsover operator symbol
  assignInfixOperator(VecBase, 'bitShiftRight', Symbol()); // bitShift does not yet have tsover operator symbol
}
