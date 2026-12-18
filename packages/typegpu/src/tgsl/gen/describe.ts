import { getName } from '../../shared/meta.ts';
import { safeStringify } from '../../shared/stringify.ts';
import { isBox, type Value } from './value.ts';
import { describeExpr } from './typeName.ts';
export { describeType } from './typeName.ts';

/* @__NO_SIDE_EFFECTS__ */
export function describeValue(value: Value): string {
  if (isBox(value)) {
    const known = value.value;
    if (typeof known === 'function') {
      return getName(known) ?? (known.name || '<anonymous function>');
    }
    return typeof known === 'string' ? known : safeStringify(known);
  }
  return describeExpr(value);
}
