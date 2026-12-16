import { wgsir } from 'typegpu/~internal';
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

/**
 * The declaration of the module that a rewritten declaration stands for (see
 * `storageTextures.ts`). A link looks its declarations up by the ones it generated.
 */
export const loweredFrom = new WeakMap<object, object>();

export function unsupported(construct: string, reason?: string): never {
  throw new WebGLFallbackUnsupportedError(construct, reason);
}

/**
 * Texels per row of the data textures that storage buffers are read through (see
 * `storageTextures.ts`). A power of two, so the shader splits indices with masks.
 */
export const DATA_TEXTURE_WIDTH = 1024;

/** Marks the texture variable of a data texture (no Y flip, no sampler) */
export const DATA_TEXTURE_ATTRIBUTE = 'webgl_data_texture';

export function isDataTexture(decl: wgsir.Expr): boolean {
  return (
    decl[0] === wgsir.globalVarKind &&
    decl[6].some(
      (a) =>
        typeof a === 'object' && a[0] === wgsir.attributeKind && a[1] === DATA_TEXTURE_ATTRIBUTE,
    )
  );
}
