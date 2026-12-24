import {
  isWgslStorageTexture,
  textureDescriptorToSchema,
  type TextureSchemaForDescriptor,
  type WgslStorageTexture,
  type WgslTexture,
  type WgslTextureProps,
} from '../../data/texture.ts';
import { inCodegenMode } from '../../execMode.ts';
import type { StorageFlag } from '../../extension.ts';
import { type ResolvedSnippet, snip } from '../../data/snippet.ts';
import type { F32 } from '../../data/wgslTypes.ts';
import type { TgpuNamable } from '../../shared/meta.ts';
import { getName, setName } from '../../shared/meta.ts';
import type { Infer, ValidateTextureViewSchema } from '../../shared/repr.ts';
import {
  getTextureFormatInfo,
  type TextureFormatInfo,
  type TextureFormats,
  type ViewDimensionToDimension,
} from './textureFormats.ts';
import type { TgpuDeviceOwningSoul, TgpuSoul } from '../../shared/soul.ts';
import {
  $gpuValueOf,
  $internal,
  $ownSnippet,
  $comptimeValueOf,
  $repr,
  $resolve,
  $soul,
} from '../../shared/symbols.ts';
import type { Default, TypedArray, UnionToIntersection } from '../../shared/utilityTypes.ts';
import type { LayoutMembership } from '../../tgpuBindGroupLayout.ts';
import { type ResolutionCtx, runtimeOnly, type SelfResolvable } from '../../types.ts';
import type { TgpuCommandEncoder } from '../commandEncoder/commandEncoder.ts';
import { isTgpuCommandEncoder } from '../pipeline/typeGuards.ts';
import type { ExperimentalTgpuRoot } from '../root/rootTypes.ts';
import { valueProxyHandler } from '../valueProxyUtils.ts';
import type { TextureProps } from './textureProps.ts';
import type {
  AllowedUsages,
  LiteralToExtensionMap,
  RenderFlag,
  SampledFlag,
} from './usageExtension.ts';
import { clearTextureWithColor, generateTextureMipmaps, writeImages } from './textureUtils.ts';
import {
  getTextureCopyLayout,
  mipLevelSize,
  origin3d,
  resolveImageWrite,
  type TextureBlobWriteOptions,
  type TextureCopyOptions,
  type TextureRawWriteOptions,
  type TextureWriteOptions,
  writeRegionSize,
} from './textureWrite.ts';
import { DEV } from '../../shared/env.ts';
import { logger } from '../../tgpuLogger.ts';
import { GpuOnlyAccessError } from '../../errors.ts';
import { throwGpuOnlyAccess } from '../comptimeAccess.ts';

export type TextureInternals = {
  root: ExperimentalTgpuRoot;
  materialize(): GPUTexture;
};

export type TextureUsageLiteral = 'sampled' | 'storage' | 'render' | 'transient';

export interface TgpuTextureSoul<
  TProps extends TextureProps = TextureProps,
> extends TgpuDeviceOwningSoul<'texture', GPUTexture> {
  readonly props: TProps;
  flags: GPUTextureUsageFlags;
  flagsOverridden: boolean;
  readonly usages: TextureUsageLiteral[];
}

export interface TgpuTextureViewSoul<
  T extends WgslTexture | WgslStorageTexture | 'render' =
    | WgslTexture
    | WgslStorageTexture
    | 'render',
> extends TgpuSoul<'texture-view'> {
  readonly texture: TgpuTexture;
  readonly schema: T;
  readonly descriptor:
    | (TgpuTextureViewDescriptor & {
        sampleType?: T extends WgslTexture ? 'float' | 'unfilterable-float' : never;
      })
    | undefined;
  raw?: GPUTextureView | undefined;
}

type TextureViewInternals = {
  readonly unwrap: (() => GPUTextureView) | undefined;
  readonly format?: GPUTextureFormat | undefined;
  readonly aspect?: GPUTextureAspect | undefined;
};

// Public API

export type {
  TextureBlobWriteOptions,
  TextureChannel,
  TextureCopyOptions,
  TextureRawWriteOptions,
  TextureWriteFit,
  TextureWriteOptions,
} from './textureWrite.ts';

