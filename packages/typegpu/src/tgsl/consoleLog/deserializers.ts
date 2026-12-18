import { DEV } from '../../shared/env.ts';
import { undecorate } from '../../data/dataTypes.ts';
import { f32, fromHalfBits } from '../../data/numeric.ts';
import {
  type AnyWgslData,
  type BaseData,
  isMat,
  isVec,
  isWgslArray,
  isWgslStruct,
} from '../../data/wgslTypes.ts';
import { niceStringify } from '../../shared/stringify.ts';
import { logger } from '../../tgpuLogger.ts';
import type { LogMeta, LogResources } from './types.ts';
import { wordCount } from './wordCount.ts';

/** Read the words in the order written by serializers.ts, without host alignment between fields. */
export function deserializeAndStringify(
  data: Uint32Array,
  argTypes: (AnyWgslData | string)[],
): string[] {
  const floats = new Float32Array(data.buffer, data.byteOffset, data.length);
  let cursor = 0;

  function read(schema: BaseData): unknown {
    const type = undecorate(schema);
    if (isWgslStruct(type)) {
      return Object.fromEntries(
        Object.entries(type.propTypes).map(([key, field]) => [key, read(field)]),
      );
    }
    if (isWgslArray(type)) {
      if (!type.elementCount) throw new Error('Cannot serialize a runtime-sized array.');
      return Array.from({ length: type.elementCount }, () => read(type.elementType));
    }
    if (isMat(type)) {
      const components: number[] = [];
      const count = wordCount(type);
      for (let i = 0; i < count; i++, cursor++) {
        if (type.type !== 'mat3x3f' || i % 4 !== 3) components.push(f32(floats[cursor]));
      }
      return Reflect.apply(type, undefined, components);
    }
    if (isVec(type)) {
      const components =
        type.primitive.type === 'f16'
          ? readHalves(type.componentCount)
          : Array.from({ length: type.componentCount }, () => read(type.primitive));
      return Reflect.apply(type, undefined, components);
    }
    switch (type.type) {
      case 'f32':
        return f32(floats[cursor++]);
      case 'f16':
        return readHalves(1)[0];
      case 'i32':
        return (data[cursor++] ?? 0) | 0;
      case 'u32':
        return data[cursor++] ?? 0;
      case 'bool':
        return !!data[cursor++];
      default:
        throw new Error(`Cannot deserialize data of type ${type.type}`);
    }
  }

  // Each scalar or vector starts a new word. Only adjacent lanes share a word.
  function readHalves(count: number) {
    const values: number[] = [];
    while (values.length < count) {
      const word = data[cursor++] ?? 0;
      values.push(f32(fromHalfBits(word & 0xffff)), f32(fromHalfBits(word >>> 16)));
    }
    values.length = count;
    return values;
  }

  return argTypes.map((arg) => (typeof arg === 'string' ? arg : niceStringify(read(arg))));
}

/**
 * Reads and deserializes log data from GPU buffers, logging results to the console.
 *
 * @remarks
 * - Log entries with IDs equal to 0 are filtered out.
 * - Console messages are prepended with options.messagePrefix styled with purple background and white text.
 * - A warning is displayed if the log count exceeds the limit passed in options.
 * - After processing, the index buffer and the data buffer are cleared.
 */
export function logDataFromGPU(resources: LogResources) {
  const { indexBuffer, dataBuffer, logIdToMeta, options } = resources;

  void dataBuffer.read().then((data) => {
    data
      .filter((e) => e.id)
      .forEach(({ id, serializedData }) => {
        const { argTypes, op } = logIdToMeta.get(id) as LogMeta;
        const results = deserializeAndStringify(new Uint32Array(serializedData), argTypes);
        if (results.length === 0) {
          results.push('');
        }
        op.bind(console)(
          `%c${options.messagePrefix}%c ${results[0]}`,
          'background: #936ff5; color: white;',
          'color: inherit; background: none',
          ...results.slice(1),
        );
      });
  });

  void indexBuffer.read().then((totalCalls) => {
    if (totalCalls > options.logCountLimit) {
      logger.warn(
        'log-limit-exceeded',
        `Log count limit per dispatch (${options.logCountLimit}) exceeded by ${
          totalCalls - options.logCountLimit
        } calls.${DEV ? ' Consider increasing the limit by passing appropriate options to tgpu.init().' : ''}`,
      );
    }
  });

  dataBuffer.buffer.clear();
  indexBuffer.buffer.clear();
}
