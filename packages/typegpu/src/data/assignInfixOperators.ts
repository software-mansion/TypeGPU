import { Operator } from 'tsover-runtime';
import { MatBase } from './matrix.ts';
import { VecBase } from './vectorImpl.ts';
import { assignInfixOperator } from '../tgsl/infixDispatch.ts';

// Vectors and matrices are separate, so that apps that don't use matrices don't bundle them.
// Both are called from the `d.vec*` and `d.mat*` exports in `./index.ts`, see docs/treeshaking.md.

let vecInfixOperatorsAssigned = false;
let matInfixOperatorsAssigned = false;

export function assignMatInfixOperators(): void {
  if (matInfixOperatorsAssigned) {
    return;
  }
  matInfixOperatorsAssigned = true;

  assignInfixOperator(MatBase, 'add', Operator.plus);
  assignInfixOperator(MatBase, 'sub', Operator.minus);
  assignInfixOperator(MatBase, 'mul', Operator.star);
}

export function assignVecInfixOperators(): void {
  if (vecInfixOperatorsAssigned) {
    return;
  }
  vecInfixOperatorsAssigned = true;

  assignInfixOperator(VecBase, 'add', Operator.plus);
  assignInfixOperator(VecBase, 'sub', Operator.minus);
  assignInfixOperator(VecBase, 'mul', Operator.star);
  assignInfixOperator(VecBase, 'div', Operator.slash);
  assignInfixOperator(VecBase, 'mod', Operator.percent);
  assignInfixOperator(VecBase, 'bitShiftLeft', Symbol()); // bitShift does not yet have tsover operator symbol
  assignInfixOperator(VecBase, 'bitShiftRight', Symbol()); // bitShift does not yet have tsover operator symbol
}