type TgpuTextureViewDescriptor = {
  /**
   * Which {@link GPUTextureAspect | aspect(s)} of the texture are accessible to the texture view.
   */
  aspect?: GPUTextureAspect;
  /**
   * The first (most detailed) mipmap level accessible to the texture view.
   */
  baseMipLevel?: GPUIntegerCoordinate;
  /**
   * How many mipmap levels, starting with {@link GPUTextureViewDescriptor#baseMipLevel}, are accessible to
   * the texture view.
   */
  mipLevelCount?: GPUIntegerCoordinate;
  /**
   * The index of the first array layer accessible to the texture view.
   */
  baseArrayLayer?: GPUIntegerCoordinate;
  /**
   * How many array layers, starting with {@link GPUTextureViewDescriptor#baseArrayLayer}, are accessible
   * to the texture view.
   */
  arrayLayerCount?: GPUIntegerCoordinate;
  /**
   * The format of the texture view. Must be either the {@link GPUTextureDescriptor#format} of the
   * texture or one of the {@link GPUTextureDescriptor#viewFormats} specified during its creation.
   */
  format?: GPUTextureFormat;
};

type DefaultViewSchema<T extends Partial<TextureProps>> = TextureSchemaForDescriptor<{
  dimension: Default<T['dimension'], '2d'>;
  sampleType: T['format'] extends keyof TextureFormats
    ? TextureFormats[T['format']]['channelType']
    : TextureFormats[keyof TextureFormats]['channelType'];
  multisampled: Default<T['sampleCount'], 1> extends 1 ? false : true;
}>;

type BaseDimension<T extends string> = T extends keyof ViewDimensionToDimension
  ? ViewDimensionToDimension[T]
  : never;

type OptionalDimension<T extends string> = T extends '2d' | '2d-array' | 'cube' | 'cube-array'
  ? { dimension?: BaseDimension<T> }
  : { dimension: BaseDimension<T> };

type MultisampledProps<T extends WgslTexture> = T['multisampled'] extends true
  ? OptionalDimension<T['dimension']> & { sampleCount: 4 }
  : OptionalDimension<T['dimension']> & { sampleCount?: 1 };

export type PropsForSchema<T extends WgslTexture | WgslStorageTexture> = T extends WgslTexture
  ? {
      size: readonly number[];
      format: GPUTextureFormat;
    } & MultisampledProps<T>
  : T extends WgslStorageTexture
    ? {
        size: readonly number[];
        format: T['format'];
      } & OptionalDimension<T['dimension']>
    : never;

function aspectFormat(
  format: GPUTextureFormat,
  aspect: GPUTextureAspect | undefined,
): GPUTextureFormat {
  if (aspect === 'stencil-only' && format.includes('stencil8')) {
    return 'stencil8';
  }
  if (aspect === 'depth-only' && format === 'depth24plus-stencil8') {
    return 'depth24plus';
  }
  if (aspect === 'depth-only' && format === 'depth32float-stencil8') {
    return 'depth32float';
  }
  return format;
}

function getDescriptorForProps<T extends TextureProps>(props: T): WgslTextureProps {
  return {
    dimension: (props.dimension ?? '2d') as Default<T['dimension'], '2d'>,
    sampleType: getTextureFormatInfo(props.format).channelType,
    multisampled: !((props.sampleCount ?? 1) === 1) as Default<T['sampleCount'], 1> extends 1
      ? false
      : true,
  };
}

type CopyCompatibleTexture<T extends TextureProps> = TgpuTexture<{
  size: T['size'];
  format: T['format'];
  sampleCount?: T['sampleCount'];
}>;

type FormatCompatibleTexture<T extends TextureProps> = TgpuTexture<{
  size: readonly number[];
  format: T['format'];
  dimension?: TextureProps['dimension'];
  sampleCount?: T['sampleCount'];
}>;

// oxlint-disable-next-line typescript/no-explicit-any -- we can't tame the validation otherwise
export interface TgpuTexture<TProps extends TextureProps = any> extends TgpuNamable {
  readonly [$internal]: TextureInternals;
  readonly [$soul]: TgpuTextureSoul<TProps>;
  readonly resourceType: 'texture';
  readonly props: TProps; // <- storing to be able to differentiate structurally between different textures.
  readonly destroyed: boolean;

  // Extensions
  readonly usableAsStorage: boolean;
  readonly usableAsSampled: boolean;
  readonly usableAsRender: boolean;

  $usage<T extends AllowedUsages<TProps>[]>(
    ...usages: T
  ): this & UnionToIntersection<LiteralToExtensionMap[T[number]]>;
  $overrideFlags(flags: GPUTextureUsageFlags): this & StorageFlag & SampledFlag & RenderFlag;

