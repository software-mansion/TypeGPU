import { WebGLFallbackUnsupportedError } from '../errors.ts';
import type { GlslFlattener } from './flattener.ts';

/**
 * A module-scope declaration that doesn't exist in the IR: polyfills, the uniforms the
 * flattener adds for textures, the inputs and outputs of a shader stage.
 */
export class Helper {
  readonly hint: string;
  /** The GLSL code of the declaration. It can name other declarations through `fl.nameOf`. */
  readonly code: (name: string, fl: GlslFlattener) => string;
  /** A name that's already reserved, instead of one made up from the hint */
  readonly fixedName: string | undefined;

  constructor(hint: string, code: (name: string, fl: GlslFlattener) => string, fixedName?: string) {
    this.hint = hint;
    this.code = code;
    this.fixedName = fixedName;
  }
}

export function unsupported(construct: string, reason?: string): never {
  throw new WebGLFallbackUnsupportedError(construct, reason);
}
