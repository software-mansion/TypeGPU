import type { BaseData } from '../../data/wgslTypes.ts';
import { $soul } from '../../shared/symbols.ts';
import { isBuffer } from '../../types.ts';
import type { TgpuBufferBinding, TgpuMutable, TgpuReadonly, TgpuUniform } from './bufferBinding.ts';

// Guards that don't import the binding class, so that checking a value doesn't bring buffer
// bindings into a bundle that never creates one

export function isBufferBinding<TData extends BaseData>(
  value: unknown,
): value is TgpuBufferBinding<TData> {
  const binding = value as TgpuBufferBinding<TData> | undefined;
  const type = binding?.resourceType;
  // The soul of a usage holds its buffer (a WebGL uniform has the same resource type)
  const buffer = binding?.[$soul]?.buffer;
  return (
    (type === 'uniform' || type === 'mutable' || type === 'readonly') &&
    !!buffer &&
    isBuffer(buffer)
  );
}

export function isUniformBinding<TData extends BaseData>(
  value: unknown,
): value is TgpuUniform<TData> {
  return isBufferBinding(value) && value.resourceType === 'uniform';
}

export function isMutableBinding<TData extends BaseData>(
  value: unknown,
): value is TgpuMutable<TData> {
  return isBufferBinding(value) && value.resourceType === 'mutable';
}

export function isReadonlyBinding<TData extends BaseData>(
  value: unknown,
): value is TgpuReadonly<TData> {
  return isBufferBinding(value) && value.resourceType === 'readonly';
}
