import { getName } from '../../shared/meta.ts';
import { resolveModule, type ResolutionResult } from '../../resolutionCtx.ts';
import { $internal, $resolve, $soul } from '../../shared/symbols.ts';
import { isBindGroupLayout } from '../bindGroup/typeGuards.ts';
import { DEV } from '../../shared/env.ts';
import { logger } from '../../tgpuLogger.ts';
import { rawTemplate } from '../../tgsl/gen/raw.ts';
import type { RawDecl } from '../../wgsir/index.ts';
import type { SelfResolvable } from '../../types.ts';
import type { Target } from '../../wgsir/flatten/shared.ts';
import { isBuffer, type ResolvableObject, type Wgsl } from '../../types.ts';
import type { WgslEnableExtension } from '../../wgslExtensions.ts';
import { isBufferBinding } from '../buffer/typeGuards.ts';
import { isPipeline } from '../pipeline/typeGuards.ts';
import type { Configurable, ExperimentalTgpuRoot } from '../root/rootTypes.ts';
import { isComparisonSampler, isSampler } from '../sampler/typeGuards.ts';
import type { TgpuTextureViewSoul } from '../texture/texture.ts';
import { isTexture, isTextureView } from '../texture/typeGuards.ts';

export interface TgpuResolveOptions {
  /**
   * The naming strategy used for generating identifiers for resolved externals and their dependencies.
   *
   * Every call to `tgpu.resolve` is self-contained. To share names and binding numbers between
   * several shaders, link them with `unstable_link` or `unstable_linker` instead.
   *
   * @default 'strict'
   */
  names?: 'strict' | 'random' | undefined;
  /**
   * When set to true, the resulting shaders will be stripped from all unnecessary whitespace.
   *
   * @default false
   */
  unstable_minify?: boolean;
  /**
   * A function to configure the resolution context.
   */
  config?: ((cfg: Configurable) => Configurable) | undefined;
  /**
   * List of WGSL shader extensions to enable.
   */
  enableExtensions?: WgslEnableExtension[] | undefined;
  /**
   * **NOTE: This is an unstable API and may change in the future.**
   *
   * The language to generate, as a flattening target (e.g. GLSL from `@typegpu/gl`).
   * @default wgslTarget
   */
  unstable_target?: Target | undefined;
}

export interface TgpuExtendedResolveOptions extends TgpuResolveOptions {
  /**
   * Map of external names to their resolvable values.
   */
  externals: Record<string, Wgsl | object>;
  /**
   * The code template to use for the resolution. All external names will be replaced with their resolved values.
   * @default ''
   */
  template?: string | undefined;
}

/**
 * Resolves a template with external values. Each external that is used will get resolved to a code string and replaced in the template.
 * Any dependencies of the externals will also be resolved and included in the output.
 * @param options - The options for the resolution.
 *
 * @returns {ResolutionResult}
 *
 * @example
 * ```ts
 * const Gradient = d.struct({ from: d.vec3f, to: d.vec3f });
 *
 * const { code, usedBindGroupLayouts, catchall } = tgpu.resolveWithContext({
 *   template: `
 *     fn getGradientAngle(gradient: Gradient) -> f32 {
 *       return atan(gradient.to.y - gradient.from.y, gradient.to.x - gradient.from.x);
 *     }
 *   `,
 *   externals: {
 *     Gradient,
 *   },
 * });
 *
 * console.log(code);
 * // struct Gradient_0 {
 * //   from: vec3f,
 * //   to: vec3f,
 * // }
 * // fn getGradientAngle(gradient: Gradient_0) -> f32 {
 * //   return atan(gradient.to.y - gradient.from.y, gradient.to.x - gradient.from.x);
 * // }
 * ```
 */
export function resolveWithContext(options: TgpuExtendedResolveOptions): ResolutionResult;
/**
 * Resolves given TypeGPU resources.
 * Any dependencies of the externals will also be resolved and included in the output.
 * @param items - An array of items to resolve.
 * @param options - The options for the resolution.
 *
 * @returns {ResolutionResult}
 *
 * @example
 * ```ts
 * const Gradient = d.struct({
 *   from: d.vec3f,
 *   to: d.vec3f,
 * });
 *
 * const { code, usedBindGroupLayouts, catchall } =
 *   tgpu.resolveWithContext([Gradient]);
 *
 * console.log(code);
 * // struct Gradient_0 {
 * //   from: vec3f,
 * //   to: vec3f,
 * // }
 * ```
 */
export function resolveWithContext(
  items: ResolvableObject[],
  options?: TgpuResolveOptions,
): ResolutionResult;
export function resolveWithContext(
  arg0: TgpuExtendedResolveOptions | ResolvableObject[],
  options?: TgpuResolveOptions,
): ResolutionResult {
  if (Array.isArray(arg0)) {
    return resolveFromArray(arg0, options);
  }
  return resolveFromTemplate(arg0);
}

