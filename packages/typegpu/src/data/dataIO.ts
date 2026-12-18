import { getSystemEndianness } from 'typed-binary';
import type { Infer, InferInput } from '../shared/repr.ts';
import type { BufferWriteOptions } from '../core/buffer/buffer.ts';
import { getName } from '../shared/meta.ts';
import { DEV } from '../shared/env.ts';
import { logger } from '../tgpuLogger.ts';
import { getCompiledWriter } from './compiledIO.ts';
import type { AnyConcreteData } from './dataTypes.ts';
import { fromHalfBits, toHalfBits } from './halfBits.ts';
import { offsetsForProps } from './offsets.ts';
import { strideOf } from './schemaMemoryLayout.ts';
import { sizeOf } from './sizeOf.ts';
import { isPackedData, vertexIO } from './vertexFormatData.ts';
import * as wgsl from './wgslTypes.ts';

export const isLittleEndian = getSystemEndianness() === 'little';

export function bytesOf(value: ArrayBuffer | ArrayBufferView): Uint8Array {
  return ArrayBuffer.isView(value)
    ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
    : new Uint8Array(value);
}

function writeScalar(view: DataView, offset: number, type: string, value: number) {
  switch (type) {
    case 'u32':
      return view.setUint32(offset, value, isLittleEndian);
    case 'i32':
      return view.setInt32(offset, value, isLittleEndian);
    case 'f32':
      return view.setFloat32(offset, value, isLittleEndian);
    case 'f16':
      return view.setUint16(offset, toHalfBits(value), isLittleEndian);
    case 'u16':
      return view.setUint16(offset, value, isLittleEndian);
    case 'bool':
      throw new Error('Booleans are not host-shareable');
    case 'ptr':
      throw new Error('Pointers are not host-shareable');
    default:
      throw new Error(`Cannot write data of type '${type}'.`);
  }
}

function readScalar(view: DataView, offset: number, type: string) {
  switch (type) {
    case 'u32':
      return view.getUint32(offset, isLittleEndian);
    case 'i32':
      return view.getInt32(offset, isLittleEndian);
    case 'f32':
      return view.getFloat32(offset, isLittleEndian);
    case 'f16':
      return fromHalfBits(view.getUint16(offset, isLittleEndian));
    case 'u16':
      return view.getUint16(offset, isLittleEndian);
    case 'bool':
      throw new Error('Booleans are not host-shareable');
    case 'ptr':
      throw new Error('Pointers are not host-shareable');
    default:
      throw new Error(`Cannot read data of type '${type}'.`);
  }
}

// The parent supplies the absolute byte offset. No cursor has to advance over padding.
export function writeData(
  view: DataView,
  offset: number,
  schema: wgsl.BaseData,
  value: unknown,
): void {
  if (ArrayBuffer.isView(value)) {
    const expected = sizeOf(schema);
    if (DEV && value.byteLength !== expected) {
      logger.warn(
        'suspicious',
        `TypedArray size mismatch: schema expects ${expected} bytes, got ${value.byteLength}. ` +
          (value.byteLength < expected ? 'Data truncated.' : 'Excess ignored.'),
      );
    }
    new Uint8Array(view.buffer, offset).set(bytesOf(value).subarray(0, expected));
    return;
  }

  const node = schema as AnyConcreteData;
  switch (node.type) {
    case 'u16':
    case 'u32':
    case 'i32':
    case 'f32':
    case 'f16':
      return writeScalar(view, offset, node.type, value as number);
    case 'struct':
    case 'unstruct':
      for (const [key, prop] of Object.entries(offsetsForProps(node))) {
        writeData(
          view,
          offset + prop.offset,
          node.propTypes[key] as wgsl.BaseData,
          (value as Record<string, unknown>)[key],
        );
      }
      return;
    case 'array':
    case 'disarray': {
      if (node.elementCount === 0) throw new Error('Cannot write using a runtime-sized schema.');
      const elements = value as unknown[];
      const stride = strideOf(node);
      for (let i = 0; i < Math.min(node.elementCount, elements.length); i++) {
        writeData(view, offset + i * stride, node.elementType, elements[i]);
      }
      return;
    }
    case 'atomic':
    case 'decorated':
    case 'loose-decorated':
      return writeData(view, offset, node.inner, value);
    case 'buffer':
      if (node.byteSize === 0) throw new Error('Cannot write using a runtime-sized schema.');
      new Uint8Array(view.buffer, offset).set(
        bytesOf(value as ArrayBuffer).subarray(0, node.byteSize),
      );
      return;
  }

  if (isPackedData(node)) return vertexIO(node).write(view, offset, value, isLittleEndian);

  const lanes = value as ArrayLike<number>;
  if ('componentCount' in node) {
    const width = node.primitive.type === 'f16' ? 2 : 4;
    for (let i = 0; i < node.componentCount; i++) {
      writeScalar(view, offset + i * width, node.primitive.type, lanes[i] as number);
    }
    return;
  }
  if (wgsl.isMat(node)) {
    // Matrix instances include column padding. Plain tuples omit it.
    const pad = node.type === 'mat3x3f' && !wgsl.isMatInstance(value);
    let lane = 0;
    for (let i = 0; i < (pad ? 12 : lanes.length); i++) {
      const component = pad && i % 4 === 3 ? 0 : (lanes[lane++] as number);
      view.setFloat32(offset + i * 4, component, isLittleEndian);
    }
    return;
  }
  writeScalar(view, offset, node.type, value as number);
}

