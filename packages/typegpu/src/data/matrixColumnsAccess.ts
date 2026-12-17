import type * as ir from '../wgsir/index.ts';
import type { AnyMatInstance } from './wgslTypes.ts';

/**
 * `matrix.columns`. Only indexing it means anything (`m.columns[i]` is `m[i]`), so it's held in a
 * box until it is indexed. A matrix known at generation time is kept as is, so a known index
 * reads its column in JavaScript.
 */
export class MatrixColumnsAccess {
  readonly matrix: ir.ExprNode | AnyMatInstance;

  constructor(matrix: ir.ExprNode | AnyMatInstance) {
    this.matrix = matrix;
  }
}
