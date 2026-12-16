import type { ShaderStage } from '../../types.ts';
import { slot } from './slot.ts';

export const shaderStageSlot = slot<ShaderStage | null>(null);
/** Read through a slot, so that cached code that checked the language depends on it */
export const targetLanguageSlot = slot('wgsl');
