import { version } from 'typegpu/package.json';
import { DEV } from './env.ts';
import type { TgpuSoul } from './soul.ts';
import { $getNameForward, $soul, isMarkedInternal } from './symbols.ts';
import { normalizeMetadata, type Metadata, type RawMetadata } from './normalizeMetadata.ts';

// --- globalExt ---
/** What `runtime()` and `runtime.staged()` leave on a function for `@typegpu/prune` */
export interface RuntimeMark {
  /** Given to `runtime()`, not just instrumented since a runtime function may call it */
  explicit: boolean;
  /** Given to `runtime.staged()` */
  staged?: boolean | undefined;
  /** Types of the buffers it's given, as `runtime.staged()` was told */
  buffers?: readonly unknown[] | undefined;
}

/**
 * Don't use or you WILL get fired from your job.
 *
 * The information that this type describes is additional
 * properties that we add onto `globalThis`, used by tools
 * like `unplugin-typegpu` or our test suite.
 *
 * @internal
 */
export type INTERNAL_GlobalExt = typeof globalThis & {
  __TYPEGPU_VERSION__?: string;
  __TYPEGPU_META__?: WeakMap<object, RawMetadata>;
  __TYPEGPU_AUTONAME__?: <T>(exp: T, label: string) => T;
  __TYPEGPU_MEASURE_PERF__?: boolean | undefined;
  __TYPEGPU_PERF_RECORDS__?: Map<string, unknown[]>;
  /** Functions instrumented by `@typegpu/prune`. Only there while it evaluates `precompile()` */
  __TYPEGPU_PRUNE_FUNCTIONS__?: WeakMap<object, RuntimeMark> | undefined;
  /** Functions given to `runtime.init()`, while `precompile()` collects them */
  __TYPEGPU_PRUNE_INIT__?: (() => void)[] | undefined;
};

const globalExt = globalThis as INTERNAL_GlobalExt;
if (globalExt.__TYPEGPU_VERSION__ !== undefined) {
  console.warn(
    `Found duplicate TypeGPU version. First was ${globalExt.__TYPEGPU_VERSION__}, this one is ${version}. This may cause unexpected behavior.`,
  );
}
globalExt.__TYPEGPU_VERSION__ = version;
globalExt.__TYPEGPU_AUTONAME__ = <T>(exp: T, label: string): T =>
  isNamable(exp) && isMarkedInternal(exp) && !getName(exp) ? exp.$name(label) : exp;

// --- NAMING ---
const nameMap = new WeakMap<object, string>();

/**
 * Can be assigned a name. Not to be confused with just having a name.
 * The `$name` function should use `setName` to rename the object itself,
 * even if `$getNameForward` symbol is present.
 */
export interface TgpuNamable {
  $name(label: string): this;
}

export function isNamable(value: unknown): value is TgpuNamable {
  return !!(value as TgpuNamable)?.$name;
}

function isForwarded(value: unknown): value is { [$getNameForward]: unknown } {
  return !!(value as { [$getNameForward]?: unknown })?.[$getNameForward];
}

function soulOf(value: unknown): TgpuSoul | undefined {
  return (value as { [$soul]?: TgpuSoul })?.[$soul];
}

export function getName(definition: unknown): string | undefined {
  if (isForwarded(definition)) {
    return getName(definition[$getNameForward]);
  }
  return (
    nameMap.get(definition as object) ??
    // nameMap is runtime-local, soul labels travel with the resource between runtimes
    soulOf(definition)?.label ??
    globalExt.__TYPEGPU_META__?.get(definition as object)?.name
  );
}

export function setName(definition: object, name: string): void {
  if (isForwarded(definition)) {
    setName(definition[$getNameForward] as object, name);
    return;
  }
  nameMap.set(definition, name);
  const soul = soulOf(definition);
  if (soul) {
    soul.label = name;
  }
}

// --- METADATA ---
const metadataMap = new WeakMap<object, Metadata>();

/**
 * Retrieves normalized (non-raw) function metadata.
 * If `globalExt.__TYPEGPU_META__` contains raw metadata for the function,
 * it is normalized, and then deleted to avoid unnecessary re-normalization.
 */
export function getFunctionMetadata(definition: object): Metadata | undefined {
  // it's fine, if it's not an object, the get will return undefined
  const maybeRawMeta = globalExt.__TYPEGPU_META__?.get(definition);
  if (maybeRawMeta) {
    globalExt.__TYPEGPU_META__?.delete(definition);
    const normalized = normalizeMetadata(maybeRawMeta);
    metadataMap.set(definition, normalized);
    if (maybeRawMeta.name && nameMap.get(definition) === undefined) {
      nameMap.set(definition, maybeRawMeta.name);
    }
  }
  return metadataMap.get(definition);
}

/**
 * AST's are given to functions with a 'use gpu' directive, which this function checks for.
 */
export function hasTinyestMetadata(value: unknown): value is (...args: never[]) => unknown {
  return typeof value === 'function' && !!getFunctionMetadata(value);
}

// --- PERF ---
/**
 * Performance measurements are only enabled in dev & test environments for now
 */
export const PERF =
  (DEV && {
    get enabled() {
      return !!globalExt.__TYPEGPU_MEASURE_PERF__;
    },
    record(name: string, data: unknown) {
      const records = (globalExt.__TYPEGPU_PERF_RECORDS__ ??= new Map());
      let entries = records.get(name);
      if (!entries) {
        entries = [];
        records.set(name, entries);
      }
      entries.push(data);
    },
  }) ||
  undefined;
