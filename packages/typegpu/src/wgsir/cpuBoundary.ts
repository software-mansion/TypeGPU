import type * as ir from './index.ts';

/**
 * How vectors and matrices cross the boundary of exported functions. Both hooks return JS
 * source, and may return `undefined` to fall back to arrays of lanes (flat, column-major,
 * no padding). Emitted code can refer to the factory's `$host` argument.
 */
export interface Boundary {
  host?: unknown;
  /** Expressions reading each lane of a vector or matrix argument. */
  read?(type: ir.VectorTypeNode | ir.MatrixTypeNode, arg: string): string[] | undefined;
  /** An expression building a vector or matrix return value out of its lanes. */
  build?(type: ir.VectorTypeNode | ir.MatrixTypeNode, lanes: string[]): string | undefined;
}
