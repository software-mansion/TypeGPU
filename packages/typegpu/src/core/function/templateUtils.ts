import type { Implementation } from './fnTypes.ts';

export function stripTemplate(
  arg: Implementation | TemplateStringsArray,
  ...values: unknown[]
): Implementation {
  // Use the cooked segments as String.raw's input so WGSL receives
  // the same escapes and interpolations as an ordinary template literal.
  return isTemplateStringsArray(arg) ? String.raw({ raw: arg }, ...values) : arg;
}

function isTemplateStringsArray(value: unknown): value is TemplateStringsArray {
  return (
    Array.isArray(value) &&
    'raw' in value &&
    Array.isArray(value.raw) &&
    value.raw.every((item) => typeof item === 'string')
  );
}
