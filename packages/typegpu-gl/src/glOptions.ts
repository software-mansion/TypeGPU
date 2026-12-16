import { tgpu, type ResolvableObject } from 'typegpu';
import { flattenGlslStages, glslTarget, type GlslStages } from './glsl/stages.ts';

/**
 * Options for `tgpu.resolve` that make it output GLSL ES 3.00 instead of WGSL. Meant for
 * resolving functions, constants and structs. Pipelines and entry functions go through
 * {@link resolveGlsl}, which also writes their `main()`.
 */
export function glOptions() {
  return { unstable_target: glslTarget };
}

/**
 * Generates a pair of GLSL ES 3.00 shaders out of a render pipeline (or a vertex and a fragment
 * function), along with what has to be bound to them.
 */
export function resolveGlsl(items: ResolvableObject[]): GlslStages {
  const module = tgpu['~unstable'].resolveToIR(items, { unstable_target: glslTarget });
  return flattenGlslStages(module);
}
