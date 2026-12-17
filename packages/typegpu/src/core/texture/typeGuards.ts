import { $internal } from '../../shared/symbols.ts';
import type { TgpuTexture, TgpuTextureView } from './texture.ts';

export function isTexture(value: unknown): value is TgpuTexture {
  return (value as TgpuTexture)?.resourceType === 'texture' && !!(value as TgpuTexture)[$internal];
}

export function isTextureView(value: unknown): value is TgpuTextureView {
  return (
    (value as TgpuTextureView)?.resourceType === 'texture-view' &&
    !!(value as TgpuTextureView)[$internal]
  );
}
