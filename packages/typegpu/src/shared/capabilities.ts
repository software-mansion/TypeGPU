/**
 * Capabilities are parts of TypeGPU that an app can opt out of at build time, so that
 * minifiers can prune the code that implements them.
 *
 * Each capability is a `const` initialized to `true`. When a capability is disabled in the
 * options of `unplugin-typegpu`, the plugin replaces the initializer with `false`. Bundlers
 * then inline the constant, which turns code guarded by it into dead code.
 *
 * Keep in mind when adding a capability:
 * - The constant has to be named `__TYPEGPU_CAPABILITY_<key>__`, as that is what the plugin
 *   looks for. The `<key>` is what users pass in the plugin options.
 * - The initializer has to stay a plain `true` literal. Anything else (an object, a function call,
 *   a global lookup) prevents minifiers from folding it.
 * - Guard the code with `if (!CAPABILITY.<key>) { throw new MissingCapabilityError('<key>'); }`
 *   as early as possible, ideally right before the import that pulls in the heavy code is used.
 *
 * @module
 */

const __TYPEGPU_CAPABILITY_codegen__: boolean = true;
const __TYPEGPU_CAPABILITY_consoleLog__: boolean = true;
const __TYPEGPU_CAPABILITY_render__: boolean = true;
const __TYPEGPU_CAPABILITY_compute__: boolean = true;
const __TYPEGPU_CAPABILITY_textures__: boolean = true;

export {
  /**
   * Generating shader code at runtime: `tgpu.resolve`, and creating pipelines.
   * Without it, TypeGPU can still manage buffers, textures, samplers, bind groups and command
   * encoders, but shaders and pipelines have to be created through raw WebGPU.
   */
  __TYPEGPU_CAPABILITY_codegen__ as codegen,
  /**
   * Calling `console.log` (and other `console` methods) in TypeGPU functions, and printing what they
   * logged on the CPU. Without it, `console` calls in shaders generate no code.
   */
  __TYPEGPU_CAPABILITY_consoleLog__ as consoleLog,
  __TYPEGPU_CAPABILITY_render__ as render,
  __TYPEGPU_CAPABILITY_compute__ as compute,
  __TYPEGPU_CAPABILITY_textures__ as textures,
};

export type CapabilityKey = 'codegen' | 'consoleLog' | 'render' | 'compute' | 'textures';