/**
 * A shorthand for calling `tgpu.resolveWithContext(...).code`.
 *
 * @example
 * ```ts
 * const Gradient = d.struct({ from: d.vec3f, to: d.vec3f });
 *
 * const resolved = tgpu.resolve([Gradient]);
 *
 * console.log(resolved);
 * // struct Gradient_0 {
 * //   from: vec3f,
 * //   to: vec3f,
 * // }
 * ```
 *
 * @example
 * ```ts
 * const Gradient = d.struct({ from: d.vec3f, to: d.vec3f });
 *
 * const code = tgpu.resolve({
 *   template: `
 *     fn getGradientAngle(gradient: Gradient) -> f32 {
 *       return atan(gradient.to.y - gradient.from.y, gradient.to.x - gradient.from.x);
 *     }
 *   `,
 *   externals: {
 *     Gradient,
 *   },
 * });
 *
 * console.log(code);
 * // struct Gradient_0 {
 * //   from: vec3f,
 * //   to: vec3f,
 * // }
 * // fn getGradientAngle(gradient: Gradient_0) -> f32 {
 * //   return atan(gradient.to.y - gradient.from.y, gradient.to.x - gradient.from.x);
 * // }
 * ```
 */
export function resolve(options: TgpuExtendedResolveOptions): string;
export function resolve(items: ResolvableObject[], options?: TgpuResolveOptions): string;
export function resolve(
  arg: TgpuExtendedResolveOptions | ResolvableObject[],
  options?: TgpuResolveOptions,
): string {
  if (Array.isArray(arg)) {
    return resolveWithContext(arg, options).code;
  }
  return resolveWithContext(arg).code;
}

/** Inspect data properties only. An unused getter may be lazy or even throw. */
export function externalValues(externals: Record<string, unknown>): unknown[] {
  return Object.values(Object.getOwnPropertyDescriptors(externals)).flatMap((prop) =>
    prop.value == null ? [] : [prop.value],
  );
}

function resolveFromTemplate(options: TgpuExtendedResolveOptions): ResolutionResult {
  if (DEV && !options.template) {
    logger.warn(
      'deprecated',
      "Calling resolve with an empty template is deprecated and will soon return an empty string. Consider using the 'tgpu.resolve(resolvableArray, options)' API instead.",
    );
  }
  const { externals, template = '', config, enableExtensions, unstable_target: target } = options;
  const root = tryFindRoot(externalValues(externals));
  let tail: RawDecl | undefined;
  const item: SelfResolvable = {
    [$internal]: true,
    [$resolve](ctx) {
      tail = rawTemplate(ctx, template, externals);
      return tail;
    },
    toString: () => '<root>',
  };
  return resolveModule([item], {
    enableExtensions,
    config,
    root,
    target,
    names: options.names ?? root?.nameRegistrySetting,
    minify: options.unstable_minify ?? root?.minify,
    includeDeclaration: (node) => node !== tail,
  });
}

/**
 * `tgpu.resolve` generates a module with a fresh context and flattens it with a fresh state
 * (decision 8): nothing is shared with other resolves.
 */
function resolveFromArray(
  items: ResolvableObject[],
  options?: TgpuResolveOptions,
): ResolutionResult {
  const { unstable_target: target, unstable_minify, config, enableExtensions } = options ?? {};

  const roots: unknown[] = [];
  for (const item of items) {
    if (isBindGroupLayout(item)) {
      roots.push(...Object.values(item[$internal]));
    } else {
      roots.push(item);
    }
  }

  const maybeRoot = tryFindRoot(items);
  return resolveModule(roots, {
    enableExtensions,
    config,
    root: maybeRoot,
    target,
    names: options?.names ?? maybeRoot?.nameRegistrySetting,
    minify: unstable_minify ?? maybeRoot?.minify,
  });
}

/**
 * Attempts to locate a root in a list of items that may hold it.
 * Does not check recursively.
 * Throws an error if multiple roots are found.
 */
export function tryFindRoot(items: unknown[]): ExperimentalTgpuRoot | undefined {
  const buckets: Map<ExperimentalTgpuRoot, Set<unknown>> = new Map();
  for (const item of items) {
    const root = extractRoot(item);
    if (root) {
      const bucket = buckets.get(root) ?? new Set();
      buckets.set(root, bucket);

      bucket.add(item);
    }
  }

  if (buckets.size > 1) {
    if (!DEV)
      throw new Error('Found resources originating from different roots in a single resolve.');
    const bucketsString = [...buckets.values()]
      .map(
        (bucket, i) =>
          `root ${i + 1}: ${[...bucket].map((item) => getName(item) ?? '<unnamed>').join(', ')}`,
      )
      .join('; ');

    throw new Error(
      `Found resources originating from different roots in a single resolve (${bucketsString}).`,
    );
  }
  return [...buckets.keys()][0];
}

function extractRoot(item: unknown): ExperimentalTgpuRoot | undefined {
  if (
    isPipeline(item) ||
    isBuffer(item) ||
    isTexture(item) ||
    isSampler(item) ||
    isComparisonSampler(item)
  ) {
    return item[$internal].root;
  }
  if (isBufferBinding(item)) {
    return extractRoot(item.buffer);
  }
  if (isTextureView(item)) {
    // laid out texture view should never appear here, but still passes this type guard
    return extractRoot((item as { [$soul]?: TgpuTextureViewSoul })?.[$soul]?.texture);
  }
  return undefined;
}
