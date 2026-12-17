import { knownValue } from '../../core/function/callArguments.ts';
import { $comptimeValueOf, $internal } from '../../shared/symbols.ts';
import type { ComptimeValue, WithComptimeValue } from '../../types.ts';
import type { Value } from './value.ts';

/**
 * A template literal in a shader function, held in a box. Its quasis and values stay apart, so
 * `console.log` logs each value with its type. Its string is known at generation time when every
 * value is.
 */
export class TemplateLiteral implements WithComptimeValue {
  readonly [$internal] = true;
  readonly elements: readonly Value[];

  constructor(elements: readonly Value[]) {
    this.elements = elements;
  }

  toString(): string {
    return 'TemplateLiteralExpression';
  }

  [$comptimeValueOf](): ComptimeValue {
    let value = '';
    for (const element of this.elements) {
      const known = knownValue(element);
      if (!known) {
        return { comptime: false };
      }
      value += String(known.value);
    }
    return { comptime: true, value };
  }
}
