// Everything a precompile() arrow can return that isn't a pipeline
import { d, tgpu, type TgpuRoot } from 'typegpu';

export const Particle = d.struct({
  position: d.vec3f,
  mass: d.f32,
  ids: d.arrayOf(d.u32, 3),
  transform: d.mat3x3f,
  counter: d.atomic(d.u32),
});

export const createSurface = (root: TgpuRoot) => {
  const layout = tgpu
    .bindGroupLayout({
      params: { uniform: d.vec4f },
      particles: { storage: d.arrayOf(Particle), access: 'mutable' },
      // Skipped
      unused: null,
      linear: { sampler: 'filtering' },
      shadow: { sampler: 'comparison' },
      image: { texture: d.texture2dArray(d.u32), visibility: ['fragment'] },
      depth: { texture: d.textureDepth2d() },
      exact: { texture: d.texture2d(d.f32), sampleType: 'unfilterable-float' },
      output: { storageTexture: d.textureStorage3d('rgba16float', 'write-only') },
      video: { externalTexture: d.textureExternal() },
    })
    .$idx(1);
  const samplers = {
    linear: root.createSampler({ magFilter: 'linear', addressModeU: 'repeat' }),
    shadow: root.createComparisonSampler({ compare: 'less' }),
  };
  const samplerLayout = tgpu.bindGroupLayout({
    scale: { uniform: d.f32 },
    linear: { sampler: 'filtering' },
    shadow: { sampler: 'comparison' },
  });
  const scale = root.createUniform(d.f32, 2);

  return {
    schemas: {
      Particle,
      Aligned: d.struct({ a: d.align(32, d.vec2f), b: d.size(16, d.f32) }),
      Varyings: d.struct({
        position: d.invariant(d.builtin.position),
        vertexIndex: d.builtin.vertexIndex,
        flat: d.interpolate('flat', d.u32),
        color: d.location(3, d.vec4h),
      }),
      Packed: d.unstruct({ tint: d.unorm8x4, offset: d.location(1, d.float32x3) }),
      View: d.textureStorage2d('rgba8unorm', 'write-only'),
    },
    arrays: {
      Particles: d.arrayOf(Particle),
      Rows: d.arrayOf(d.arrayOf(d.f16, 3)),
      Packed: d.disarrayOf(d.vec3f),
    },
    layout,
    packedVertices: tgpu.vertexLayout(d.disarrayOf(d.vec3f), 'instance'),
    ...samplers,
    scale,
    group: root.createBindGroup(samplerLayout, { scale, ...samplers }),
    // 6 bytes, in a GPU buffer of 8
    indices: root.createBuffer(d.arrayOf(d.u16, 3), [2, 1, 0]).$usage('index'),
    count: 3,
    big: 2n,
    nothing: undefined,
    table: new Float32Array([0.5, 1]),
  };
};
