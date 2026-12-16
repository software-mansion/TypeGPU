export const wgslEnableExtensions = [
  'f16',
  'clip_distances',
  'dual_source_blending',
  'subgroups',
  'primitive_index',
  'atomic_vec2u_min_max',
] as const;
export type WgslEnableExtension = (typeof wgslEnableExtensions)[number];

export const wgslEnableExtensionToFeatureName: Record<WgslEnableExtension, GPUFeatureName> = {
  f16: 'shader-f16',
  clip_distances: 'clip-distances',
  dual_source_blending: 'dual-source-blending',
  subgroups: 'subgroups',
  primitive_index: 'primitive-index',
  atomic_vec2u_min_max: 'atomic-vec2u-min-max' as GPUFeatureName,
};
