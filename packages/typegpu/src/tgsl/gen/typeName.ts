import { DEV } from '../../shared/env.ts';
import * as ir from '../../wgsir/index.ts';
import type { PrintContext } from '../../wgsir/flatten/shared.ts';
import { expr } from '../../wgsir/flatten/wgsl.ts';
import {
  isAbstract,
  isMatrix,
  isVector,
  componentCount,
  matrixColumns,
  matrixRows,
} from '../../wgsir/typing.ts';

// Use name hints until the flattener assigns names.
const hintContext: PrintContext = {
  module: { directives: [], roots: [] },
  decl: [ir.structKind, undefined, []],
  name: (decl) => (decl[0] === ir.structKind ? decl[1] : decl[2]) ?? '<unnamed>',
  bindingIndex: () => 0,
};

export function describeExpr(value: ir.ExprNode): string {
  try {
    return expr(value, hintContext);
  } catch {
    return `<expression of kind ${value[0]}>`;
  }
}

/* @__NO_SIDE_EFFECTS__ */
export function describeType(type: ir.TypeNode): string {
  const zero = describeExpr([ir.constructKind, type, []]);
  return zero.endsWith('()') ? zero.slice(0, -2) : zero;
}

/** Use WGSL spelling except where a diagnostic names something WGSL cannot spell. */
/* @__NO_SIDE_EFFECTS__ */
export function typeName(t: ir.TypeNode): string {
  if (t === ir.abstractInt) return 'abstractInt';
  if (t === ir.abstractFloat) return 'abstractFloat';
  if (t === ir.unknownType) return 'unknown';
  if (t === ir.voidType) return 'void';
  if (t === ir.unresolvedType) return `type #${t}`;
  if (typeof t === 'object') {
    if (t[0] === ir.intrinsicTypeKind) return typeName(t[1]);
    if (DEV) {
      if (isAbstract(t)) {
        if (isVector(t)) return `vec${componentCount(t)}<${typeName(t[1])}>`;
        if (isMatrix(t)) return `mat${matrixColumns(t)}x${matrixRows(t)}<${typeName(t[1])}>`;
      }
      switch (t[0]) {
        case ir.structKind:
          return t[1] ?? '<unnamed struct>';
        case ir.arrayKind:
          return t[2] === 0
            ? `array<${typeName(t[1])}>`
            : `array<${typeName(t[1])}, ${typeof t[2] === 'number' ? t[2] : '...'}>`;
        case ir.bufferKind:
          if (typeof t[1] !== 'number') return 'buffer<...>';
          break;
        case ir.ptrKind:
          return t[1] === 'storage'
            ? `ptr<storage, ${typeName(t[2])}, ${t[3]}>`
            : `ptr<${t[1]}, ${typeName(t[2])}>`;
      }
    }
  }
  return describeType(t);
}
