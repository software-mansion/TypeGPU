import { CrossShaderStageState, GlslGenerator } from './glslGenerator.ts';

export function glOptions() {
  return {
    unstable_shaderGenerator: new GlslGenerator('neutral', new CrossShaderStageState()),
  };
}

/**
 * Resolution options for generating a matching pair of GLSL vertex and fragment shaders.
 *
 * The vertex stage has to be resolved before the fragment stage, as the fragment inputs
 * reuse what the vertex stage decided about the varyings between them (e.g. their
 * interpolation qualifiers). A fragment stage resolved on its own derives them from its
 * own input schema instead.
 */
export function dualGlOptions() {
  const sharedState = new CrossShaderStageState();

  return {
    vertex: {
      unstable_shaderGenerator: new GlslGenerator('vertex', sharedState),
    },
    fragment: {
      unstable_shaderGenerator: new GlslGenerator('fragment', sharedState),
    },
  };
}

/**
 * Options for `unstable_link` and `unstable_linker` that generate GLSL. Pass a new object to
 * each linker: its requests share what GLSL decides per texture (the identifier of its flip
 * uniform, the sampler it's paired with), so that functions described later read the same ones.
 */
export function glLinkOptions() {
  const sharedState = new CrossShaderStageState();

  return {
    unstable_shaderGenerator: () => new GlslGenerator('neutral', sharedState),
  };
}
