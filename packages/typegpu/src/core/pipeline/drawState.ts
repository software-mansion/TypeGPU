import { MissingBindGroupsError, MissingVertexBuffersError } from '../../errors.ts';
import type { BaseData } from '../../data/wgslTypes.ts';
import { $internal } from '../../shared/symbols.ts';
import { DEV } from '../../shared/env.ts';
import { logger } from '../../tgpuLogger.ts';
import {
  isBindGroup,
  type TgpuBindGroup,
  type TgpuBindGroupLayout,
} from '../../tgpuBindGroupLayout.ts';
import { logDataFromGPU } from '../../tgsl/consoleLog/deserializers.ts';
import type { LogResources } from '../../tgsl/consoleLog/types.ts';
import { isBuffer } from '../../types.ts';
import type { IndexFlag, TgpuBuffer, VertexFlag } from '../buffer/buffer.ts';
import { isBufferRegion, type TgpuBufferRegion } from '../buffer/bufferRegionTypes.ts';
import type { TgpuCommandEncoder } from '../commandEncoder/commandEncoder.ts';
import type { ComputePassInternals } from '../commandEncoder/computePass.ts';
import type { RenderPassInternals } from '../commandEncoder/renderPass.ts';
import { ImmediatePassState } from '../immediate/immediateVar.ts';
import type { ExperimentalTgpuRoot } from '../root/rootTypes.ts';
import type { TgpuVertexLayout } from '../vertexLayout/vertexLayout.ts';
import type { TgpuComputePipeline } from './computePipeline.ts';
import type { TgpuRenderPipeline } from './renderPipeline.ts';
import { queueTimestampResolve, type TimestampWritesPriors } from './timeable.ts';

/** A buffer, a region of one, or a raw GPUBuffer, bound as a vertex buffer */
export type VertexBufferSource<TData extends BaseData = BaseData> =
  | (TgpuBuffer<TData> & VertexFlag)
  | (TgpuBufferRegion<TData> & VertexFlag)
  | GPUBuffer;

/** A buffer, a region of one, or a raw GPUBuffer, bound as an index buffer */
export type IndexBufferSource<TData extends BaseData = BaseData> =
  | (TgpuBuffer<TData> & IndexFlag)
  | (TgpuBufferRegion<TData> & IndexFlag)
  | GPUBuffer;

export interface VertexBufferEntry {
  buffer: VertexBufferSource;
  offset?: number | undefined;
  size?: number | undefined;
}

export interface IndexBufferEntry {
  buffer: IndexBufferSource;
  indexFormat: GPUIndexFormat;
  offsetBytes?: number | undefined;
  sizeBytes?: number | undefined;
}

export class RenderDrawState {
  readonly bindGroups = new Map<TgpuBindGroupLayout, TgpuBindGroup | GPUBindGroup>();
  readonly vertexBuffers = new Map<TgpuVertexLayout, VertexBufferEntry>();
  readonly immediates = new ImmediatePassState();
  currentPipeline: TgpuRenderPipeline | undefined;
  indexBuffer: IndexBufferEntry | undefined;
  stencilReference: GPUStencilValue | undefined;
  /** What the raw pass holds, starting at the WebGPU default; survives executeBundles */
  appliedStencilReference: GPUStencilValue = 0;
  version = 0;
  /** Raw access via `root.unwrap(pass)` can mutate state invisibly, disabling deduplication */
  rawAccessed = false;
}

export class ComputeDrawState {
  readonly bindGroups = new Map<TgpuBindGroupLayout, TgpuBindGroup | GPUBindGroup>();
  readonly immediates = new ImmediatePassState();
  currentPipeline: TgpuComputePipeline | undefined;
  version = 0;
  rawAccessed = false;
}

export function recordBindGroup(
  state: RenderDrawState | ComputeDrawState,
  first: TgpuBindGroup | TgpuBindGroupLayout,
  bindGroup: TgpuBindGroup | GPUBindGroup | undefined,
): void {
  if (isBindGroup(first)) {
    state.bindGroups.set(first.layout, first);
  } else {
    state.bindGroups.set(first, bindGroup as TgpuBindGroup | GPUBindGroup);
  }
  state.version++;
}

/** Makes the pipeline current; its held state is resolved at draw time, below what the pass holds */
export function selectPipeline<TPipeline>(
  state: { currentPipeline: TPipeline | undefined; version: number },
  pipeline: TPipeline,
): void {
  if (state.currentPipeline !== pipeline) {
    state.currentPipeline = pipeline;
    state.version++;
  }
}

function applyIndexBuffer(
  encoder: GPURenderPassEncoder | GPURenderBundleEncoder,
  root: ExperimentalTgpuRoot,
  entry: IndexBufferEntry,
): void {
  const [buffer, offset, size] = rawRegionOf(
    root,
    entry.buffer,
    entry.offsetBytes,
    entry.sizeBytes,
  );
  encoder.setIndexBuffer(buffer, entry.indexFormat, offset, size);
}

