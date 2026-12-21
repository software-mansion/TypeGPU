import type { TgpuQuerySet } from './core/querySet/querySet.ts';
import type { TgpuBuffer } from './core/buffer/buffer.ts';
import type { TgpuCommandEncoder } from './core/commandEncoder/commandEncoder.ts';
import type { TgpuComputePass } from './core/commandEncoder/computePass.ts';
import type { TgpuRenderBundleEncoder, TgpuRenderPass } from './core/commandEncoder/renderPass.ts';
import type { TgpuComputePipeline } from './core/pipeline/computePipeline.ts';
import type { TgpuRenderPipeline } from './core/pipeline/renderPipeline.ts';
import type { TgpuComparisonSampler, TgpuSampler } from './core/sampler/sampler.ts';
import type {
  TgpuTexture,
  TgpuTextureRenderView,
  TgpuTextureView,
} from './core/texture/texture.ts';
import type { TgpuVertexLayout } from './core/vertexLayout/vertexLayout.ts';
import type { TgpuBindGroup, TgpuBindGroupLayout } from './tgpuBindGroupLayout.ts';
import type { BaseData } from './data/wgslTypes.ts';
import type { TgpuMutable, TgpuReadonly, TgpuUniform } from './core/buffer/bufferBinding.ts';
import type { TgpuBufferRegion } from './core/buffer/bufferRegionTypes.ts';

export interface Unwrapper {
  readonly device: GPUDevice;
  unwrap(resource: TgpuComputePipeline): GPUComputePipeline;
  unwrap(resource: TgpuRenderPipeline): GPURenderPipeline;
  unwrap(resource: TgpuCommandEncoder): GPUCommandEncoder;
  unwrap(resource: TgpuRenderPass): GPURenderPassEncoder;
  unwrap(resource: TgpuComputePass): GPUComputePassEncoder;
  unwrap(resource: TgpuRenderBundleEncoder): GPURenderBundleEncoder;
  unwrap(resource: TgpuBindGroupLayout): GPUBindGroupLayout;
  unwrap(resource: TgpuBindGroup): GPUBindGroup;
  unwrap(resource: TgpuBuffer<BaseData>): GPUBuffer;
  unwrap(
    resource: TgpuMutable<BaseData> | TgpuReadonly<BaseData> | TgpuUniform<BaseData>,
  ): GPUBuffer;
  unwrap(resource: TgpuBufferRegion<BaseData>): GPUBufferBinding;
  unwrap(resource: TgpuTextureView | TgpuTextureRenderView): GPUTextureView;
  unwrap(resource: TgpuVertexLayout): GPUVertexBufferLayout;
  unwrap(resource: TgpuSampler): GPUSampler;
  unwrap(resource: TgpuComparisonSampler): GPUSampler;
  unwrap(resource: TgpuQuerySet<GPUQueryType>): GPUQuerySet;
  unwrap(resource: TgpuTexture): GPUTexture;
}
