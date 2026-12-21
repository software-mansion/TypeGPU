/**
 * Attributes of the contexts created by the fallback. Canvas targets are rendered into
 * textures, which get their own depth-stencil buffers, and the default framebuffer only
 * receives a copy of them, so it needs neither of those, nor multisampling.
 */
export const GL_CONTEXT_ATTRIBUTES: WebGLContextAttributes = {
  depth: false,
  stencil: false,
  antialias: false,
};
