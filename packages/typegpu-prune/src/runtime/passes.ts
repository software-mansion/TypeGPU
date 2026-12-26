import type { PrunedBindGroup, PrunedBuffer, PrunedLayout, PrunedVertexLayout } from './root.ts';

/** What render pipelines record into: a pass, or a render bundle */
export type RenderCommands = GPURenderPassEncoder | GPURenderBundleEncoder;

export interface VertexBufferEntry {
  buffer: PrunedBuffer | GPUBuffer;
  offset?: number | undefined;
  size?: number | undefined;
}

export interface IndexBufferEntry extends VertexBufferEntry {
  format: GPUIndexFormat;
}

/** What was set on a pass, which goes before what its pipelines hold */
export interface PassState {
  readonly groups: Map<PrunedLayout, PrunedBindGroup | GPUBindGroup>;
  readonly vertexBuffers: Map<PrunedVertexLayout, VertexBufferEntry>;
  index?: IndexBufferEntry | undefined;
}

/** A pipeline that can set itself on a pass */
export interface Applicable<Raw> {
  /** @internal */
  _apply(raw: Raw, state: PassState): void;
}

export const toGPUBuffer = (buffer: PrunedBuffer | GPUBuffer): GPUBuffer =>
  'unwrap' in buffer ? buffer.unwrap() : buffer;

/** Where an indirect draw or dispatch reads from, as a number or what `d.memoryLayoutOf()` gives */
export type IndirectStart = number | { readonly offset: number } | undefined;
export const toOffset = (start: IndirectStart): number =>
  typeof start === 'number' ? start : (start?.offset ?? 0);

/**
 * What compute and render passes share. As in TypeGPU, a pass collects its state, and sets it on
 * the raw pass with the next draw or dispatch, unless nothing has changed since the previous one.
 */
class PrunedPass<Raw extends RenderCommands | GPUComputePassEncoder> {
  protected readonly raw: Raw;
  protected readonly state: PassState = { groups: new Map(), vertexBuffers: new Map() };
  protected changed = true;
  #pipeline: Applicable<Raw> | undefined;
  #rawAccessed = false;

  constructor(raw: Raw) {
    this.raw = raw;
  }

  $name(label: string): this {
    this.raw.label = label;
    return this;
  }

  /** What's done with the raw pass isn't known, so nothing is assumed about its state from here on */
  unwrap(): Raw {
    this.#rawAccessed = true;
    return this.raw;
  }

  setPipeline(pipeline: Applicable<Raw>): void {
    this.changed ||= this.#pipeline !== pipeline;
    this.#pipeline = pipeline;
  }

  setBindGroup(
    first: PrunedBindGroup | PrunedLayout,
    bindGroup?: PrunedBindGroup | GPUBindGroup,
  ): void {
    if (bindGroup) {
      this.state.groups.set(first as PrunedLayout, bindGroup);
    } else {
      this.state.groups.set((first as PrunedBindGroup).layout, first as PrunedBindGroup);
    }
    this.changed = true;
  }

  /** @internal */
  _emit(emit: (raw: Raw) => void, pipeline: Applicable<Raw> | undefined = this.#pipeline): void {
    if (!pipeline) {
      throw new Error('Cannot draw or dispatch without a call to pass.setPipeline');
    }
    this.setPipeline(pipeline);
    if (this.changed || this.#rawAccessed) {
      pipeline._apply(this.raw, this.state);
      this.applied(this.#rawAccessed);
      this.changed = false;
    }
    emit(this.raw);
  }

  protected applied(_rawAccessed: boolean): void {}
}

/** Mirrors `TgpuComputePass` */
export class PrunedComputePass extends PrunedPass<GPUComputePassEncoder> {
  readonly resourceType = 'compute-pass';

  dispatchWorkgroups(x: number, y?: number, z?: number): void {
    this._emit((raw) => raw.dispatchWorkgroups(x, y, z));
  }

  dispatchWorkgroupsIndirect(buffer: PrunedBuffer | GPUBuffer, start?: IndirectStart): void {
    this._emit((raw) => raw.dispatchWorkgroupsIndirect(toGPUBuffer(buffer), toOffset(start)));
  }

  end(): void {
    this.raw.end();
  }
}

/** Mirrors `TgpuRenderPass` */
export class PrunedRenderPass extends PrunedPass<GPURenderPassEncoder> {
  readonly resourceType = 'render-pass';
  #stencilReference: GPUStencilValue = 0;
  #appliedStencilReference: GPUStencilValue = 0;

  protected override applied(rawAccessed: boolean): void {
    if (rawAccessed || this.#stencilReference !== this.#appliedStencilReference) {
      this.raw.setStencilReference(this.#stencilReference);
      this.#appliedStencilReference = this.#stencilReference;
    }
  }

  setVertexBuffer(
    layout: PrunedVertexLayout,
    buffer: PrunedBuffer | GPUBuffer,
    offset?: number,
    size?: number,
  ): void {
    this.state.vertexBuffers.set(layout, { buffer, offset, size });
    this.changed = true;
  }

  setIndexBuffer(
    buffer: PrunedBuffer | GPUBuffer,
    format: GPUIndexFormat,
    offset?: number,
    size?: number,
  ): void {
    this.state.index = { buffer, format, offset, size };
    this.changed = true;
  }

  setStencilReference(reference: GPUStencilValue): void {
    this.#stencilReference = reference;
    this.changed = true;
  }

  setViewport(...args: Parameters<GPURenderPassEncoder['setViewport']>): void {
    this.raw.setViewport(...args);
  }

  setScissorRect(...args: Parameters<GPURenderPassEncoder['setScissorRect']>): void {
    this.raw.setScissorRect(...args);
  }

  setBlendConstant(color: GPUColor): void {
    this.raw.setBlendConstant(color as GPUColorDict);
  }

  beginOcclusionQuery(queryIndex: GPUSize32): void {
    this.raw.beginOcclusionQuery(queryIndex);
  }

  endOcclusionQuery(): void {
    this.raw.endOcclusionQuery();
  }

  executeBundles(bundles: Iterable<GPURenderBundle>): void {
    this.raw.executeBundles(bundles);
    this.changed = true;
  }

  draw(
    vertexCount: number,
    instanceCount?: number,
    firstVertex?: number,
    firstInstance?: number,
  ): void {
    this._emit((raw) => raw.draw(vertexCount, instanceCount, firstVertex, firstInstance));
  }

  drawIndexed(
    indexCount: number,
    instanceCount?: number,
    firstIndex?: number,
    baseVertex?: number,
    firstInstance?: number,
  ): void {
    this._emit((raw) =>
      raw.drawIndexed(indexCount, instanceCount, firstIndex, baseVertex, firstInstance),
    );
  }

  drawIndirect(buffer: PrunedBuffer | GPUBuffer, start?: IndirectStart): void {
    this._emit((raw) => raw.drawIndirect(toGPUBuffer(buffer), toOffset(start)));
  }

  drawIndexedIndirect(buffer: PrunedBuffer | GPUBuffer, start?: IndirectStart): void {
    this._emit((raw) => raw.drawIndexedIndirect(toGPUBuffer(buffer), toOffset(start)));
  }

  end(): void {
    this.raw.end();
  }
}
