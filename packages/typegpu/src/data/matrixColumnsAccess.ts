import type * as ir from '../wgsir/index.ts';

/**
 * `matrix.columns` of a matrix computed in the shader. Only indexing it means anything
 * (`m.columns[i]` is `m[i]`), so it's held in a box until it is indexed.
 */
export class MatrixColumnsAccess {
  readonly matrix: ir.ExprNode;

  constructor(matrix: ir.ExprNode) {
    this.matrix = matrix;
  }
}