function readData(view: DataView, offset: number, schema: wgsl.BaseData): unknown {
  const node = schema as AnyConcreteData;
  switch (node.type) {
    case 'u16':
    case 'u32':
    case 'i32':
    case 'f32':
    case 'f16':
      return readScalar(view, offset, node.type);
    case 'struct':
    case 'unstruct': {
      const result: Record<string, unknown> = {};
      for (const [key, prop] of Object.entries(offsetsForProps(node))) {
        result[key] = readData(view, offset + prop.offset, node.propTypes[key] as wgsl.BaseData);
      }
      return result;
    }
    case 'array':
    case 'disarray': {
      if (node.elementCount === 0) throw new Error('Cannot read using a runtime-sized schema.');
      const stride = strideOf(node);
      const elements: unknown[] = [];
      for (let i = 0; i < node.elementCount; i++) {
        elements.push(readData(view, offset + i * stride, node.elementType));
      }
      return elements;
    }
    case 'atomic':
    case 'decorated':
    case 'loose-decorated':
      return readData(view, offset, node.inner);
    case 'buffer': {
      if (node.byteSize === 0) throw new Error('Cannot read using a runtime-sized schema.');
      return new Uint8Array(view.buffer, offset, node.byteSize).slice().buffer;
    }
  }

  if (isPackedData(node)) return vertexIO(node).read(view, offset, isLittleEndian);
  if ('primitive' in node) {
    const width = node.primitive.type === 'f16' ? 2 : 4;
    const count = 'componentCount' in node ? node.componentCount : sizeOf(node) / width;
    const lanes: number[] = [];
    for (let i = 0; i < count; i++) {
      const lane = readScalar(view, offset + i * width, node.primitive.type);
      if (node.type !== 'mat3x3f' || i % 4 !== 3) lanes.push(lane);
    }
    return (node as (...args: number[]) => unknown)(...lanes);
  }
  return readScalar(view, offset, node.type);
}

export function calculateOffsets<T extends wgsl.BaseData>(
  options: BufferWriteOptions | undefined,
  schema: T,
  data: InferInput<T> | ArrayBuffer | ArrayBufferView,
): { startOffset: number; endOffset: number } {
  const bufferSize = sizeOf(schema);
  const startOffset = options?.startOffset ?? 0;
  let naturalSize: number | undefined = undefined;
  if (wgsl.isWgslArray(schema) && Array.isArray(data)) {
    const arrayData = data as unknown[];
    naturalSize = arrayData.length * strideOf(schema);
  } else if (ArrayBuffer.isView(data) || data instanceof ArrayBuffer) {
    naturalSize = data.byteLength;
  }
  const naturalEndOffset =
    naturalSize !== undefined ? Math.min(startOffset + naturalSize, bufferSize) : undefined;

  const endOffset = options?.endOffset ?? naturalEndOffset ?? bufferSize;

  return { startOffset, endOffset };
}

/**
 * A function for filling in buffers with data based on TypeGPU schemas.
 * When schema instances or JS arrays are passed, the padding is applied automatically.
 * ArrayBuffers are expected to be already padded.
 */
export function writeToArrayBuffer<T extends wgsl.BaseData>(
  buffer: ArrayBuffer,
  schema: T,
  data: InferInput<T> | ArrayBuffer | ArrayBufferView,
  options?: BufferWriteOptions,
) {
  const { startOffset, endOffset } = calculateOffsets(options, schema, data);

  // Fast path: raw byte copy, user guarantees the padded layout
  if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) {
    const src = bytesOf(data);
    const regionSize = endOffset - startOffset;
    if (DEV && src.byteLength !== regionSize) {
      logger.warn(
        'suspicious',
        `Buffer size mismatch: expected ${regionSize} bytes, got ${src.byteLength}. ` +
          (src.byteLength < regionSize ? 'Data truncated.' : 'Excess ignored.'),
      );
    }
    const copyLen = Math.min(src.byteLength, regionSize);
    new Uint8Array(buffer).set(src.subarray(0, copyLen), startOffset);
    return;
  }

  const dataView = new DataView(buffer);

  const compiledWriter = getCompiledWriter(schema);

  if (compiledWriter) {
    try {
      compiledWriter(dataView, startOffset, data, isLittleEndian, endOffset);
      return;
    } catch (error) {
      if (DEV) {
        logger.warn(
          'fallback',
          `Error when using compiled writer for data type '${
            schema.type
          }' (${getName(schema) ?? 'unnamed'}) - this is likely a bug, please submit an issue at https://github.com/software-mansion/TypeGPU/issues\nUsing fallback writer instead.`,
          error,
        );
      }
    }
  }

  writeData(dataView, startOffset, schema, data);
}

export function readFromArrayBuffer<T extends wgsl.BaseData>(
  buffer: ArrayBuffer,
  schema: T,
  offset = 0,
): Infer<T> {
  // Readers align to the start of the buffer they read, which has to be where the data starts
  const bytes = offset === 0 ? buffer : buffer.slice(offset, offset + sizeOf(schema));
  return readData(new DataView(bytes), 0, schema) as Infer<T>;
}
