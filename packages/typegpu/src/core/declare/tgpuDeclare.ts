import type { ResolutionCtx } from '../../types.ts';
import { snip } from '../../data/snippet.ts';
import { Void } from '../../data/wgslTypes.ts';
import { $gpuValueOf, $internal } from '../../shared/symbols.ts';
import { rawDeclaration, rawSource } from '../resolve/rawSource.ts';
import { type ExternalMap, renderRaw, declarationNames } from '../resolve/externals.ts';
import type { InferGPU } from '../../data/index.ts';
import { makeDereferenceable } from '../../tgsl/makeDereferenceable.ts';
import { makeResolvable } from '../../tgsl/makeResolvable.ts';

// ----------
// Public API
// ----------

/**
 * Extra declaration that shall be included in final WGSL code,
 * when resolving objects that use it.
 */
export interface TgpuDeclare {
  readonly [$internal]: true;
  $uses(dependencyMap: Record<string, unknown>): this;
  readonly $: InferGPU<Void>;
  readonly [$gpuValueOf]: InferGPU<Void>;
}

/**
 * Allows defining extra declarations that shall be included in the final WGSL code,
 * when resolving objects that use them.
 *
 * Using this API is generally discouraged, as it shouldn't be necessary in any common scenario.
 * It was developed to ensure full compatibility of TypeGPU programs with current and future versions of WGSL.
 */
export function declare(declaration: string): TgpuDeclare {
  return new TgpuDeclareImpl(declaration);
}

// --------------
// Implementation
// --------------

export class TgpuDeclareImpl implements TgpuDeclare {
  #externals: ExternalMap | undefined;
  #declaration: string;

  constructor(declaration: string) {
    this.#declaration = declaration;
  }

  // prototype properties
  declare [$internal]: true;
  readonly #sources = new WeakMap<ResolutionCtx, ReturnType<typeof rawSource>>();

  [rawDeclaration](ctx: ResolutionCtx) {
    let source = this.#sources.get(ctx);
    if (!source) {
      source = rawSource(
        this.#declaration,
        this.#externals ?? {},
        undefined,
        ctx.gen.languageKey === 'glsl' ? 'glsl' : 'wgsl',
      );
      this.#sources.set(ctx, source);
      for (const name of source.declared) ctx.reserveIdentifier(name, 'global');
    }
    return source;
  }

  declare $: InferGPU<Void>;
  declare readonly [$gpuValueOf]: InferGPU<Void>;

  static {
    TgpuDeclareImpl.prototype[$internal] = true;

    makeDereferenceable(
      makeResolvable(TgpuDeclareImpl.prototype, {
        asString() {
          return `declare: ${this.#declaration}`;
        },
        resolve(ctx) {
          const raw = this[rawDeclaration](ctx);
          const { directives, body, declared } = renderRaw(ctx, raw);
          ctx.addDeclaration(body, undefined, directives, raw.declared);
          const result = snip('', Void, /* origin */ 'constant');
          declarationNames.set(result, declared);
          return result;
        },
      }),
      {
        codegenMode: {
          getBaseSnippet(trackingProxy) {
            return snip(
              trackingProxy,
              Void,
              /* origin */ 'constant',
              /* possibleSideEffects */ false,
            );
          },
        },
        normalMode: { get() {} },
      },
    );
  }

  $uses(dependencyMap: Record<string, unknown>): this {
    if (this.#externals !== undefined) {
      throw new Error(
        "Cannot call '$uses' multiple times. If you wish to override dependencies, use slots or accessors instead.",
      );
    }
    this.#externals = dependencyMap;
    return this;
  }
}
