import type { TgpuMutable } from '../../core/buffer/bufferBinding.ts';
import type { Snippet } from '../../data/snippet.ts';
import type { AnyWgslData, Atomic, U32, WgslArray, WgslStruct } from '../../data/wgslTypes.ts';
import type { ResolutionCtx } from '../../types.ts';
import type { supportedLogOps } from '../jsPolyfills.ts';

export type SupportedLogOp = ReturnType<typeof supportedLogOps>[number];

/**
 * Options for configuring GPU log generation.
 */
export interface LogGeneratorOptions {
  /**
   * The maximum number of logs that appear during a single draw/dispatch call.
   * If this number is exceeded, a warning containing the total number of calls is logged and further logs are dropped.
   * Draws and dispatches recorded into a shared command encoder count against a single limit for the whole submission.
   * @default 64
   */
  logCountLimit?: number;
  /**
   * The total number of bytes reserved for each log call.
   * If this number is exceeded, an exception is thrown during resolution.
   * @default 252
   */
  logSizeLimit?: number;
  /**
   * The prefix attached to each log call.
   * @default ' GPU '
   */
  messagePrefix?: string;
}

export type SerializedLogCallData = WgslStruct<{
  id: U32;
  serializedData: WgslArray<U32>;
}>;

export interface LogMeta {
  op: SupportedLogOp;
  argTypes: (string | AnyWgslData)[];
}

/**
 * The resources required for logging via console.log within TypeGPU functions.
 *
 * @property indexBuffer - A buffer used for indexing log entries. Needs to be cleared after each dispatch/draw.
 * @property dataBuffer - A buffer containing an array of serialized log call data.
 * @property options - The configuration options for the LogGenerator.
 * @property logIdToMeta - A mapping from log identifiers to an object containing the corresponding log op and argument types.
 */
export interface LogResources {
  indexBuffer: TgpuMutable<Atomic<U32>>;
  dataBuffer: TgpuMutable<WgslArray<SerializedLogCallData>>;
  options: Required<LogGeneratorOptions>;
  logIdToMeta: Map<number, LogMeta>;
}

/**
 * A `console.log` reached by generation, reported through a probe (`logUseProbe`) so that it's
 * replayed when a cached item is reused.
 */
export interface LogUse {
  /** Cached code that logs can only be reused by resolutions that log the same way */
  readonly generator: LogGenerator;
  /** Undefined when the log was replaced with a placeholder */
  readonly id?: number | undefined;
  readonly meta?: LogMeta | undefined;
  /** The declaration that writes the log, so that a module can tell which logs it contains */
  readonly decl?: object | undefined;
}

export interface LogGenerator {
  generateLog(ctx: ResolutionCtx, op: SupportedLogOp, args: readonly Snippet[]): Snippet;
  /** What's needed to decode the given logs, `undefined` if none of them write anything */
  resourcesFor(uses: Iterable<LogUse>): LogResources | undefined;
}