  createView(
    ...args: this['usableAsSampled'] extends true
      ? []
      : [ValidateTextureViewSchema<this, WgslTexture>]
  ): TgpuTextureView<DefaultViewSchema<TProps>>;
  createView(schema: 'render', viewDescriptor?: TgpuTextureViewDescriptor): TgpuTextureRenderView;
  createView<T extends WgslTexture>(
    schema: ValidateTextureViewSchema<this, T>,
    viewDescriptor?: TgpuTextureViewDescriptor & {
      sampleType?: T['sampleType'] extends F32 ? 'float' | 'unfilterable-float' : never;
    },
  ): TgpuTextureView<T>;
  createView<T extends WgslStorageTexture>(
    schema: ValidateTextureViewSchema<this, T>,
    viewDescriptor?: TgpuTextureViewDescriptor,
  ): TgpuTextureView<T>;

  /** Clears the texture to zeros */
  clear(mipLevel?: number | 'all'): void;
  /** Clears the texture to `color`. Requires the `'render'` usage flag */
  clear(color: readonly [number, number, number, number], mipLevel?: number | 'all'): void;
  /**
   * Generates mip levels from `baseMipLevel` by successive downsampling. Requires the `'render'` and `'sampled'` usage flags
   *
   * @param encoder If provided, the blits are recorded into it instead of being submitted immediately
   */
  generateMipmaps(baseMipLevel?: number, mipLevels?: number, encoder?: TgpuCommandEncoder): void;
  /** Writes image sources to the texture, one per array layer. Requires the `'render'` usage flag */
  write(
    source: GPUCopyExternalImageSource | GPUCopyExternalImageSource[],
    options?: TextureWriteOptions,
  ): void;
  /** Writes raw texel data to the texture */
  write(
    source: ArrayBuffer | TypedArray | DataView,
    options?: number | TextureRawWriteOptions,
  ): void;
  /** Decodes an image blob and writes it to the texture. Requires the `'render'` usage flag */
  writeAsync(source: Blob, options?: TextureBlobWriteOptions): Promise<void>;
  // TODO: support copies from GPUBuffers and TgpuBuffers
  /**
   * Copies the contents of a texture with a matching size and format
   *
   * @param encoder If provided, the copy is recorded into it instead of being submitted immediately
   */
  copyFrom<T extends CopyCompatibleTexture<TProps>>(source: T, encoder?: TgpuCommandEncoder): void;
  /**
   * Copies a region between textures of the same format
   *
   * @param encoder If provided, the copy is recorded into it instead of being submitted immediately
   */
  copyFrom<T extends FormatCompatibleTexture<TProps>>(
    source: T,
    options: TextureCopyOptions,
    encoder?: TgpuCommandEncoder,
  ): void;

  destroy(): void;
}

export interface TgpuTextureView<
  TSchema extends WgslStorageTexture | WgslTexture = WgslStorageTexture | WgslTexture,
> extends TgpuNamable {
  readonly [$internal]: TextureViewInternals;
  readonly resourceType: 'texture-view';
  readonly schema: TSchema;
  readonly size?: number[] | undefined;

  readonly [$gpuValueOf]: Infer<TSchema>;
  $: Infer<TSchema>;

  toString(): string;
}

export interface TgpuTextureRenderView {
  readonly [$internal]: TextureViewInternals;
  readonly resourceType: 'texture-view';
  readonly descriptor: TgpuTextureViewDescriptor;
}

export function INTERNAL_createTexture(
  props: TextureProps,
  root: ExperimentalTgpuRoot,
  rawTexture?: GPUTexture,
): TgpuTexture<TextureProps> {
  return new TgpuTextureImpl(props, root, rawTexture);
}

export function INTERNAL_restoreTextureView(
  soul: TgpuTextureViewSoul,
): TgpuTextureView | TgpuTextureRenderView {
  const { schema } = soul;
  const descriptor: TgpuTextureViewDescriptor | undefined = soul.descriptor;
  return schema === 'render'
    ? new TgpuTextureRenderViewImpl({ ...soul, schema, descriptor })
    : new TgpuFixedTextureViewImpl({ ...soul, schema });
}

export function isTexture(value: unknown): value is TgpuTexture {
  return (value as TgpuTexture)?.resourceType === 'texture' && !!(value as TgpuTexture)[$internal];
}

export function isTextureView(value: unknown): value is TgpuTextureView {
  return (
    (value as TgpuTextureView)?.resourceType === 'texture-view' &&
    !!(value as TgpuTextureView)[$internal]
  );
}

