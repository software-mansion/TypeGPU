import { DEV } from '../../shared/env.ts';
import { laidOutDecl, resourceNode } from '../../tgsl/gen/resources.ts';
import type { GlobalVarDecl } from '../../wgsir/index.ts';
import type { WgslStorageTexture, WgslTexture } from '../../data/texture.ts';
import { inCodegenMode } from '../../execMode.ts';
import { getName, setName } from '../../shared/meta.ts';
import type { Infer } from '../../shared/repr.ts';
import {
  $comptimeValueOf,
  $gpuValueOf,
  $internal,
  $ownSnippet,
  $repr,
  $resolve,
} from '../../shared/symbols.ts';
import type { LayoutMembership } from '../../tgpuBindGroupLayout.ts';
import { type ResolutionCtx, runtimeOnly, type SelfResolvable } from '../../types.ts';
import { valueProxyHandler } from '../valueProxyUtils.ts';
import type { TgpuTextureView } from './texture.ts';

export class TgpuLaidOutTextureViewImpl<T extends WgslTexture | WgslStorageTexture>
  implements TgpuTextureView<T>, SelfResolvable
{
  /** Type-token, not available at runtime */
  declare readonly [$repr]: Infer<T>;
  readonly [$internal] = { unwrap: undefined };
  readonly resourceType = 'texture-view' as const;
  readonly #membership: LayoutMembership;
  readonly schema: T;

  constructor(schema: T, membership: LayoutMembership) {
    this.schema = schema;
    this.#membership = membership;
    setName(this, membership.key);
  }

  toString() {
    return `textureView:${getName(this) ?? '<unnamed>'}`;
  }

  [$resolve](ctx: ResolutionCtx): GlobalVarDecl {
    return laidOutDecl(ctx, this.#membership, 'handle', this.schema, getName(this));
  }

  // Created once, since shader code can access a view many times
  #valueProxy: Infer<T> | undefined;

  get [$gpuValueOf](): Infer<T> {
    if (this.#valueProxy) {
      return this.#valueProxy;
    }
    const read = () => resourceNode(this);
    this.#valueProxy = new Proxy(
      {
        [$internal]: true,
        get [$ownSnippet]() {
          return read();
        },
        [$comptimeValueOf]: runtimeOnly,
        [$resolve]: (ctx) => ctx.resolve(this),
        toString: () => `${this.toString()}.$`,
      },
      valueProxyHandler,
    ) as unknown as Infer<T>;
    return this.#valueProxy;
  }

  get $(): Infer<T> {
    if (inCodegenMode()) {
      return this[$gpuValueOf];
    }

    throw new Error(
      DEV
        ? `Accessed view '${
            getName(this) ?? '<unnamed>'
          }' outside of codegen mode. Direct access to texture views values is possible only as part of a compute dispatch or draw call. Try .read() or .write() instead`
        : 'GPU-only value',
    );
  }

  $name(label: string): this {
    setName(this, label);
    return this;
  }
}
