import { getResolutionCtx } from '../../execMode.ts';
import { laidOutBufferDecl } from '../../tgsl/gen/resources.ts';
import { type BaseData } from '../../data/wgslTypes.ts';
import { makeDereferenceable } from '../../tgsl/makeDereferenceable.ts';
import { makeResolvable } from '../../tgsl/makeResolvable.ts';
import { getName, setName } from '../../shared/meta.ts';
import type { Infer, InferGPU } from '../../shared/repr.ts';
import { $gpuValueOf, $internal, $repr, $resolve } from '../../shared/symbols.ts';
import type { LayoutMembership } from '../../tgpuBindGroupLayout.ts';
import type { BindableBufferUsage, ResolutionCtx, SelfResolvable } from '../../types.ts';
import type { ExprNode } from '../../wgsir/index.ts';

/**
 * A class representing a buffer accessed via a BindGroupLayout.
 * Compared to a regular buffer, it's missing read/write methods,
 * but it holds a membership.
 */
export class TgpuLaidOutBufferImpl<
  TData extends BaseData,
  TUsage extends BindableBufferUsage,
> implements SelfResolvable {
  /** Type-token, not available at runtime */
  declare readonly [$repr]: Infer<TData>;

  readonly [$internal]: { readonly dataType: TData };
  readonly usage: TUsage;
  readonly dataType: TData;

  readonly #membership: LayoutMembership;

  // prototype properties
  declare [$resolve]: SelfResolvable[typeof $resolve];
  declare resourceType: 'laid-out-buffer';
  declare $: InferGPU<TData>;
  declare readonly [$gpuValueOf]: InferGPU<TData>;

  static {
    TgpuLaidOutBufferImpl.prototype.resourceType = 'laid-out-buffer' as const;

    makeDereferenceable(
      makeResolvable(TgpuLaidOutBufferImpl.prototype, {
        asString() {
          return `${this.usage}:${getName(this) ?? '<unnamed>'}`;
        },
        resolve(ctx) {
          return laidOutBufferDecl(
            ctx,
            this.#membership.layout,
            this.#membership.idx,
            this.usage,
            this.dataType,
            getName(this),
          );
        },
      }),
      {
        codegenMode: {
          getBaseSnippet() {
            return (getResolutionCtx() as ResolutionCtx).resolve(this) as ExprNode;
          },
        },
        normalMode: {
          get() {
            throw new Error(
              'Direct access to buffer values is possible only as part of a compute dispatch or draw call. Try .read() or .write() instead',
            );
          },
        },
      },
    );
  }

  constructor(usage: TUsage, dataType: TData, membership: LayoutMembership) {
    this[$internal] = { dataType };
    this.usage = usage;
    this.dataType = dataType;
    this.#membership = membership;
    setName(this, membership.key);
  }
}