/**
 * Overrides a texture's flags without checking who owns it, so a texture restored from a
 * snapshot over its raw `GPUTexture` keeps the flags it was created with.
 */
export function INTERNAL_overrideTextureFlags(
  // Any texture, typed loosely since the class and its interface types do not overlap
  texture: object,
  flags: GPUTextureUsageFlags,
): void {
  const impl = texture as TgpuTextureImpl<TextureProps>;
  const soul = impl[$soul];
  soul.flags = flags;
  soul.flagsOverridden = true;
  impl.usableAsSampled = true;
  impl.usableAsStorage = true;
  impl.usableAsRender = true;
}

// --------------
// Implementation
// --------------

class TgpuTextureImpl<TProps extends TextureProps> implements TgpuTexture<TProps> {
  readonly [$internal]: TextureInternals;
  readonly [$soul]: TgpuTextureSoul<TProps>;
  readonly resourceType = 'texture';
  usableAsSampled = false;
  usableAsStorage = false;
  usableAsRender = false;

  #formatInfo: TextureFormatInfo;
  #destroyed = false;
  readonly #ownTexture: boolean;

  constructor(props: TProps, root: ExperimentalTgpuRoot, rawTexture?: GPUTexture) {
    this.#ownTexture = rawTexture === undefined;
    this[$soul] = {
      type: 'texture',
      device: root.device,
      props,
      flags: GPUTextureUsage.COPY_DST | GPUTextureUsage.COPY_SRC,
      flagsOverridden: false,
      usages: [],
      raw: rawTexture,
      label: undefined,
    };

    this.#formatInfo = getTextureFormatInfo(props.format as TProps['format']);

    this[$internal] = {
      root,
      materialize: () => {
        if (this.#destroyed) {
          throw new Error('This texture has been destroyed');
        }

        const soul = this[$soul];
        if (!soul.raw) {
          const props = soul.props;
          soul.raw = soul.device.createTexture({
            label: getName(this) ?? '<unnamed>',
            format: props.format,
            // The WebGPU types accept only mutable arrays, which is too loosely typed
            size: props.size as number[],
            usage: soul.flags,
            dimension: props.dimension ?? '2d',
            viewFormats: props.viewFormats ?? [],
            mipLevelCount: props.mipLevelCount ?? 1,
            sampleCount: props.sampleCount ?? 1,
          });
        }

        return soul.raw;
      },
    };
  }

  get props(): TProps {
    return this[$soul].props;
  }

  $name(label: string) {
    setName(this, label);
    return this;
  }

  $usage<T extends TextureUsageLiteral[]>(
    ...usages: T
  ): this & UnionToIntersection<LiteralToExtensionMap[T[number]]> {
    const soul = this[$soul];
    if (soul.flagsOverridden) {
      throw new Error('Cannot call $usage() after $overrideFlags().');
    }

    const hasStorage = usages.includes('storage');
    const hasSampled = usages.includes('sampled');
    const hasRender = usages.includes('render');
    const hasTransient = usages.includes('transient');

    const bindingFlags =
      (hasSampled ? GPUTextureUsage.TEXTURE_BINDING : 0) |
      (hasStorage ? GPUTextureUsage.STORAGE_BINDING : 0);
    const transientFlags = GPUTextureUsage.TRANSIENT_ATTACHMENT | GPUTextureUsage.RENDER_ATTACHMENT;
    const nextFlags =
      soul.flags | bindingFlags | (hasRender ? GPUTextureUsage.RENDER_ATTACHMENT : 0);

    const hasTransientUsage = hasTransient || !!(soul.flags & GPUTextureUsage.TRANSIENT_ATTACHMENT);
    const hasSampledOrStorageUsage = !!(
      nextFlags &
      (GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING)
    );

    if (hasTransientUsage && hasSampledOrStorageUsage) {
      throw new Error("Transient texture usage cannot be combined with 'sampled' or 'storage'.");
    }

    soul.flags = hasTransient ? transientFlags : nextFlags;
    this.usableAsStorage ||= hasStorage;
    this.usableAsSampled ||= hasSampled;
    this.usableAsRender ||= hasRender || hasTransient;
    for (const usage of usages) {
      if (!soul.usages.includes(usage)) {
        soul.usages.push(usage);
      }
    }

    return this as this & UnionToIntersection<LiteralToExtensionMap[T[number]]>;
  }

