import type { TgpuBindGroup, TgpuBindGroupLayout } from '../../tgpuBindGroupLayout.ts';

export function isBindGroupLayout(value: unknown): value is TgpuBindGroupLayout {
  return !!value && (value as TgpuBindGroupLayout).resourceType === 'bind-group-layout';
}

export function isBindGroup(value: unknown): value is TgpuBindGroup {
  return !!value && (value as TgpuBindGroup).resourceType === 'bind-group';
}
