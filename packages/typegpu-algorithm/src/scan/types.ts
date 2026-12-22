export interface BinaryOp {
  operation: (a: number, b: number) => number;
  identityElement: number;
}

export interface ScanOptions extends BinaryOp {
  /** Uses subgroups for sums when the root has the `subgroups` feature. Defaults to true */
  subgroups?: boolean;
}