  $overrideFlags(flags: GPUTextureUsageFlags): this & StorageFlag & SampledFlag & RenderFlag {
    if (!this.#ownTexture) {
      throw new Error('Cannot override flags of a texture that is not managed by TypeGPU.');
    }
    INTERNAL_overrideTextureFlags(this, flags);
    return this as this & StorageFlag & SampledFlag & RenderFlag;
  }

  createView(
    ...args: this['usableAsSampled'] extends true ? [] : [never]
  ): TgpuTextureView<DefaultViewSchema<TProps>>;
  createView(schema: 'render', viewDescriptor?: TgpuTextureViewDescriptor): TgpuTextureRenderView;
  createView<T extends WgslTexture>(
    schema: T,
    viewDescriptor?: TgpuTextureViewDescriptor & {
      sampleType?: T['sampleType'] extends F32 ? 'float' | 'unfilterable-float' : never;
    },
  ): TgpuTextureView<T>;
  createView<T extends WgslStorageTexture>(
    schema: T,
    viewDescriptor?: TgpuTextureViewDescriptor,
  ): TgpuTextureView<T>;
  createView<T extends WgslTexture | WgslStorageTexture>(
    schema?: T | 'render',
    viewDescriptor?: TgpuTextureViewDescriptor & {
      sampleType?: T extends WgslTexture ? 'float' | 'unfilterable-float' : never;
    },
  ): TgpuTextureView<T> | TgpuTextureRenderView {
    const descriptor: TgpuTextureViewDescriptor | undefined = viewDescriptor;
    const soul = { type: 'texture-view' as const, texture: this as TgpuTexture, descriptor };
    if (schema === 'render') {
      return new TgpuTextureRenderViewImpl({ ...soul, schema });
    }

    return new TgpuFixedTextureViewImpl({
      ...soul,
      schema: schema ?? (textureDescriptorToSchema(getDescriptorForProps(this.props)) as T),
    });
  }

  #clearMipLevel(mip = 0) {
    const { extent, dataLayout } = getTextureCopyLayout(
      mipLevelSize(this.props, mip),
      this.#formatInfo,
    );

    if (!dataLayout) {
      throw new Error(
        `Cannot clear texture with format '${this.props.format}': this format has no defined byte layout.`,
      );
    }

    const { bytesPerRow, rowsPerImage, byteSize } = dataLayout;

