import * as ir from '../../wgsir/index.ts';
import type { PrintContext } from '../../wgsir/flatten/shared.ts';
import { expr } from '../../wgsir/flatten/wgsl.ts';
import { getName } from '../../shared/meta.ts';
import { safeStringify } from '../../shared/stringify.ts';
import { isBox, type Value } from './value.ts';

// Work package `gen-expr`. Descriptions of values for error messages: WGSL spelled with the name
// hints of declarations, since names only exist in a flattening.

const hintContext: PrintContext = {
  module: { directives: [], roots: [] },
  decl: [ir.structKind, undefined, []],
  name: (decl) => (decl[0] === ir.structKind ? decl[1] : decl[2]) ?? '<unnamed>',
  bindingIndex: () => 0,
};

export function describeValue(value: Value): string {
  if (isBox(value)) {
    const known = value.value;
    if (typeof known === 'function') {
      return getName(known) ?? (known.name || '<anonymous function>');
    }
    return typeof known === 'string' ? known : safeStringify(known);
  }
  try {
    return expr(value, hintContext);
  } catch {
    return `<expression of kind ${value[0]}>`;
  }
}

export function describeType(type: ir.TypeNode): string {
  const zero = describeValue([ir.constructKind, type, []]);
  return zero.endsWith('()') ? zero.slice(0, -2) : zero;
}
