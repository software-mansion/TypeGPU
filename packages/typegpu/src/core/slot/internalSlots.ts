import type { ShaderStage } from '../../types.ts';
import { slot } from './slot.ts';

export const shaderStageSlot = slot<ShaderStage | null>(null);

/**
 * When `true`, object literals in 'use gpu' functions that have no expected type
 * (e.g. assigned to a local variable, passed to a shellless function, or returned from
 * a function without an explicit return type) produce an adhoc struct matching their shape,
 * instead of throwing an error.
 *
 * Can be set globally, or more granularly, using `.with(adhocStructsSlot, true)` on
 * pipelines, functions or `tgpu.resolve` configs.
 */
export const adhocStructsSlot = slot<boolean>(false).$name('adhocStructs');
