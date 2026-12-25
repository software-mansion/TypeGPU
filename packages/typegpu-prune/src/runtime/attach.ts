import type { AttachContext, Codec, ResourceRef, ShaderChunks, Tables } from '../artifact.ts';
import { hydrateCodec, type RuntimeArrayCodec } from './codecs.ts';
import { callableSchema, construct, constructArray, vector } from './vectors.ts';
import {
  PrunedComputePipeline,
  PrunedGuardedComputePipeline,
  PrunedRenderPipeline,
  type PipelineCache,
  type PipelineHost,
} from './pipelines.ts';
import {
  PrunedBindGroup,
  PrunedBuffer,
  PrunedLayout,
  type PrunedRoot,
  PrunedTexture,
  PrunedTextureView,
  PrunedVertexLayout,
} from './root.ts';

function decodeBase64(text: string): Uint8Array {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/** A table entry, which the generated code guarantees to exist */
function at<T>(table: readonly T[], id: number): T {
  const entry = table[id];
  if (entry === undefined) {
    throw new Error(`[@typegpu/prune] Missing precompiled entry #${id}.`);
  }
  return entry;
}

/** The WGSL of an emitted shader, joining its chunks when the shaders were emitted as chunks */
export function shaderCode(shaders: string[] | ShaderChunks, id: number): string {
  if (Array.isArray(shaders)) {
    return at(shaders, id);
  }
  return at(shaders.shaders, id)
    .map((chunk) => at(shaders.chunks, chunk))
    .join('');
}

function memo<T>(create: (id: number) => T): (id: number) => T {
  const cache: T[] = [];
  return (id) => (cache[id] ??= create(id));
}

/** Objects shared by every root a precompiled result is attached to */
interface Shared {
  layouts: PrunedLayout[];
  vertexLayouts: PrunedVertexLayout[];
}

/** The tables with every codec ready to read and write */
type RuntimeTables = Omit<Tables, 'codecs'> & { readonly codecs: Codec[] };

function createContext(tables: RuntimeTables, shared: Shared, root: PrunedRoot): AttachContext {
  const device = root.device;

  const buffer = memo((id) => {
    const art = at(tables.buffers, id);
    const codec: Codec =
      art.codec !== undefined ? at(tables.codecs, art.codec) : { size: art.size, align: 4 };
    return new PrunedBuffer(
      root,
      { ...codec, size: art.size },
      art.bytes !== undefined ? decodeBase64(art.bytes) : undefined,
      art.usage,
    );
  });

  const sampler = memo((id) => device.createSampler(tables.samplers[id]));

  const texture = memo((id) => {
    const { usage, size, ...props } = at(tables.textures ?? [], id);
    return new PrunedTexture(root, { ...props, size: size as number[] } as never, usage);
  });

  const textureView = memo((id) => {
    const art = at(tables.textureViews ?? [], id);
    return new PrunedTextureView(texture(art.texture), art.descriptor);
  });

  const toResource = (ref: ResourceRef): GPUBindingResource =>
    'sampler' in ref
      ? sampler(ref.sampler)
      : 'textureView' in ref
        ? textureView(ref.textureView).unwrap()
        : { ...ref, buffer: buffer(ref.buffer).unwrap() };

  const bindGroup = memo((id) => {
    const art = at(tables.bindGroups, id);
    return new PrunedBindGroup(root, at(shared.layouts, art.layout), () =>
      art.entries.flatMap((ref, binding) => (ref ? [{ binding, resource: toResource(ref) }] : [])),
    );
  });

  const shaderModule = memo((id) =>
    device.createShaderModule({ code: shaderCode(tables.shaders, id) }),
  );

  const host: PipelineHost = {
    root,
    shaderModule,
    layoutObject: (id) => at(shared.layouts, id),
    bindGroup,
    buffer,
    vertexLayout: (id) => at(shared.vertexLayouts, id),
  };

  // GPU pipelines, shared by the ones that differ only in what's bound to them
  const computeCache = memo((_id): PipelineCache<GPUComputePipeline> => ({}));
  const renderCache = memo((_id): PipelineCache<GPURenderPipeline> => ({}));
  const compute = memo((id) => {
    const art = at(tables.computePipelines, id);
    return new PrunedComputePipeline(host, art, undefined, computeCache(art.base ?? id));
  });

  return {
    root,
    codec: (id) => at(tables.codecs, id),
    schema: (id, make) => callableSchema(at(tables.codecs, id), make),
    make: construct,
    makeArray: constructArray,
    vector,
    texture,
    textureView,
    arrayOf: (id) => {
      const codec = at(tables.codecs, id) as Partial<RuntimeArrayCodec>;
      if (!codec.ofLength) {
        throw new Error(
          `[@typegpu/prune] Precompiled codec #${id} is not of a runtime-sized array.`,
        );
      }
      return codec.ofLength;
    },
    buffer,
    sampler,
    layout: (id) => host.layoutObject(id),
    bindGroup,
    vertexLayout: (id) => host.vertexLayout(id),
    compute,
    guarded: memo((id) => {
      const art = at(tables.guardedPipelines, id);
      return new PrunedGuardedComputePipeline(
        compute(art.pipeline),
        buffer(art.sizeBuffer),
        art.workgroupSize,
      );
    }),
    render: memo((id) => {
      const art = at(tables.renderPipelines, id);
      return new PrunedRenderPipeline(host, art, undefined, renderCache(art.base ?? id));
    }),
  };
}

/**
 * What a `precompile()` call is replaced with in a pruned build.
 * Returns a factory that rebuilds the arrow's result on top of a root.
 *
 * @internal Emitted by the build plugin, not meant to be called by hand.
 */
export function __tgpuPruneAttach<T>(
  emitted: Tables,
  build: (ctx: AttachContext) => T,
  isAsync: boolean,
): (root: PrunedRoot) => unknown {
  const tables: RuntimeTables = { ...emitted, codecs: emitted.codecs.map(hydrateCodec) };
  const shared: Shared = {
    layouts: tables.layouts.map((layout) => new PrunedLayout(layout.keys, layout.entries)),
    vertexLayouts: tables.vertexLayouts.map(
      (layout) => new PrunedVertexLayout(layout.arrayStride, layout.stepMode),
    ),
  };
  const results = new WeakMap<PrunedRoot, T>();

  return (root) => {
    let result = results.get(root);
    if (result === undefined) {
      result = build(createContext(tables, shared, root));
      results.set(root, result);
    }
    return isAsync ? Promise.resolve(result) : result;
  };
}
