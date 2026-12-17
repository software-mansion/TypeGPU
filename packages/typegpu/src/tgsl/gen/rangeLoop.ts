import type * as tinyest from 'tinyest';
import * as ir from '../../wgsir/index.ts';
import { WgslTypeError } from '../../errors.ts';
import type { FnScope } from './facts.ts';
import type { Generator } from './generator.ts';

// Work package `gen-stmt`: `for (const i of std.range(...))`. A range carries this as its `$forOf`
// hook (`std/range.ts`), so only a program that imports `std.range` carries it. It reaches the
// rest of the walk through the generator only.

/** `for (var i = start; i < end; i += step)`, the loop variable bound to `i` */
export function rangeLoop(
  range: { start: number; end: number; step: number; length: number },
  g: Generator,
  scope: FnScope,
  name: string,
  body: tinyest.Statement,
  out: ir.StmtNode[],
): void {
  const { start, end, step, length } = range;
  const type = start >= 0 && end >= 0 && step >= 0 ? ir.u32 : ir.i32;
  const min = type === ir.u32 ? 0 : -0x8000_0000;
  const max = type === ir.u32 ? 0xffff_ffff : 0x7fff_ffff;
  if ([start, end, step, start + length * step].some((n) => n < min || n > max)) {
    throw new WgslTypeError('std.range would overflow its 32-bit loop variable.');
  }
  const index: ir.VarDecl = [ir.varKind, type, name, [ir.literalKind, type, start]];
  scope.setOrigin(index, 'runtime');
  scope.define(name, index);
  const condition: ir.BinaryNode = [
    ir.binaryKind,
    ir.bool,
    step < 0 ? '>' : '<',
    index,
    [ir.literalKind, type, end],
  ];
  const update: ir.AssignNode = [ir.assignKind, '+=', index, [ir.literalKind, type, step]];
  out.push([ir.forKind, index, condition, update, g.loopBody(body)]);
}