    this[$soul].device.queue.writeTexture(
      { texture: this[$internal].materialize(), mipLevel: mip },
      new Uint8Array(byteSize),
      { bytesPerRow, rowsPerImage },
      extent,
    );
  }

  clear(mipLevel?: number | 'all'): void;
  clear(color: readonly [number, number, number, number], mipLevel?: number | 'all'): void;
  clear(
    colorOrMipLevel: number | 'all' | readonly [number, number, number, number] = 'all',
    mipLevel: number | 'all' = 'all',
  ) {
    const mipLevels = (level: number | 'all') =>
      level === 'all' ? [...Array(this.props.mipLevelCount ?? 1).keys()] : [level];

    if (typeof colorOrMipLevel !== 'object') {
      for (const mip of mipLevels(colorOrMipLevel)) {
        this.#clearMipLevel(mip);
      }
      return;
    }

    if (!this.usableAsRender) {
      throw new Error(
        "texture.clear(color) requires 'render' usage. Add it via the $usage('render') method.",
      );
    }
    clearTextureWithColor(
      this[$soul].device,
      this[$internal].materialize(),
      colorOrMipLevel,
      mipLevels(mipLevel),
    );
  }

  generateMipmaps(baseMipLevel = 0, mipLevels?: number, encoder?: TgpuCommandEncoder) {
    if (!this.usableAsRender) {
      throw new Error(
        "generateMipmaps called without specifying 'render' usage. Add it via the $usage('render') method.",
      );
    }

    const actualMipLevels = mipLevels ?? (this.props.mipLevelCount ?? 1) - baseMipLevel;

    if (actualMipLevels <= 1) {
      if (DEV) {
        logger.warn(
          'suspicious',
          `generateMipmaps is a no-op: would generate ${actualMipLevels} mip levels (base: ${baseMipLevel}, total: ${
            this.props.mipLevelCount ?? 1
          })`,
        );
      }
      return;
    }

    if (baseMipLevel >= (this.props.mipLevelCount ?? 1)) {
      throw new Error(
        `Base mip level ${baseMipLevel} is out of range. Texture has ${
          this.props.mipLevelCount ?? 1
        } mip levels.`,
      );
    }

    generateTextureMipmaps(
      this[$soul].device,
      this[$internal].materialize(),
      baseMipLevel,
      actualMipLevels,
      encoder?.[$internal].rawEncoder,
    );
  }

  write(
    source: GPUCopyExternalImageSource | GPUCopyExternalImageSource[],
    options?: TextureWriteOptions,
  ): void;
  write(
    source: ArrayBuffer | TypedArray | DataView,
    options?: number | TextureRawWriteOptions,
  ): void;
  write(
    source:
      | GPUCopyExternalImageSource
      | GPUCopyExternalImageSource[]
      | ArrayBuffer
      | TypedArray
      | DataView,
    options: TextureWriteOptions | TextureRawWriteOptions | number = {},
  ) {
    if (source instanceof ArrayBuffer || ArrayBuffer.isView(source)) {
      this.#writeBufferData(source, typeof options === 'number' ? { mipLevel: options } : options);
      return;
    }

    if (!this.usableAsRender) {
      throw new Error(
        "texture.write(...) with image sources requires 'render' usage. Add it via the $usage('render') method.",
      );
    }

    const imageOptions = options as TextureWriteOptions;
    const sources = Array.isArray(source) ? source : [source];
    const baseLayer = imageOptions.origin?.[2] ?? 0;
    const layerCount = mipLevelSize(this.props, imageOptions.mipLevel ?? 0)[2];

    if (DEV && baseLayer + sources.length > layerCount) {
      logger.warn(
        'suspicious',
        `Too many image sources provided. Texture has ${layerCount} layers, got ${sources.length} sources starting at layer ${baseLayer}. Extra sources will be ignored.`,
      );
    }

    writeImages(
      this[$soul].device,
      this[$internal].materialize(),
      sources
        .slice(0, layerCount - baseLayer)
        .map((image, i) => resolveImageWrite(this.props, image, imageOptions, baseLayer + i)),
    );
  }

  async writeAsync(source: Blob, options: TextureBlobWriteOptions = {}): Promise<void> {
    const [resizeWidth, resizeHeight] = writeRegionSize(this.props, options);
    const bitmap = await createImageBitmap(
      source,
      options.fit === 'stretch'
        ? {
            resizeWidth,
            resizeHeight,
            resizeQuality: options.filter === 'nearest' ? 'pixelated' : 'high',
          }
        : undefined,
    );

    try {
      this.write(bitmap, options);
    } finally {
      bitmap.close();
    }
  }

  #writeBufferData(source: ArrayBuffer | TypedArray | DataView, options: TextureRawWriteOptions) {
    const mipLevel = options.mipLevel ?? 0;
    const [mipWidth, mipHeight, mipDepth] = mipLevelSize(this.props, mipLevel);
    const origin = origin3d(options.origin);
    const width = options.size?.[0] ?? mipWidth - origin.x;
    const height = options.size?.[1] ?? mipHeight - origin.y;
    const depth = options.size?.[2] ?? mipDepth - origin.z;
    const { extent, dataLayout } = getTextureCopyLayout([width, height, depth], this.#formatInfo);

    if (!dataLayout) {
      throw new Error(
        `Cannot write raw data to texture with format '${this.props.format}': this format has no defined byte layout.`,
      );
    }

    const [blockWidth, blockHeight] = this.#formatInfo.blockDimensions;
    if (
      (options.size?.[0] !== undefined && width % blockWidth !== 0) ||
      (options.size?.[1] !== undefined && height % blockHeight !== 0)
    ) {
      throw new Error(
        `Write size ${width}x${height} is not a multiple of the ${blockWidth}x${blockHeight} block size of format '${this.props.format}'.`,
      );
    }

    const { bytesPerRow, rowsPerImage, byteSize: expectedSize } = dataLayout;

    if (source.byteLength !== expectedSize) {
      throw new Error(
        `Buffer size mismatch. Expected ${expectedSize} bytes for mip level ${mipLevel}, got ${source.byteLength} bytes.`,
      );
    }

    this[$soul].device.queue.writeTexture(
      {
        texture: this[$internal].materialize(),
        mipLevel,
        origin,
      },
      source as GPUAllowSharedBufferSource,
      {
        bytesPerRow,
        rowsPerImage,
      },
      [options.size?.[0] ?? extent[0], options.size?.[1] ?? extent[1], depth],
    );
  }

  copyFrom(
    source: FormatCompatibleTexture<TProps>,
    optionsOrEncoder?: TextureCopyOptions | TgpuCommandEncoder,
    maybeEncoder?: TgpuCommandEncoder,
  ) {
    const [options, encoder] = isTgpuCommandEncoder(optionsOrEncoder)
      ? [undefined, optionsOrEncoder]
      : [optionsOrEncoder, maybeEncoder];

    if (source.props.format !== this.props.format) {
      throw new Error(
        `Texture format mismatch. Source texture has format ${source.props.format}, target texture has format ${this.props.format}`,
      );
    }
    if (
      !options &&
      (source.props.size[0] !== this.props.size[0] ||
        (source.props.size[1] ?? 1) !== (this.props.size[1] ?? 1) ||
        (source.props.size[2] ?? 1) !== (this.props.size[2] ?? 1))
    ) {
      throw new Error(
        `Texture size mismatch. Source texture has size ${source.props.size.join(
          'x',
        )}, target texture has size ${this.props.size.join('x')}. Pass copy options to copy a region.`,
      );
    }

    const sourceMipLevel = options?.sourceMipLevel ?? 0;
    const sourceOrigin = origin3d(options?.sourceOrigin);
    const { extent } = getTextureCopyLayout(
      mipLevelSize(source.props, sourceMipLevel),
      this.#formatInfo,
    );

    const rawEncoder = encoder?.[$internal].rawEncoder ?? this[$soul].device.createCommandEncoder();
    rawEncoder.copyTextureToTexture(
      { texture: source[$internal].materialize(), mipLevel: sourceMipLevel, origin: sourceOrigin },
      {
        texture: this[$internal].materialize(),
        mipLevel: options?.mipLevel ?? 0,
        origin: origin3d(options?.origin),
      },
      [
        options?.size?.[0] ?? extent[0] - sourceOrigin.x,
        options?.size?.[1] ?? extent[1] - sourceOrigin.y,
        options?.size?.[2] ?? extent[2] - sourceOrigin.z,
      ],
    );
    if (!encoder) {
      this[$soul].device.queue.submit([rawEncoder.finish()]);
    }
  }

  toString(): string {
    return `${this.resourceType}:${getName(this) ?? '<unnamed>'}`;
  }

  get destroyed() {
    return this.#destroyed;
  }

  destroy() {
    if (this.#destroyed) {
      return;
    }
    this.#destroyed = true;
    if (this.#ownTexture) {
      this[$soul].raw?.destroy();
    }
  }
}

