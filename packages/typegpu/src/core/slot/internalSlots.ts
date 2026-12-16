import type { ShaderStage } from '../../types.ts';
import { slot } from './slot.ts';

export const shaderStageSlot = slot<ShaderStage | null>(null);
/** Read through a slot, so that cached code that checked the language depends on it */
export const targetLanguageSlot = slot('wgsl');
/**
 * Bound by the render pipeline, so that entry functions that read it depend on it. A fresh object
 * per pipeline, compared by content, so equal assignments share the cached entry functions.
 */
export const varyingLocationsSlot = slot<Record<string, number>>();
varyingLocationsSlot.areEqual = (a, b) => JSON.stringify(a) === JSON.stringify(b);
