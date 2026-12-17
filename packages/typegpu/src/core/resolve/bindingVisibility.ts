import type { TgpuLayoutEntry } from '../../tgpuBindGroupLayout.ts';
import type { ShaderStage } from '../../types.ts';

const DEFAULT_MUTABLE_VISIBILITY: ShaderStage[] = ['compute', 'fragment'];
export const ALL_STAGES: ShaderStage[] = ['compute', 'vertex', 'fragment'];

export function visibilityOf(entry: TgpuLayoutEntry): readonly ShaderStage[] {
  if (entry.visibility) {
    return entry.visibility;
  }
  const writable =
    ('storage' in entry && entry.access === 'mutable') ||
    ('storageTexture' in entry && entry.storageTexture.access !== 'read-only');
  return writable ? DEFAULT_MUTABLE_VISIBILITY : ALL_STAGES;
}