class TgpuFixedTextureViewImpl<T extends WgslTexture | WgslStorageTexture>
  implements TgpuTextureView<T>, SelfResolvable, TgpuNamable
{
  /** Type-token, not available at runtime */
  declare readonly [$repr]: Infer<T>;
  readonly [$internal]: TextureViewInternals;
  readonly [$soul]: TgpuTextureViewSoul<T>;
  readonly resourceType = 'texture-view' as const;

  constructor(soul: TgpuTextureViewSoul<T>) {
    this[$soul] = { ...soul };
    const { texture, schema, descriptor } = soul;
    const format =
      descriptor?.format ??
      (isWgslStorageTexture(schema)
        ? schema.format
        : aspectFormat(texture.props.format, descriptor?.aspect));

    this[$internal] = {
      unwrap: () => {
        const soul = this[$soul];
        if (!soul.raw) {
          soul.raw = soul.texture[$internal].materialize().createView({
            ...soul.descriptor,
            label: getName(this) ?? '<unnamed>',
            format,
            dimension: soul.schema.dimension,
          });
        }
        return soul.raw;
      },
      format,
      aspect: descriptor?.aspect,
    };
  }

  get schema(): T {
    return this[$soul].schema;
  }

  $name(label: string) {
    setName(this, label);
    if (this[$soul].raw) {
      this[$soul].raw.label = label;
    }
    return this;
  }

  // Created once, since shader code can access a view many times
  #valueProxy: Infer<T> | undefined;

  get [$gpuValueOf](): Infer<T> {
    if (this.#valueProxy) {
      return this.#valueProxy;
    }
    const schema = this.schema;
    this.#valueProxy = new Proxy(
      {
        [$internal]: true,
        get [$ownSnippet]() {
          return snip(this, schema, /* origin */ 'handle', false);
        },
        [$comptimeValueOf]: runtimeOnly,
        [$resolve]: (ctx) => ctx.resolve(this),
        toString: () => `${this.toString()}.$`,
      },
      valueProxyHandler,
    ) as unknown as Infer<T>;
    return this.#valueProxy;
  }

  get $(): Infer<T> {
    if (inCodegenMode()) {
      return this[$gpuValueOf];
    }

    throwGpuOnlyAccess(
      this,
      () =>
        new GpuOnlyAccessError(
          'Direct access to texture view values is possible only as part of a compute dispatch or draw call. Try .read() or .write() instead',
        ),
    );
  }

  get size(): number[] {
    return this[$soul].texture.props.size;
  }

  toString() {
    return `textureView:${getName(this) ?? '<unnamed>'}`;
  }

  [$resolve](ctx: ResolutionCtx): ResolvedSnippet {
    const id = ctx.makeUniqueIdentifier(getName(this), 'global');
    const { group, binding } = ctx.allocateFixedEntry(
      isWgslStorageTexture(this.schema)
        ? {
            storageTexture: this.schema,
          }
        : {
            texture: this.schema,
            sampleType: this[$soul].descriptor?.sampleType ?? this.schema.bindingSampleType[0],
          },
      this,
    );

    return ctx.gen.declareGlobalVar({
      group,
      binding,
      id,
      dataType: this.schema,
      scope: 'handle',
      init: undefined,
    });
  }
}

