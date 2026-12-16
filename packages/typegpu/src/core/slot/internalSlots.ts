import type { ShaderStage } from '../../types.ts';
import { wgslEnableExtensions, type WgslEnableExtension } from '../../wgslExtensions.ts';
import { slot } from './slot.ts';

// Specialize only on the extensions generation actually inspects.
export const extensionSlots = Object.fromEntries(
  wgslEnableExtensions.map((name) => [name, slot(false)]),
) as Record<WgslEnableExtension, ReturnType<typeof slot<boolean>>>;

// A null logger still specializes code, since it produces a placeholder.
export const loggerSlot = slot<object | null>(null);
export const shaderStageSlot = slot<ShaderStage | null>(null);
/** Read through a slot, so that cached code that checked the language depends on it */
export const targetLanguageSlot = slot('wgsl');
/**
 * Bound by the render pipeline, so that entry functions that read it depend on it. A fresh object
 * per pipeline, compared by content, so equal assignments share the cached entry functions.
 */
export const varyingLocationsSlot = slot<Record<string, number>>();
varyingLocationsSlot.areEqual = (a, b) => JSON.stringify(a) === JSON.stringify(b);
