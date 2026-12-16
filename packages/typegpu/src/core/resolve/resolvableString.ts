/**
 * Raw text that stands in for an external in WGSL code, e.g. the identifier of a positional
 * argument of a raw entry function (`in.position` -> `position`). It's spliced into the code
 * as is, and can't be resolved on its own.
 */
export class ResolvableString {
  readonly value: string;

  constructor(value: string) {
    this.value = value;
  }
}
