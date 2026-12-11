import { CrossShaderStageState, GlslGenerator } from './glslGenerator.ts';

export interface GlOptions {
  /**
   * The shader stage the generated code will be included in, if known. Doesn't change what
   * gets emitted (entry functions are still skipped), but lets the generator reject
   * built-ins the stage doesn't support, like derivatives in a vertex shader.
   */
  stage?: 'vertex' | 'fragment' | undefined;
}

/**
 * Resolution options for generating stage-neutral GLSL (functions and their dependencies,
 * without a `main()`), e.g. to embed in a shader owned by another engine.
 */
export function glOptions(options?: GlOptions) {
  return {
    unstable_shaderGenerator: new GlslGenerator(
      'neutral',
      new CrossShaderStageState(),
      options?.stage,
    ),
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
