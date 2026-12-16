import { tgpu, type ResolvableObject } from 'typegpu';
import type { ShaderTarget } from 'typegpu/~internal';
import {
  flattenGlslMapKernel,
  flattenGlslStages,
  glslTarget,
  type GlslMapKernel,
  type GlslStages,
} from './glsl/stages.ts';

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

/**
 * Generates the fragment pass that runs a map-style compute pipeline (or compute entry function),
 * see `glsl/mapKernel.ts`.
 */
export function resolveGlslMapKernel(items: ResolvableObject[]): GlslMapKernel {
  const module = tgpu['~unstable'].resolveToIR(items, { unstable_target: glslTarget });
  return flattenGlslMapKernel(module);
}

/**
 * Flattens one stage of the module, the way {@link resolveGlsl} does.
 */
function stageTarget(stage: 'vertex' | 'fragment'): ShaderTarget {
  return {
    languageKey: 'glsl',
    flatten(module, state) {
      const code = flattenGlslStages(module, state)[stage];
      if (code === undefined) {
        throw new Error(`No ${stage} entry function was resolved`);
      }
      return { code, declarations: [] };
    },
  };
}

/**
 * Resolution options for generating a GLSL vertex and fragment shader, one `tgpu.resolve` call
 * each.
 *
 * @deprecated Use {@link resolveGlsl}, which generates both stages in one pass, along with what
 * has to be bound to them.
 */
export function dualGlOptions() {
  return {
    vertex: { unstable_target: stageTarget('vertex') },
    fragment: { unstable_target: stageTarget('fragment') },
  };
}
