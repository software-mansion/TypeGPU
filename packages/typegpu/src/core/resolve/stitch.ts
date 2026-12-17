import { notPorted } from '../../tgsl/gen/value.ts';

/** @deprecated Only imported by unported string lowerings. */
export function stitch(_strings: TemplateStringsArray, ..._values: unknown[]): never {
  return notPorted('gen-raw', 'obsolete string lowering');
}
