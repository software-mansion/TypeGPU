import type { TgpuMutable } from '../../core/buffer/bufferBinding.ts';
import type { TgpuRoot } from '../../core/root/rootTypes.ts';
import { loggerSlot, shaderStageSlot } from '../../core/slot/internalSlots.ts';
import { arrayOf } from '../../data/array.ts';
import { atomic } from '../../data/atomic.ts';
import { UnknownData, unptr } from '../../data/dataTypes.ts';
import { u32 } from '../../data/numeric.ts';
import { rsnip, type Snippet } from '../../data/snippet.ts';
import { struct } from '../../data/struct.ts';
import {
  type AnyWgslData,
  type Atomic,
  type U32,
  Void,
  type WgslArray,
} from '../../data/wgslTypes.ts';
import { invariant } from '../../errors.ts';
import type { ResolutionCtx } from '../../internal.ts';
import type { SelfResolvable } from '../../types.ts';
import { $internal, $resolve } from '../../shared/symbols.ts';
import { DEV } from '../../shared/env.ts';
import { logger } from '../../tgpuLogger.ts';
import { convertToCommonType } from '../conversion.ts';
import { concretizeSnippet } from '../generationHelpers.ts';
import { exprOf } from '../irBuilders.ts';
import * as wgsir from '../../wgsir/index.ts';
import { createLoggingFunction } from './serializers.ts';
import {
  type LogGenerator,
  type LogGeneratorOptions,
  type LogMeta,
  type LogResources,
  type SerializedLogCallData,
  type SupportedLogOp,
} from './types.ts';

import { logSites } from '../../core/resolve/bindingUse.ts';

const defaultOptions: Required<LogGeneratorOptions> = {
  logCountLimit: 64,
  logSizeLimit: 252,
  messagePrefix: ' GPU ',
};

// A comment, so that the generated code shows where the log was
const fallbackSnippet = rsnip(
  [wgsir.commentKind, 'console.log()', true],
  Void,
  /* origin */ 'runtime',
);

class LogGeneratorNullImpl implements LogGenerator {
  resourcesFor(): undefined {
    return undefined;
  }
  generateLog(ctx: ResolutionCtx): Snippet {
    if (DEV && ctx.languageKey === 'wgsl') {
      logger.warn('fallback', "'console.log' is only supported when resolving pipelines.");
    }
    return fallbackSnippet;
  }
}

/** Used by resolutions without a root, or that don't target WGSL */
export const nullLogGenerator: LogGenerator = new LogGeneratorNullImpl();

/**
 * One per root and generation session, so that log IDs are unique and buffers shared across every module
 * of the namespace (cached code that logs can end up in several of them).
 */
export class LogGeneratorImpl implements LogGenerator {
  #options: Required<LogGeneratorOptions>;
  #firstUnusedId = 1;
  #root: TgpuRoot;
  #buffers:
    | {
        indexBuffer: TgpuMutable<Atomic<U32>>;
        dataBuffer: TgpuMutable<WgslArray<SerializedLogCallData>>;
        dataBufferRef: SelfResolvable;
      }
    | undefined;

  constructor(root: TgpuRoot) {
    this.#root = root;
    this.#options = { ...defaultOptions, ...root[$internal].logOptions };
  }

  /**
   * Created on first use, so that resolving code without any logs doesn't allocate
   * buffers (and works where WebGPU globals aren't available, e.g. in @typegpu/gl).
   */
  #getBuffers() {
    if (!this.#buffers) {
      const SerializedLogData = struct({
        id: u32,
        serializedData: arrayOf(u32, Math.ceil(this.#options.logSizeLimit / 4)),
      }).$name('SerializedLogData');

      const dataBuffer = this.#root
        .createMutable(arrayOf(SerializedLogData, this.#options.logCountLimit))
        .$name('dataBuffer');
      this.#buffers = {
        dataBuffer,
        indexBuffer: this.#root.createMutable(atomic(u32)).$name('indexBuffer'),
        // Shared serializer functions specialize on this buffer. Put those
        // specializations in the weak logger partition as well.
        dataBufferRef: {
          [$internal]: true,
          [$resolve](ctx) {
            ctx.readSlot(loggerSlot);
            return ctx.resolve(dataBuffer);
          },
          toString: () => 'dataBuffer',
        },
      };
    }
    return this.#buffers;
  }

  /**
   * Generates all necessary resources for serializing arguments for logging purposes.
   *
   * @param ctx Resolution context.
   * @param args Argument snippets. Snippets of UnknownType will be treated as string literals.
   * @returns A snippet containing the call to the logging function.
   */
  generateLog(ctx: ResolutionCtx, op: SupportedLogOp, args: Snippet[]): Snippet {
    if (shaderStageSlot.$ === 'vertex') {
      if (DEV) {
        logger.warn('suspicious', `'console' operations are not supported in vertex shaders.`);
      }
      return fallbackSnippet;
    }

    const id = this.#firstUnusedId++;

    const concreteArgsWithStrings = args
      .map((arg) => {
        if (arg.dataType === UnknownData) {
          return arg;
        }
        const converted = convertToCommonType(ctx, [arg], [unptr(arg.dataType)])?.[0];
        invariant(
          converted,
          `Internal error. Expected type ${arg.dataType} to be convertible to ${unptr(arg.dataType)}`,
        );
        return converted;
      })
      .map(concretizeSnippet);

    const concreteArgs = concreteArgsWithStrings.filter((arg) => arg.dataType !== UnknownData);

    const { dataBufferRef, indexBuffer } = this.#getBuffers();
    const logFn = createLoggingFunction(
      id,
      concreteArgs.map((e) => e.dataType as AnyWgslData),
      dataBufferRef,
      indexBuffer,
      this.#options,
    );

    const callee = ctx.resolve(logFn).value as wgsir.FnDecl | wgsir.RawDecl;
    const functionSnippet = rsnip(
      [wgsir.callKind, wgsir.voidType, callee, concreteArgs.map((arg) => exprOf(ctx, arg))],
      Void,
      /* origin */ 'runtime',
    );

    const meta: LogMeta = {
      op,
      argTypes: concreteArgsWithStrings.map((e) =>
        e?.dataType === UnknownData ? (e?.value as string) : (e?.dataType as AnyWgslData),
      ),
    };
    logSites.set(callee, { id, meta });

    return functionSnippet;
  }

  resourcesFor(logIdToMeta: Map<number, LogMeta>): LogResources | undefined {
    if (logIdToMeta.size === 0) {
      return undefined;
    }
    const { dataBuffer, indexBuffer } = this.#getBuffers();
    return { dataBuffer, indexBuffer, options: this.#options, logIdToMeta };
  }
}
