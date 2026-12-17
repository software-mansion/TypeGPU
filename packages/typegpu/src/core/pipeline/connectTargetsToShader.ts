import { isBuiltin } from '../../data/attributes.ts';
import { type BaseData, isVoid, isWgslStruct } from '../../data/wgslTypes.ts';
import type { AnyFragmentTargets, TgpuColorTargetState } from './renderPipeline.ts';
import { invariant } from '../../errors.ts';
import { getCustomLocation } from '../../data/dataTypes.ts';

export interface ConnectedTarget {
  // Needed for the attachment.
  key: string | undefined;
  // Needed for the descriptor.
  target: GPUColorTargetState;
}

export function connectTargetsToShader(
  fragmentOut: BaseData | Map<string | undefined, number>,
  targets: AnyFragmentTargets,
): (ConnectedTarget | null)[] {
  if (!(fragmentOut instanceof Map) && (isVoid(fragmentOut) || isBuiltin(fragmentOut))) {
    return [];
  }

  const result: (ConnectedTarget | null)[] = [];
  function putInResult(index: number, key: string | undefined, target: GPUColorTargetState) {
    while (index > result.length) {
      result.push(null);
    }
    result[index] = { key, target };
  }

  const locations =
    fragmentOut instanceof Map ? fragmentOut : new Map<string | undefined, number>();
  if (!(fragmentOut instanceof Map)) {
    if (isWgslStruct(fragmentOut)) {
      for (const [key, value] of Object.entries(fragmentOut.propTypes)) {
        if (isBuiltin(value)) continue;
        const location = getCustomLocation(value);
        invariant(location !== undefined, `'withLocations' failed or was not called.`);
        locations.set(key, location);
      }
    } else {
      locations.set(undefined, getCustomLocation(fragmentOut) ?? 0);
    }
  }
  for (const [key, location] of locations) {
    const target =
      key === undefined
        ? (targets as TgpuColorTargetState)
        : (targets as Record<string, TgpuColorTargetState> | undefined)?.[key];
    putInResult(location, key, {
      ...target,
      format: target?.format ?? navigator.gpu.getPreferredCanvasFormat(),
    });
  }
  return result;
}
