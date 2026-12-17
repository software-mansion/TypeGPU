import { resourceNode, laidOutDecl } from '../../tgsl/gen/resources.ts';
import type { GlobalVarDecl } from '../../wgsir/index.ts';
import {
  $comptimeValueOf,
  $gpuValueOf,
  $internal,
  $ownSnippet,
  $resolve,
} from '../../shared/symbols.ts';
import { getName, setName } from '../../shared/meta.ts';
import type { LayoutMembership } from '../../tgpuBindGroupLayout.ts';
import type { WgslExternalTexture } from '../../data/texture.ts';
import { valueProxyHandler } from '../valueProxyUtils.ts';
import { inCodegenMode } from '../../execMode.ts';
import { type ResolutionCtx, runtimeOnly, type SelfResolvable } from '../../types.ts';
import type { Infer } from '../../shared/repr.ts';

// ----------
// Public API
// ----------

export interface TgpuExternalTexture {
  readonly resourceType: 'external-texture';
}

export function isExternalTexture(value: unknown): value is TgpuExternalTexture {
  return (value as TgpuExternalTexture)?.resourceType === 'external-texture';
}

// --------------
// Implementation
// --------------

export class TgpuExternalTextureImpl implements TgpuExternalTexture, SelfResolvable {
  readonly resourceType = 'external-texture';
  readonly [$internal] = true;
  readonly schema: WgslExternalTexture;
  readonly #membership: LayoutMembership;

  constructor(schema: WgslExternalTexture, membership: LayoutMembership) {
    this.schema = schema;
    this.#membership = membership;
    setName(this, membership.key);
  }

  [$resolve](ctx: ResolutionCtx): GlobalVarDecl {
    return laidOutDecl(ctx, this.#membership, 'handle', this.schema, getName(this));
  }

  get [$gpuValueOf](): Infer<WgslExternalTexture> {
    const read = () => resourceNode(this);

    return new Proxy(
      {
        [$internal]: true,
        get [$ownSnippet]() {
          return read();
        },
        [$comptimeValueOf]: runtimeOnly,
        [$resolve]: (ctx) => ctx.resolve(this),
        toString: () => `textureExternal:${getName(this) ?? '<unnamed>'}.$`,
      },
      valueProxyHandler,
    ) as unknown as Infer<WgslExternalTexture>;
  }

  get $(): Infer<WgslExternalTexture> {
    if (inCodegenMode()) {
      return this[$gpuValueOf];
    }

    throw new Error(
      'Direct access to texture views values is possible only as part of a compute dispatch or draw call. Try .read() or .write() instead',
    );
  }

  toString() {
    return `textureExternal:${getName(this) ?? '<unnamed>'}`;
  }
}
