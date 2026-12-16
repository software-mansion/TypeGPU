import type { Snippet } from '../data/snippet.ts';
import { getGPUValue } from '../getGPUValue.ts';
import {
  $comptimeValueOf,
  $internal,
  $ownSnippet,
  $resolve,
  $transient,
} from '../shared/symbols.ts';
import { accessIndex } from '../tgsl/accessIndex.ts';
import { accessProp } from '../tgsl/accessProp.ts';
import {
  getOwnSnippet,
  runtimeOnly,
  type SelfResolvable,
  type WithComptimeValue,
  type WithOwnSnippet,
} from '../types.ts';

type ValueProxyTarget = SelfResolvable &
  WithOwnSnippet &
  WithComptimeValue & { readonly [$transient]?: true };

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

    if (prop === '$name') {
      // Values aren't namable (and '$' can't be part of a WGSL identifier). Checked by
      // `isNamable` on every value that `accessProp` returns, so it's worth answering right away.
      return undefined;
    }

    const targetSnippet = getOwnSnippet(target) as Snippet;

    const index = Number(prop);
    if (!Number.isNaN(index)) {
      const accessed = accessIndex(targetSnippet, index);
      if (!accessed) {
        // Prop was not found, must be missing from this object
        return undefined;
      }

      return new Proxy(
        {
          [$internal]: true,
          [$transient]: true,
          [$resolve]: (ctx) => ctx.resolveSnippet(accessed),
          [$ownSnippet]: accessed,
          [$comptimeValueOf]: runtimeOnly,
          toString: () => `${String(target)}[${prop}]`,
        },
        valueProxyHandler,
      );
    }

    const accessed = accessProp(targetSnippet, String(prop));
    if (!accessed) {
      // Prop was not found, must be missing from this object
      return undefined;
    }

    return new Proxy(
      {
        [$internal]: true,
        [$transient]: true,
        [$resolve]: (ctx) => ctx.resolveSnippet(accessed),
        [$ownSnippet]: accessed,
        [$comptimeValueOf]: runtimeOnly,
        toString: () => `${String(target)}.${prop}`,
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
