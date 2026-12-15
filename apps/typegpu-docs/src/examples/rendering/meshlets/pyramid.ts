import {
  tgpu,
  d,
  std,
  type SampledFlag,
  type TgpuBindGroup,
  type TgpuCommandEncoder,
  type TgpuRoot,
  type TgpuTexture,
} from 'typegpu';

const SIZE = 1024;
const LEVELS = Math.log2(SIZE) + 1;
const WORKGROUP_SIZE = 8;

const reduceLayout = tgpu.bindGroupLayout({
  source: { texture: d.texture2d(), sampleType: 'unfilterable-float' },
  target: { storageTexture: d.textureStorage2d('r32float') },
});

const reduce = tgpu.computeFn({
  in: { gid: d.builtin.globalInvocationId },
  workgroupSize: [WORKGROUP_SIZE, WORKGROUP_SIZE],
})(({ gid }) => {
  'use gpu';
  const scale =
    d.vec2f(std.textureDimensions(reduceLayout.$.source)) /
    d.vec2f(std.textureDimensions(reduceLayout.$.target));
  // Source texels under this one
  const start = d.vec2u(d.vec2f(gid.xy) * scale);
  const end = d.vec2u(std.ceil(d.vec2f(gid.xy + 1) * scale));

  let farthest = d.f32(0);
  for (let y = start.y; y < end.y; y++) {
    for (let x = start.x; x < end.x; x++) {
      farthest = std.max(farthest, std.textureLoad(reduceLayout.$.source, d.vec2u(x, y), 0).x);
    }
  }

  std.textureStore(reduceLayout.$.target, gid.xy, d.vec4f(farthest));
});

const pyramidLayout = tgpu.bindGroupLayout({
  pyramid: { texture: d.texture2d(), sampleType: 'unfilterable-float' },
});

export const farthestDepth = (from: d.v2f, to: d.v2f) => {
  'use gpu';
  const extent = (to - from) * SIZE;
  // At this level the area touches at most 2x2 texels
  const level = d.u32(std.clamp(std.ceil(std.log2(std.max(extent.x, extent.y))), 0, LEVELS - 1));

  const size = d.f32(SIZE >> level);
  const area = d.vec4u(std.min(d.vec4f(from, to) * size, d.vec4f(size - 1)));

  const pyramid = pyramidLayout.$.pyramid;
  return std.max(
    std.textureLoad(pyramid, area.xy, level).x,
    std.textureLoad(pyramid, area.zy, level).x,
    std.textureLoad(pyramid, area.xw, level).x,
    std.textureLoad(pyramid, area.zw, level).x,
  );
};

type DepthTexture = TgpuTexture<{ size: [number, number]; format: 'depth32float' }> & SampledFlag;

const only = (level: number) => ({ baseMipLevel: level, mipLevelCount: 1 });

export function createPyramid(root: TgpuRoot) {
  const texture = root
    .createTexture({ size: [SIZE, SIZE], format: 'r32float', mipLevelCount: LEVELS })
    .$usage('sampled', 'storage');
  const pipeline = root.createComputePipeline({ compute: reduce });
  const targetAt = (level: number) =>
    texture.createView(d.textureStorage2d('r32float'), only(level));

  const steps: TgpuBindGroup[] = [];
  for (let level = 1; level < LEVELS; level++) {
    steps[level] = root.createBindGroup(reduceLayout, {
      source: texture.createView(d.texture2d(), only(level - 1)),
      target: targetAt(level),
    });
  }

  let source: DepthTexture | undefined;

  return {
    bindGroup: root.createBindGroup(pyramidLayout, { pyramid: texture }),

    build(encoder: TgpuCommandEncoder, depth: DepthTexture) {
      if (depth !== source) {
        source = depth;
        steps[0] = root.createBindGroup(reduceLayout, { source: depth, target: targetAt(0) });
      }

      const pass = encoder.beginComputePass();
      steps.forEach((step, level) => {
        const workgroups = Math.ceil(SIZE / 2 ** level / WORKGROUP_SIZE);
        pipeline.with(pass).with(step).dispatchWorkgroups(workgroups, workgroups);
      });
      pass.end();
    },
  };
}
