declare const __TGPU_CODEGEN__: boolean | undefined;
/** Whether shaders can be generated at runtime. Bundler plugins may define it as `false`. */
export const CODEGEN: boolean = typeof __TGPU_CODEGEN__ === 'boolean' ? __TGPU_CODEGEN__ : true;
