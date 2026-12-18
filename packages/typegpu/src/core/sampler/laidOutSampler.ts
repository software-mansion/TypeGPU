import { DEV } from '../../shared/env.ts';
import { laidOutDecl, resourceNode } from '../../tgsl/gen/resources.ts';
import { getName, setName } from '../../shared/meta.ts';
import type { Infer, InferGPU } from '../../shared/repr.ts';
import { $gpuValueOf, $internal, $repr, $resolve } from '../../shared/symbols.ts';
import type { LayoutMembership } from '../../tgpuBindGroupLayout.ts';
import type { WgslComparisonSampler, WgslSampler } from '../../data/sampler.ts';
import { makeDereferenceable } from '../../tgsl/makeDereferenceable.ts';
import { makeResolvable } from '../../tgsl/makeResolvable.ts';
import type { SelfResolvable } from '../../types.ts';
import type { SamplerInternals } from './sampler.ts';

export class TgpuLaidOutSamplerImpl<
  T extends WgslSampler | WgslComparisonSampler,
> implements SelfResolvable {
  declare readonly [$repr]: Infer<T>;
  readonly [$internal]: SamplerInternals = { materialize: undefined };
  readonly resourceType: T extends WgslComparisonSampler ? 'sampler-comparison' : 'sampler';
  readonly schema: T;
  readonly #membership: LayoutMembership;

  // prototype properties
  declare [$resolve]: SelfResolvable[typeof $resolve];
  declare $: InferGPU<WgslSampler>;
  declare readonly [$gpuValueOf]: InferGPU<WgslSampler>;

  static {
    makeDereferenceable(
      makeResolvable(TgpuLaidOutSamplerImpl.prototype, {
        asString() {
          return `${this.resourceType}:${getName(this) ?? '<unnamed>'}`;
        },
        resolve(ctx) {
          return laidOutDecl(ctx, this.#membership, 'handle', this.schema, getName(this));
        },
      }),
      {
        codegenMode: {
          getBaseSnippet() {
            return resourceNode(this);
          },
        },
        normalMode: {
          get() {
            throw new Error(
              DEV
                ? 'Direct access to sampler values is possible only as part of a compute dispatch or draw call.'
                : 'GPU-only value',
            );
          },
        },
      },
    );
  }

  constructor(schema: T, membership: LayoutMembership) {
    this.schema = schema;
    this.#membership = membership;
    this.resourceType = (
      schema.type === 'sampler_comparison' ? 'sampler-comparison' : 'sampler'
    ) as T extends WgslComparisonSampler ? 'sampler-comparison' : 'sampler';
    setName(this, membership.key);
  }
}