function rawRegionOf(
  root: ExperimentalTgpuRoot,
  source: VertexBufferSource | IndexBufferSource,
  offset: number | undefined,
  size: number | undefined,
): [GPUBuffer, number | undefined, number | undefined] {
  if (isBufferRegion(source)) {
    const start = offset ?? 0;
    return [root.unwrap(source.buffer), source.offset + start, size ?? source.size - start];
  }
  return [isBuffer(source) ? root.unwrap(source) : source, offset, size];
}

function applyBindGroups(
  encoder: GPURenderPassEncoder | GPURenderBundleEncoder | GPUComputePassEncoder,
  root: ExperimentalTgpuRoot,
  usedBindGroupLayouts: TgpuBindGroupLayout[],
  catchall: [number, TgpuBindGroup] | undefined,
  resolveBindGroup: (layout: TgpuBindGroupLayout) => TgpuBindGroup | GPUBindGroup | undefined,
): void {
  const missingBindGroups = new Set(usedBindGroupLayouts);

  usedBindGroupLayouts.forEach((layout, idx) => {
    if (catchall && idx === catchall[0]) {
      encoder.setBindGroup(idx, root.unwrap(catchall[1]));
      missingBindGroups.delete(layout);
    } else {
      const bindGroup = resolveBindGroup(layout);
      if (bindGroup !== undefined) {
        missingBindGroups.delete(layout);
        if (isBindGroup(bindGroup)) {
          encoder.setBindGroup(idx, root.unwrap(bindGroup));
        } else {
          encoder.setBindGroup(idx, bindGroup);
        }
      }
    }
  });

  if (missingBindGroups.size > 0) {
    throw new MissingBindGroupsError(missingBindGroups);
  }
}

function applyVertexBuffers(
  encoder: GPURenderPassEncoder | GPURenderBundleEncoder,
  root: ExperimentalTgpuRoot,
  usedVertexLayouts: TgpuVertexLayout[],
  resolveVertexBuffer: (layout: TgpuVertexLayout) => VertexBufferEntry | undefined,
): void {
  const missingVertexLayouts = new Set<TgpuVertexLayout>();

  usedVertexLayouts.forEach((vertexLayout, idx) => {
    const entry = resolveVertexBuffer(vertexLayout);
    if (!entry || !entry.buffer) {
      missingVertexLayouts.add(vertexLayout);
    } else {
      const [buffer, offset, size] = rawRegionOf(root, entry.buffer, entry.offset, entry.size);
      encoder.setVertexBuffer(idx, buffer, offset, size);
    }
  });

  if (missingVertexLayouts.size > 0) {
    throw new MissingVertexBuffersError(missingVertexLayouts);
  }
}

function applyRenderPipelineState(
  encoder: GPURenderPassEncoder | GPURenderBundleEncoder,
  root: ExperimentalTgpuRoot,
  pipeline: TgpuRenderPipeline,
  passState: RenderDrawState,
): void {
  const { core, priors } = pipeline[$internal];
  const memo = core.unwrap();
  encoder.setPipeline(memo.pipeline);

  applyBindGroups(
    encoder,
    root,
    memo.usedBindGroupLayouts,
    memo.catchall,
    (layout) => passState.bindGroups.get(layout) ?? priors.bindGroupLayoutMap?.get(layout),
  );

  applyVertexBuffers(encoder, root, memo.usedVertexLayouts, (vertexLayout) => {
    const passEntry = passState.vertexBuffers.get(vertexLayout);
    if (passEntry !== undefined) {
      return passEntry;
    }
    const buffer = priors.vertexLayoutMap?.get(vertexLayout);
    return buffer !== undefined ? { buffer } : undefined;
  });

  const indexBuffer = passState.indexBuffer ?? priors.indexBuffer;
  if (indexBuffer !== undefined) {
    applyIndexBuffer(encoder, root, indexBuffer);
  }

  if (typeof (encoder as GPURenderPassEncoder).setStencilReference === 'function') {
    const stencilReference = passState.stencilReference ?? priors.stencilReference ?? 0;
    const dirty = passState.rawAccessed || stencilReference !== passState.appliedStencilReference;
    if (dirty) {
      (encoder as GPURenderPassEncoder).setStencilReference(stencilReference);
      passState.appliedStencilReference = stencilReference;
    }
  }
}

function applyComputePipelineState(
  encoder: GPUComputePassEncoder,
  root: ExperimentalTgpuRoot,
  pipeline: TgpuComputePipeline,
  passState: ComputeDrawState,
): void {
  const { core, priors } = pipeline[$internal];
  const memo = core.unwrap();
  encoder.setPipeline(memo.pipeline);

  applyBindGroups(
    encoder,
    root,
    memo.usedBindGroupLayouts,
    memo.catchall,
    (layout) => passState.bindGroups.get(layout) ?? priors.bindGroupLayoutMap?.get(layout),
  );
}

export function requireIndexBuffer(indexBuffer: IndexBufferEntry | undefined): void {
  if (!indexBuffer) {
    throw new Error(
      'No index buffer is set. Call pipeline.withIndexBuffer or pass.setIndexBuffer before drawing indexed geometry.',
    );
  }
}

