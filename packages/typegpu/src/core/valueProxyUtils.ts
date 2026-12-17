import { getGPUValue } from '../getGPUValue.ts';
import { $comptimeValueOf, $internal, $ownSnippet, $resolve } from '../shared/symbols.ts';
import { accessIndex } from '../tgsl/accessIndex.ts';
import { accessProp } from '../tgsl/accessProp.ts';
import { getResolutionCtx } from '../execMode.ts';
import type { Value } from '../tgsl/gen/value.ts';
import {
  getOwnSnippet,
  type ResolutionCtx,
  runtimeOnly,
  type SelfResolvable,
  type WithComptimeValue,
  type WithOwnSnippet,
} from '../types.ts';

type ValueProxyTarget = SelfResolvable & WithOwnSnippet & WithComptimeValue;

export const valueProxyHandler: ProxyHandler<ValueProxyTarget> = {
  get(target, prop) {
    if (prop in target) {
      return Reflect.get(target, prop);
    }

    if (prop === 'toString' || prop === Symbol.toStringTag || prop === Symbol.toPrimitive) {
      return () => target.toString();
    }

    if (typeof prop === 'symbol') {
      return undefined;
    }

    const ctx = getResolutionCtx() as ResolutionCtx;
    const targetValue = getOwnSnippet(target) as Value;

    const index = Number(prop);
    const accessed = Number.isNaN(index)
      ? accessProp(ctx, targetValue, prop)
      : accessIndex(ctx, targetValue, ctx.valueOf(index));
    if (accessed === undefined) {
      // Prop was not found, must be missing from this object
      return undefined;
    }

    return new Proxy(
      {
        [$internal]: true,
        [$resolve]: (ctx: ResolutionCtx) => ctx.toNode(accessed),
        [$ownSnippet]: accessed,
        [$comptimeValueOf]: runtimeOnly,
        toString: () =>
          Number.isNaN(index) ? `${String(target)}.${prop}` : `${String(target)}[${prop}]`,
      },
      valueProxyHandler,
    );
  },
};

export function getGpuValueRecursively<T>(value: unknown): T {
  let unwrapped = value;

  while (true) {
    const gpuValue = getGPUValue(unwrapped);
    if (!gpuValue) {
      break;
    }
    unwrapped = gpuValue;
  }

  return unwrapped as T;
}
