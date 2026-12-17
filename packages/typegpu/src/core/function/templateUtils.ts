import type { Implementation } from './fnTypes.ts';

export function stripTemplate(
  arg: Implementation | TemplateStringsArray,
  ...values: unknown[]
): Implementation {
  if (!isTemplateStringsArray(arg)) return arg;
  return arg.slice(1).reduce((acc, elem, i) => `${acc}${values[i]}${elem}`, arg[0] as string);
}

function isTemplateStringsArray(value: unknown): value is TemplateStringsArray {
  return (
    Array.isArray(value) &&
    'raw' in value &&
    Array.isArray(value.raw) &&
    value.raw.every((item) => typeof item === 'string')
  );
}