function warnAboutUnreachableSubmission(core: object, what: string): void {
  if (DEV) {
    logger.warnOnce(
      'suspicious',
      core,
      what,
      `${what} is ignored when recording into a raw or wrapped GPUCommandEncoder, since there is no submission to report after. Use root.createCommandEncoder() without an existing encoder instead.`,
    );
  }
}

/** Returns false when there is no encoder to defer the read to, meaning the output is lost */
function queueLogDrain(
  encoder: TgpuCommandEncoder | undefined,
  logResources: LogResources,
): boolean {
  if (!encoder || encoder[$internal].adopted) {
    return false;
  }

  encoder[$internal].afterSubmit.set(logResources, () => logDataFromGPU(logResources));
  return true;
}

export function finalizeOwnEncoder(
  encoder: TgpuCommandEncoder,
  core: object,
  logResources: LogResources | undefined,
  priors: TimestampWritesPriors & { readonly encoder?: TgpuCommandEncoder | undefined },
): void {
  if (logResources && !queueLogDrain(encoder, logResources)) {
    warnAboutUnreachableSubmission(core, 'Shader console.log output');
  }

  if (priors.performanceCallback && !queueTimestampResolve(encoder, priors)) {
    warnAboutUnreachableSubmission(core, 'The performance callback');
  }

  if (priors.encoder === undefined) {
    encoder.submit();
  }
}

const PassKindWording = {
  render: {
    into: 'drawing into a render pass',
    intoRaw: 'drawing into a render pass of a raw or wrapped GPUCommandEncoder',
    begin: 'beginRenderPass',
  },
  compute: {
    into: 'dispatching into a compute pass',
    intoRaw: 'dispatching into a compute pass of a raw or wrapped GPUCommandEncoder',
    begin: 'beginComputePass',
  },
} as const;

function reportIgnoredPriors(
  core: object,
  owner: TgpuCommandEncoder | undefined,
  hasTimestampWrites: boolean,
  logResources: LogResources | undefined,
  passKind: 'render' | 'compute',
  hasAttachments = false,
): void {
  const wording = PassKindWording[passKind];

  if (DEV && hasAttachments) {
    logger.warnOnce(
      'suspicious',
      core,
      'attachments',
      `Pipeline-level attachments are ignored when ${wording.into}. Pass \`colorAttachments\` and \`depthStencilAttachment\` to encoder.${wording.begin} instead.`,
    );
  }

  if (DEV && hasTimestampWrites) {
    logger.warnOnce(
      'suspicious',
      core,
      'timestampWrites',
      `Pipeline-level timestamp writes are ignored when ${wording.into}. Pass \`timestampWrites\` to encoder.${wording.begin} instead.`,
    );
  }

  if (logResources && !queueLogDrain(owner, logResources)) {
    if (DEV) {
      logger.warnOnce(
        'suspicious',
        core,
        'logs',
        `Shader console.log output is ignored when ${wording.intoRaw}, since there is no submission to read it back after.`,
      );
    }
  }
}

export function emitRenderDraw(
  root: ExperimentalTgpuRoot,
  passInternals: RenderPassInternals,
  pipeline: TgpuRenderPipeline,
  usesIndexBuffer: boolean,
  emit: (rawPass: GPURenderPassEncoder | GPURenderBundleEncoder) => void,
  ownsPass = false,
): void {
  const { state, rawPass } = passInternals;
  const { core, priors } = pipeline[$internal];

  selectPipeline(state, pipeline);

  if (usesIndexBuffer) {
    requireIndexBuffer(state.indexBuffer ?? priors.indexBuffer);
  }

  const memo = core.unwrap();
  if (!ownsPass) {
    reportIgnoredPriors(
      core,
      passInternals.owner,
      !!priors.timestampWrites,
      memo.logResources,
      'render',
      !!priors.colorAttachment || !!priors.depthStencilAttachment,
    );
  }

  if (state.rawAccessed || passInternals.appliedVersion !== state.version) {
    applyRenderPipelineState(rawPass, root, pipeline, state);
    passInternals.appliedVersion = state.version;
  }

  if (memo.usedImmediate !== undefined) {
    state.immediates.write(rawPass, memo.usedImmediate, priors.immediatesMap, !state.rawAccessed);
  }

  emit(rawPass);
}

export function emitComputeDispatch(
  root: ExperimentalTgpuRoot,
  passInternals: ComputePassInternals,
  pipeline: TgpuComputePipeline,
  emit: (rawPass: GPUComputePassEncoder) => void,
  ownsPass = false,
): void {
  const { state, rawPass } = passInternals;
  const { core, priors } = pipeline[$internal];

  selectPipeline(state, pipeline);

  const memo = core.unwrap();
  if (!ownsPass) {
    reportIgnoredPriors(
      core,
      passInternals.owner,
      !!priors.timestampWrites,
      memo.logResources,
      'compute',
    );
  }

  if (state.rawAccessed || passInternals.appliedVersion !== state.version) {
    applyComputePipelineState(rawPass, root, pipeline, state);
    passInternals.appliedVersion = state.version;
  }

  if (memo.usedImmediate !== undefined) {
    state.immediates.write(rawPass, memo.usedImmediate, priors.immediatesMap, !state.rawAccessed);
  }

  emit(rawPass);
}