export class TgpuLaidOutTextureViewImpl<T extends WgslTexture | WgslStorageTexture>
  implements TgpuTextureView<T>, SelfResolvable
{
  /** Type-token, not available at runtime */
  declare readonly [$repr]: Infer<T>;
  readonly [$internal] = { unwrap: undefined };
  readonly resourceType = 'texture-view' as const;
  readonly #membership: LayoutMembership;
  readonly schema: T;

  constructor(schema: T, membership: LayoutMembership) {
    this.schema = schema;
    this.#membership = membership;
    setName(this, membership.key);
  }

  toString() {
    return `textureView:${getName(this) ?? '<unnamed>'}`;
  }

  [$resolve](ctx: ResolutionCtx): ResolvedSnippet {
    const id = ctx.makeUniqueIdentifier(getName(this), 'global');
    const group = ctx.allocateLayoutEntry(this.#membership.layout);

    return ctx.gen.declareGlobalVar({
      group,
      binding: this.#membership.idx,
      id,
      dataType: this.schema,
      scope: 'handle',
      init: undefined,
    });
  }

  // Created once, since shader code can access a view many times
  #valueProxy: Infer<T> | undefined;

  get [$gpuValueOf](): Infer<T> {
    if (this.#valueProxy) {
      return this.#valueProxy;
    }
    const schema = this.schema;
    this.#valueProxy = new Proxy(
      {
        [$internal]: true,
        get [$ownSnippet]() {
          return snip(this, schema, /* origin */ 'handle', false);
        },
        [$comptimeValueOf]: runtimeOnly,
        [$resolve]: (ctx) => ctx.resolve(this),
        toString: () => `${this.toString()}.$`,
      },
      valueProxyHandler,
    ) as unknown as Infer<T>;
    return this.#valueProxy;
  }

  get $(): Infer<T> {
    if (inCodegenMode()) {
      return this[$gpuValueOf];
    }

    throwGpuOnlyAccess(
      this,
      () =>
        new GpuOnlyAccessError(
          `Accessed view '${
            getName(this) ?? '<unnamed>'
          }' outside of codegen mode. Direct access to texture views values is possible only as part of a compute dispatch or draw call. Try .read() or .write() instead`,
        ),
    );
  }

  $name(label: string): this {
    setName(this, label);
    return this;
  }
}

export class TgpuTextureRenderViewImpl implements TgpuTextureRenderView {
  readonly [$internal]: TextureViewInternals;
  readonly [$soul]: TgpuTextureViewSoul<'render'>;
  readonly resourceType = 'texture-view' as const;

  constructor(soul: TgpuTextureViewSoul<'render'>) {
    this[$soul] = { ...soul };
    const { texture, descriptor } = soul;
    this[$internal] = {
      unwrap: () => {
        const soul = this[$soul];
        if (!soul.raw) {
          soul.raw = soul.texture[$internal].materialize().createView({
            label: getName(this) ?? '<unnamed>',
            ...soul.descriptor,
          });
        }
        return soul.raw;
      },
      format: descriptor?.format ?? aspectFormat(texture.props.format, descriptor?.aspect),
      aspect: descriptor?.aspect,
    };
  }

  get descriptor(): TgpuTextureViewDescriptor {
    return this[$soul].descriptor ?? {};
  }
}
