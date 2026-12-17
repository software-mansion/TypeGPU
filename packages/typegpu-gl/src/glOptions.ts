import { glslTarget } from './glsl/target.ts';

/**
 * Resolution options that generate GLSL ES 3.00: the module without its entry functions, which only
 * a stage declares (see `dualGlOptions`).
 */
export function glOptions() {
  return { unstable_target: glslTarget() };
}

/**
 * Resolution options for generating a matching pair of GLSL vertex and fragment shaders. Each
 * stage is flattened together with the other entry functions of the module, so that both agree on
 * the names of what they share (uniforms, structs, varyings), and the declarations of a varying
 * follow the vertex output that feeds it. Resolve both stages from the same items.
 */
export function dualGlOptions() {
  return {
    vertex: { unstable_target: glslTarget('vertex') },
    fragment: { unstable_target: glslTarget('fragment') },
  };
}

/**
 * Options for `unstable_link` and `unstable_linker` that generate GLSL. A linker's requests share
 * what GLSL decides per texture (its flip uniform, the sampler it's paired with) through the
 * linker's flatten state.
 */
export function glLinkOptions() {
  return { unstable_target: glslTarget() };
}
