import type { TgpuMutable } from '../../core/buffer/bufferBinding.ts';
import { callTyped } from '../../core/function/callArguments.ts';
import { logUseProbe, targetLanguageSlot, type LogUse } from '../../core/resolve/effects.ts';
import type { TgpuRoot } from '../../core/root/rootTypes.ts';
import { shaderStageSlot } from '../../core/slot/internalSlots.ts';
import { arrayOf } from '../../data/array.ts';
import { atomic } from '../../data/atomic.ts';
import { wordCount } from './wordCount.ts';
import { u32 } from '../../data/numeric.ts';
import { isBox, undefinedBox, type Value } from '../gen/value.ts';
import { TemplateLiteral } from '../gen/templateLiteral.ts';
import { struct } from '../../data/struct.ts';
import { type AnyWgslData, type Atomic, type U32, type WgslArray } from '../../data/wgslTypes.ts';
import type { ResolutionCtx } from '../../types.ts';
import { $internal } from '../../shared/symbols.ts';
import { DEV } from '../../shared/env.ts';
import { logger } from '../../tgpuLogger.ts';
import { publicSchema } from '../../std/reflection.ts';
import * as ir from '../../wgsir/index.ts';
import { concretize, isPtr } from '../../wgsir/typing.ts';
import { typeName } from '../gen/typeName.ts';
import { createLogWriter } from './serializers.ts';
import {
  type LogGenerator,
  type LogGeneratorOptions,
  type LogMeta,
  type LogResources,
  type SerializedLogCallData,
  type SupportedLogOp,
} from './types.ts';

const defaultOptions: Required<LogGeneratorOptions> = {
  logCountLimit: 64,
  logSizeLimit: 252,
  messagePrefix: ' GPU ',
};

class LogGeneratorNullImpl implements LogGenerator {
  resourcesFor(): undefined {
    return undefined;
  }

  generateLog(ctx: ResolutionCtx): Value {
    const language = ctx.readSlot(targetLanguageSlot);
    if (language === 'wgsl') {
      if (DEV) {
        logger.warn('fallback', "'console.log' is only supported when resolving pipelines.");
      }
      return undefinedBox;
    }
    // Other targets have no logging at all (their printer may warn), the call stays as a comment
    return [ir.rawExprKind, ir.voidType, language as ir.Language, ['/* console.log() */']];
  }
}

export const nullLogGenerator: LogGenerator = new LogGeneratorNullImpl();

export class LogGeneratorImpl implements LogGenerator {
  #options: Required<LogGeneratorOptions>;
  readonly #writers = new WeakMap<ir.GlobalVarDecl, ReturnType<typeof createLogWriter>>();
  #firstUnusedId = 1;
  #root: TgpuRoot;
  #buffers:
    | {
        indexBuffer: TgpuMutable<Atomic<U32>>;
        dataBuffer: TgpuMutable<WgslArray<SerializedLogCallData>>;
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

      this.#buffers = {
        dataBuffer: this.#root
          .createMutable(arrayOf(SerializedLogData, this.#options.logCountLimit))
          .$name('dataBuffer'),
        indexBuffer: this.#root.createMutable(atomic(u32)).$name('indexBuffer'),
      };
    }
    return this.#buffers;
  }

  generateLog(ctx: ResolutionCtx, op: SupportedLogOp, args: readonly Value[]): Value {
    if (ctx.readSlot(shaderStageSlot) === 'vertex') {
      if (DEV)
        logger.warn('suspicious', `'console' operations are not supported in vertex shaders.`);
      return undefinedBox;
    }

    const values: ir.ExprNode[] = [];
    const schemas: AnyWgslData[] = [];
    const argTypes: LogMeta['argTypes'] = [];
    for (const arg of flattenTemplates(args)) {
      if (isBox(arg) && typeof arg.value === 'string') {
        argTypes.push(arg.value);
        continue;
      }
      const node = ctx.toNode(arg);
      const value: ir.ExprNode = isPtr(node[1]) ? [ir.unaryKind, node[1][2], '*', node] : node;
      const type = concretize(value[1]);
      const schema = publicSchema(ctx, type);
      if (!schema) throw new Error(`Cannot serialize data of type ${typeName(type)}`);
      values.push(value);
      schemas.push(schema);
      argTypes.push(schema);
    }

    const bytes = schemas.reduce((sum, schema) => sum + wordCount(schema) * 4, 0);
    if (bytes > this.#options.logSizeLimit) {
      throw new Error(
        `Logged data needs to fit in ${this.#options.logSizeLimit} bytes (one of the logs requires ${bytes} bytes).${DEV ? ' Consider increasing the limit by passing appropriate options to tgpu.init().' : ''}`,
      );
    }

    const { dataBuffer, indexBuffer } = this.#getBuffers();
    // Resolve both on every use so both binding effects follow the enclosing memo entry.
    const counter = ctx.resolve(indexBuffer) as ir.GlobalVarDecl;
    const data = ctx.resolve(dataBuffer) as ir.GlobalVarDecl;
    let writer = this.#writers.get(data);
    if (!writer) {
      writer = createLogWriter(data);
      this.#writers.set(data, writer);
    }
    const id = this.#firstUnusedId;
    const decl = writer(ctx, counter, id, schemas, this.#options.logCountLimit);
    const call = callTyped(
      ctx,
      {
        name: 'console.log',
        signature: { argTypes: decl[3].map((p) => p[1]), returnType: decl[1] },
        lower: (_ctx, converted, type) => [ir.callKind, type, decl, converted],
        sideEffects: true,
      },
      values,
    );
    this.#firstUnusedId++;
    ctx.report(logUseProbe, { id, meta: { op, argTypes }, decl });
    return call;
  }

  resourcesFor(uses: Iterable<LogUse>): LogResources | undefined {
    const logIdToMeta = new Map<number, LogMeta>();
    for (const { id, meta } of uses) logIdToMeta.set(id, meta);
    if (!logIdToMeta.size) return undefined;
    return { ...this.#getBuffers(), options: this.#options, logIdToMeta };
  }
}

function flattenTemplates(args: readonly Value[]): Value[] {
  return args.flatMap((arg) =>
    isBox(arg) && arg.value instanceof TemplateLiteral
      ? flattenTemplates(arg.value.elements)
      : [arg],
  );
}
