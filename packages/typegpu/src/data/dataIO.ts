import {
  BufferReader,
  BufferWriter,
  getSystemEndianness,
  type ISerialInput,
  type ISerialOutput,
} from 'typed-binary';
import type { Infer, InferInput, InferRecord } from '../shared/repr.ts';
import type { AnyConcreteData, AnyData, Disarray, LooseDecorated, Unstruct } from './dataTypes.ts';
import { mat2x2f, mat2x2h, mat3x3f, mat3x3h, mat4x4f, mat4x4h } from './matrix.ts';
import { offsetsForProps } from './offsets.ts';
import { sizeOf } from './sizeOf.ts';
import { strideOf } from './schemaMemoryLayout.ts';
import {
  vec2f,
  vec2h,
  vec2i,
  vec2u,
  vec3f,
  vec3h,
  vec3i,
  vec3u,
  vec4f,
  vec4h,
  vec4i,
  vec4u,
} from './vector.ts';
import * as wgsl from './wgslTypes.ts';
import type { BufferWriteOptions } from '../core/buffer/buffer.ts';
import { getCompiledWriter } from './compiledIO.ts';
import { getName } from '../shared/meta.ts';
import { DEV } from '../shared/env.ts';
import { logger } from '../tgpuLogger.ts';
import { readFloat16, writeFloat16 } from './float16Conversion.ts';

type DataWriter<TSchema extends wgsl.BaseData> = (
  output: ISerialOutput,
  schema: TSchema,
  value: InferInput<TSchema>,
) => void;

type DataReader<TSchema extends wgsl.BaseData> = (
  input: ISerialInput,
  schema: TSchema,
) => Infer<TSchema>;

type CompleteDataWriters = {
  [TType in AnyConcreteData['type']]: DataWriter<Extract<AnyData, { readonly type: TType }>>;
};

type CompleteDataReaders = {
  [TType in AnyConcreteData['type']]: DataReader<Extract<AnyData, { readonly type: TType }>>;
};

function writeStructLike(
  output: ISerialOutput,
  schema: wgsl.WgslStruct | Unstruct,
  value: InferInput<wgsl.WgslStruct | Unstruct>,
) {
  // The parent has placed us at our offset
  const beginning = output.currentByteOffset;

  for (const [key, { offset }] of Object.entries(offsetsForProps(schema))) {
    const property = schema.propTypes[key] as wgsl.BaseData;
    output.seekTo(beginning + offset);
    writeData(output, property, value[key]);
  }

  output.seekTo(beginning + sizeOf(schema));
}

function writeArrayLike(
  output: ISerialOutput,
  schema: wgsl.WgslArray | Disarray,
  value: InferInput<wgsl.WgslArray | Disarray>,
) {
  if (schema.elementCount === 0) {
    throw new Error('Cannot write using a runtime-sized schema.');
  }

  // The parent has placed us at our offset
  const beginning = output.currentByteOffset;
  const stride = strideOf(schema);

  for (let i = 0; i < Math.min(schema.elementCount, value.length); i++) {
    output.seekTo(beginning + i * stride);
    writeData(output, schema.elementType, value[i]);
  }

  output.seekTo(beginning + sizeOf(schema));
}

function readStructLike(input: ISerialInput, schema: wgsl.WgslStruct | Unstruct) {
  // The parent has placed us at our offset
  const beginning = input.currentByteOffset;
  const result = {} as Record<string, unknown>;

  for (const [key, { offset }] of Object.entries(offsetsForProps(schema))) {
    input.seekTo(beginning + offset);
    result[key] = readData(input, schema.propTypes[key] as wgsl.BaseData);
  }

  input.seekTo(beginning + sizeOf(schema));
  return result as InferRecord<Record<string, wgsl.BaseData>>;
}

function readArrayLike(input: ISerialInput, schema: wgsl.WgslArray | Disarray) {
  if (schema.elementCount === 0) {
    throw new Error('Cannot read using a runtime-sized schema.');
  }

  // The parent has placed us at our offset
  const beginning = input.currentByteOffset;
  const stride = strideOf(schema);
  const elements: unknown[] = [];

  for (let i = 0; i < schema.elementCount; i++) {
    input.seekTo(beginning + i * stride);
    const value = readData(input, schema.elementType);
    elements.push(value);
  }

  input.seekTo(beginning + sizeOf(schema));
  return elements as never[];
}

const dataWriters = {
  bool() {
    throw new Error('Booleans are not host-shareable');
  },

  f32(output, _schema, value) {
    output.writeFloat32(value);
  },

  f16(output, _schema, value) {
    writeFloat16(output, value);
  },

  i32(output, _schema, value) {
    output.writeInt32(value);
  },

  u32(output, _schema, value) {
    output.writeUint32(value);
  },

  u16(output, _schema, value) {
    output.writeUint16(value);
  },

  vec2f(output, _, value) {
    output.writeFloat32(value[0]);
    output.writeFloat32(value[1]);
  },

  vec2h(output, _, value) {
    writeFloat16(output, value[0]);
    writeFloat16(output, value[1]);
  },

  vec2i(output, _, value) {
    output.writeInt32(value[0]);
    output.writeInt32(value[1]);
  },

  vec2u(output, _, value) {
    output.writeUint32(value[0]);
    output.writeUint32(value[1]);
  },

  'vec2<bool>'() {
    throw new Error('Booleans are not host-shareable');
  },

  vec3f(output, _, value) {
    output.writeFloat32(value[0]);
    output.writeFloat32(value[1]);
    output.writeFloat32(value[2]);
  },

  vec3h(output, _, value) {
    writeFloat16(output, value[0]);
    writeFloat16(output, value[1]);
    writeFloat16(output, value[2]);
  },

  vec3i(output, _, value) {
    output.writeInt32(value[0]);
    output.writeInt32(value[1]);
    output.writeInt32(value[2]);
  },

  vec3u(output, _, value) {
    output.writeUint32(value[0]);
    output.writeUint32(value[1]);
    output.writeUint32(value[2]);
  },

  'vec3<bool>'() {
    throw new Error('Booleans are not host-shareable');
  },

  vec4f(output, _, value) {
    output.writeFloat32(value[0]);
    output.writeFloat32(value[1]);
    output.writeFloat32(value[2]);
    output.writeFloat32(value[3]);
  },

  vec4h(output, _, value) {
    writeFloat16(output, value[0]);
    writeFloat16(output, value[1]);
    writeFloat16(output, value[2]);
    writeFloat16(output, value[3]);
  },

  vec4i(output, _, value) {
    output.writeInt32(value[0]);
    output.writeInt32(value[1]);
    output.writeInt32(value[2]);
    output.writeInt32(value[3]);
  },

  vec4u(output, _, value) {
    output.writeUint32(value[0]);
    output.writeUint32(value[1]);
    output.writeUint32(value[2]);
    output.writeUint32(value[3]);
  },

  'vec4<bool>'() {
    throw new Error('Booleans are not host-shareable');
  },

  mat2x2f(output, _, value) {
    for (let i = 0; i < value.length; ++i) {
      output.writeFloat32(value[i] as number);
    }
  },

  mat3x3f(output, _, value) {
    if (value instanceof Float32Array || wgsl.isMatInstance(value)) {
      for (let i = 0; i < value.length; ++i) {
        output.writeFloat32(value[i] as number);
      }
    } else {
      for (let i = 0; i < 3; ++i) {
        for (let j = 0; j < 3; ++j) {
          output.writeFloat32(value[3 * i + j] as number);
        }
        output.writeFloat32(0);
      }
    }
  },

  mat4x4f(output, _, value) {
    for (let i = 0; i < value.length; ++i) {
      output.writeFloat32(value[i] as number);
    }
  },

  mat2x2h(output, _, value) {
    for (let i = 0; i < value.length; ++i) {
      writeFloat16(output, value[i] as number);
    }
  },

  mat3x3h(output, _, value) {
    if (value.length === 12) {
      // Either a matrix instance (with padding accessors) or an already padded typed array
      for (let i = 0; i < value.length; ++i) {
        writeFloat16(output, value[i] as number);
      }
    } else {
      for (let i = 0; i < 3; ++i) {
        for (let j = 0; j < 3; ++j) {
          writeFloat16(output, value[3 * i + j] as number);
        }
        writeFloat16(output, 0);
      }
    }
  },

  mat4x4h(output, _, value) {
    for (let i = 0; i < value.length; ++i) {
      writeFloat16(output, value[i] as number);
    }
  },

  struct: writeStructLike,

  array: writeArrayLike,

  ptr() {
    throw new Error('Pointers are not host-shareable');
  },

  atomic(output, schema, value) {
    dataWriters[schema.inner.type]?.(output, schema, value);
  },

  buffer(output, schema, value) {
    if (schema.byteSize === 0) {
      throw new Error('Cannot write using a runtime-sized schema.');
    }
    const beginning = output.currentByteOffset;
    output.writeSlice(bytesOf(value).subarray(0, schema.byteSize));
    output.seekTo(beginning + schema.byteSize);
  },

  decorated(output, schema, value) {
    const beginning = output.currentByteOffset;
    dataWriters[(schema.inner as AnyData)?.type]?.(output, schema.inner, value);
    output.seekTo(beginning + sizeOf(schema));
  },

  // Loose Types

  uint8(output, _, value) {
    output.writeUint8(value);
  },
  uint8x2(output, _, value) {
    output.writeUint8(value.x);
    output.writeUint8(value.y);
  },
  uint8x4(output, _, value) {
    output.writeUint8(value.x);
    output.writeUint8(value.y);
    output.writeUint8(value.z);
    output.writeUint8(value.w);
  },
  sint8(output, _, value) {
    output.writeInt8(value);
  },
  sint8x2(output, _, value) {
    output.writeInt8(value.x);
    output.writeInt8(value.y);
  },
  sint8x4(output, _, value) {
    output.writeInt8(value.x);
    output.writeInt8(value.y);
    output.writeInt8(value.z);
    output.writeInt8(value.w);
  },
  unorm8(output, _, value) {
    output.writeUint8(Math.round(value * 255));
  },
  unorm8x2(output, _, value) {
    output.writeUint8(Math.round(value.x * 255));
    output.writeUint8(Math.round(value.y * 255));
  },
  unorm8x4(output, _, value) {
    output.writeUint8(Math.round(value.x * 255));
    output.writeUint8(Math.round(value.y * 255));
    output.writeUint8(Math.round(value.z * 255));
    output.writeUint8(Math.round(value.w * 255));
  },
  snorm8(output, _, value) {
    output.writeInt8(Math.round(value * 127));
  },
  snorm8x2(output, _, value) {
    output.writeInt8(Math.round(value.x * 127));
    output.writeInt8(Math.round(value.y * 127));
  },
  snorm8x4(output, _, value) {
    output.writeInt8(Math.round(value.x * 127));
    output.writeInt8(Math.round(value.y * 127));
    output.writeInt8(Math.round(value.z * 127));
    output.writeInt8(Math.round(value.w * 127));
  },
  uint16(output, _, value) {
    output.writeUint16(value);
  },
  uint16x2(output, _, value) {
    output.writeUint16(value.x);
    output.writeUint16(value.y);
  },
  uint16x4(output, _, value) {
    output.writeUint16(value.x);
    output.writeUint16(value.y);
    output.writeUint16(value.z);
    output.writeUint16(value.w);
  },
  sint16(output, _, value) {
    output.writeInt16(value);
  },
  sint16x2(output, _, value) {
    output.writeInt16(value.x);
    output.writeInt16(value.y);
  },
  sint16x4(output, _, value) {
    output.writeInt16(value.x);
    output.writeInt16(value.y);
    output.writeInt16(value.z);
    output.writeInt16(value.w);
  },
  unorm16(output, _, value) {
    output.writeUint16(Math.round(value * 65535));
  },
  unorm16x2(output, _, value) {
    output.writeUint16(Math.round(value.x * 65535));
    output.writeUint16(Math.round(value.y * 65535));
  },
  unorm16x4(output, _, value) {
    output.writeUint16(Math.round(value.x * 65535));
    output.writeUint16(Math.round(value.y * 65535));
    output.writeUint16(Math.round(value.z * 65535));
    output.writeUint16(Math.round(value.w * 65535));
  },
  snorm16(output, _, value) {
    output.writeInt16(Math.round(value * 32767));
  },
  snorm16x2(output, _, value) {
    output.writeInt16(Math.round(value.x * 32767));
    output.writeInt16(Math.round(value.y * 32767));
  },
  snorm16x4(output, _, value) {
    output.writeInt16(Math.round(value.x * 32767));
    output.writeInt16(Math.round(value.y * 32767));
    output.writeInt16(Math.round(value.z * 32767));
    output.writeInt16(Math.round(value.w * 32767));
  },
  float16(output, _, value) {
    writeFloat16(output, value);
  },
  float16x2(output, _, value) {
    writeFloat16(output, value.x);
    writeFloat16(output, value.y);
  },
  float16x4(output, _, value) {
    writeFloat16(output, value.x);
    writeFloat16(output, value.y);
    writeFloat16(output, value.z);
    writeFloat16(output, value.w);
  },
  float32(output, _, value) {
    output.writeFloat32(value);
  },
  float32x2(output, _, value) {
    output.writeFloat32(value.x);
    output.writeFloat32(value.y);
  },
  float32x3(output, _, value) {
    output.writeFloat32(value.x);
    output.writeFloat32(value.y);
    output.writeFloat32(value.z);
  },
  float32x4(output, _, value) {
    output.writeFloat32(value.x);
    output.writeFloat32(value.y);
    output.writeFloat32(value.z);
    output.writeFloat32(value.w);
  },
  uint32(output, _, value) {
    output.writeUint32(value);
  },
  uint32x2(output, _, value) {
    output.writeUint32(value.x);
    output.writeUint32(value.y);
  },
  uint32x3(output, _, value) {
    output.writeUint32(value.x);
    output.writeUint32(value.y);
    output.writeUint32(value.z);
  },
  uint32x4(output, _, value) {
    output.writeUint32(value.x);
    output.writeUint32(value.y);
    output.writeUint32(value.z);
    output.writeUint32(value.w);
  },
  sint32(output, _, value) {
    output.writeInt32(value);
  },
  sint32x2(output, _, value) {
    output.writeInt32(value.x);
    output.writeInt32(value.y);
  },
  sint32x3(output, _, value) {
    output.writeInt32(value.x);
    output.writeInt32(value.y);
    output.writeInt32(value.z);
  },
  sint32x4(output, _, value) {
    output.writeInt32(value.x);
    output.writeInt32(value.y);
    output.writeInt32(value.z);
    output.writeInt32(value.w);
  },
  'unorm10-10-10-2'(output, _, value) {
    let packed = 0;
    packed |= Math.round(Math.max(0, Math.min(1, value.x)) * 1023) & 1023; // r (10 bits)
    packed |= (Math.round(Math.max(0, Math.min(1, value.y)) * 1023) & 1023) << 10; // g (10 bits)
    packed |= (Math.round(Math.max(0, Math.min(1, value.z)) * 1023) & 1023) << 20; // b (10 bits)
    packed |= (Math.round(Math.max(0, Math.min(1, value.w)) * 3) & 3) << 30; // a (2 bits)
    output.writeUint32(packed);
  },
  'unorm8x4-bgra'(output, _, value) {
    output.writeUint8(Math.round(value.z * 255));
    output.writeUint8(Math.round(value.y * 255));
    output.writeUint8(Math.round(value.x * 255));
    output.writeUint8(Math.round(value.w * 255));
  },

  disarray: writeArrayLike,

  unstruct: writeStructLike,

  'loose-decorated'(output, schema, value) {
    const beginning = output.currentByteOffset;
    const writer = dataWriters[(schema.inner as AnyData)?.type];
    writer?.(output, schema.inner, value);
    output.seekTo(beginning + sizeOf(schema));
    return value;
  },
  // TODO: Move texture IO logic here after we expand repr to have in/out variants
} satisfies CompleteDataWriters as Record<
  string,
  (output: ISerialOutput, schema: unknown, value: unknown) => void
>;

export function bytesOf(value: ArrayBuffer | ArrayBufferView): Uint8Array {
  return ArrayBuffer.isView(value)
    ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
    : new Uint8Array(value);
}

export function writeData<TData extends wgsl.BaseData>(
  output: ISerialOutput,
  schema: TData,
  value: InferInput<TData>,
): void {
  if (ArrayBuffer.isView(value)) {
    const src = value as ArrayBufferView;
    const expected = sizeOf(schema);
    if (DEV && src.byteLength !== expected) {
      logger.warn(
        'suspicious',
        `TypedArray size mismatch: schema expects ${expected} bytes, got ${src.byteLength}. ` +
          (src.byteLength < expected ? 'Data truncated.' : 'Excess ignored.'),
      );
    }
    const start = output.currentByteOffset;
    output.writeSlice(
      new Uint8Array(src.buffer, src.byteOffset, Math.min(src.byteLength, expected)),
    );
    output.seekTo(start + expected);
    return;
  }

  const writer = dataWriters[schema.type];
  if (!writer) {
    throw new Error(`Cannot write data of type '${schema.type}'.`);
  }

  writer(output, schema, value);
}

const dataReaders = {
  bool(): boolean {
    throw new Error('Booleans are not host-shareable');
  },

  f32(input: ISerialInput): number {
    return input.readFloat32();
  },

  f16(input: ISerialInput): number {
    return readFloat16(input);
  },

  i32(input: ISerialInput): number {
    return input.readInt32();
  },

  u32(input: ISerialInput): number {
    return input.readUint32();
  },

  u16(input: ISerialInput): number {
    return input.readUint16();
  },

  vec2f(input: ISerialInput): wgsl.v2f {
    return vec2f(input.readFloat32(), input.readFloat32());
  },

  vec3f(input: ISerialInput): wgsl.v3f {
    return vec3f(input.readFloat32(), input.readFloat32(), input.readFloat32());
  },

  vec4f(input: ISerialInput): wgsl.v4f {
    return vec4f(
      input.readFloat32(),
      input.readFloat32(),
      input.readFloat32(),
      input.readFloat32(),
    );
  },

  vec2h(input): wgsl.v2h {
    return vec2h(readFloat16(input), readFloat16(input));
  },

  vec3h(input: ISerialInput): wgsl.v3h {
    return vec3h(readFloat16(input), readFloat16(input), readFloat16(input));
  },

  vec4h(input: ISerialInput): wgsl.v4h {
    return vec4h(readFloat16(input), readFloat16(input), readFloat16(input), readFloat16(input));
  },

  vec2i(input): wgsl.v2i {
    return vec2i(input.readInt32(), input.readInt32());
  },

  vec3i(input: ISerialInput): wgsl.v3i {
    return vec3i(input.readInt32(), input.readInt32(), input.readInt32());
  },

  vec4i(input: ISerialInput): wgsl.v4i {
    return vec4i(input.readInt32(), input.readInt32(), input.readInt32(), input.readInt32());
  },

  vec2u(input): wgsl.v2u {
    return vec2u(input.readUint32(), input.readUint32());
  },

  vec3u(input: ISerialInput): wgsl.v3u {
    return vec3u(input.readUint32(), input.readUint32(), input.readUint32());
  },

  vec4u(input: ISerialInput): wgsl.v4u {
    return vec4u(input.readUint32(), input.readUint32(), input.readUint32(), input.readUint32());
  },

  'vec2<bool>'() {
    throw new Error('Booleans are not host-shareable');
  },

  'vec3<bool>'() {
    throw new Error('Booleans are not host-shareable');
  },

  'vec4<bool>'() {
    throw new Error('Booleans are not host-shareable');
  },

  mat2x2f(input: ISerialInput): wgsl.m2x2f {
    return mat2x2f(
      input.readFloat32(),
      input.readFloat32(),
      input.readFloat32(),
      input.readFloat32(),
    );
  },

  mat3x3f(input: ISerialInput): wgsl.m3x3f {
    const skipOneAfter = () => {
      const value = input.readFloat32();
      input.readFloat32(); // skipping;
      return value;
    };

    return mat3x3f(
      input.readFloat32(),
      input.readFloat32(),
      skipOneAfter(),
      //
      input.readFloat32(),
      input.readFloat32(),
      skipOneAfter(),
      //
      input.readFloat32(),
      input.readFloat32(),
      skipOneAfter(),
    );
  },

  mat4x4f(input: ISerialInput): wgsl.m4x4f {
    return mat4x4f(
      input.readFloat32(),
      input.readFloat32(),
      input.readFloat32(),
      input.readFloat32(),
      //
      input.readFloat32(),
      input.readFloat32(),
      input.readFloat32(),
      input.readFloat32(),
      //
      input.readFloat32(),
      input.readFloat32(),
      input.readFloat32(),
      input.readFloat32(),
      //
      input.readFloat32(),
      input.readFloat32(),
      input.readFloat32(),
      input.readFloat32(),
    );
  },

  mat2x2h(input: ISerialInput): wgsl.m2x2h {
    return mat2x2h(readFloat16(input), readFloat16(input), readFloat16(input), readFloat16(input));
  },

  mat3x3h(input: ISerialInput): wgsl.m3x3h {
    const skipOneAfter = () => {
      const value = readFloat16(input);
      readFloat16(input); // skipping;
      return value;
    };

    return mat3x3h(
      readFloat16(input),
      readFloat16(input),
      skipOneAfter(),
      //
      readFloat16(input),
      readFloat16(input),
      skipOneAfter(),
      //
      readFloat16(input),
      readFloat16(input),
      skipOneAfter(),
    );
  },

  mat4x4h(input: ISerialInput): wgsl.m4x4h {
    const r = () => readFloat16(input);
    // oxfmt-ignore
    return mat4x4h(
      r(), r(), r(), r(),
      r(), r(), r(), r(),
      r(), r(), r(), r(),
      r(), r(), r(), r(),
    );
  },

  struct: readStructLike,

  array: readArrayLike,

  ptr() {
    throw new Error('Pointers are not host-shareable');
  },

  atomic(input, schema: wgsl.Atomic): number | wgsl.v2u {
    return readData(input, schema.inner);
  },

  buffer(input, schema) {
    if (schema.byteSize === 0) {
      throw new Error('Cannot read using a runtime-sized schema.');
    }
    const bytes = new Uint8Array(schema.byteSize);
    input.readSlice(bytes, 0, schema.byteSize);
    return bytes.buffer;
  },

  decorated(input, schema: wgsl.Decorated) {
    const beginning = input.currentByteOffset;
    const value = readData(input, schema.inner);
    input.seekTo(beginning + sizeOf(schema));
    return value as never;
  },

  // Loose Types

  uint8: (i) => i.readUint8(),
  uint8x2: (i) => vec2u(i.readUint8(), i.readUint8()),
  uint8x4: (i) => vec4u(i.readUint8(), i.readUint8(), i.readUint8(), i.readUint8()),
  sint8: (i) => i.readInt8(),
  sint8x2: (i) => {
    return vec2i(i.readInt8(), i.readInt8());
  },
  sint8x4: (i) => vec4i(i.readInt8(), i.readInt8(), i.readInt8(), i.readInt8()),
  unorm8: (i) => i.readUint8() / 255,
  unorm8x2: (i) => vec2f(i.readUint8() / 255, i.readUint8() / 255),
  unorm8x4: (i) =>
    vec4f(i.readUint8() / 255, i.readUint8() / 255, i.readUint8() / 255, i.readUint8() / 255),
  snorm8: (i) => i.readInt8() / 127,
  snorm8x2: (i) => vec2f(i.readInt8() / 127, i.readInt8() / 127),
  snorm8x4: (i) =>
    vec4f(i.readInt8() / 127, i.readInt8() / 127, i.readInt8() / 127, i.readInt8() / 127),
  uint16: (i) => i.readUint16(),
  uint16x2: (i) => vec2u(i.readUint16(), i.readUint16()),
  uint16x4: (i) => vec4u(i.readUint16(), i.readUint16(), i.readUint16(), i.readUint16()),
  sint16: (i) => i.readInt16(),
  sint16x2: (i) => vec2i(i.readInt16(), i.readInt16()),
  sint16x4: (i) => vec4i(i.readInt16(), i.readInt16(), i.readInt16(), i.readInt16()),
  unorm16: (i) => i.readUint16() / 65535,
  unorm16x2: (i) => vec2f(i.readUint16() / 65535, i.readUint16() / 65535),
  unorm16x4: (i) =>
    vec4f(
      i.readUint16() / 65535,
      i.readUint16() / 65535,
      i.readUint16() / 65535,
      i.readUint16() / 65535,
    ),
  snorm16: (i) => i.readInt16() / 32767,
  snorm16x2: (i): wgsl.v2f => vec2f(i.readInt16() / 32767, i.readInt16() / 32767),
  snorm16x4: (i): wgsl.v4f =>
    vec4f(
      i.readInt16() / 32767,
      i.readInt16() / 32767,
      i.readInt16() / 32767,
      i.readInt16() / 32767,
    ),
  float16(i) {
    return readFloat16(i);
  },
  float16x2: (i) => vec2f(readFloat16(i), readFloat16(i)),
  float16x4: (i) => vec4f(readFloat16(i), readFloat16(i), readFloat16(i), readFloat16(i)),
  float32: (i) => i.readFloat32(),
  float32x2: (i) => vec2f(i.readFloat32(), i.readFloat32()),
  float32x3: (i) => vec3f(i.readFloat32(), i.readFloat32(), i.readFloat32()),
  float32x4: (i) => vec4f(i.readFloat32(), i.readFloat32(), i.readFloat32(), i.readFloat32()),
  uint32: (i) => i.readUint32(),
  uint32x2: (i) => vec2u(i.readUint32(), i.readUint32()),
  uint32x3: (i) => vec3u(i.readUint32(), i.readUint32(), i.readUint32()),
  uint32x4: (i) => vec4u(i.readUint32(), i.readUint32(), i.readUint32(), i.readUint32()),
  sint32: (i) => i.readInt32(),
  sint32x2: (i) => vec2i(i.readInt32(), i.readInt32()),
  sint32x3: (i) => vec3i(i.readInt32(), i.readInt32(), i.readInt32()),
  sint32x4: (i) => vec4i(i.readInt32(), i.readInt32(), i.readInt32(), i.readInt32()),
  'unorm10-10-10-2'(i) {
    const packed = i.readUint32();
    const r = (packed & 1023) / 1023;
    const g = ((packed >>> 10) & 1023) / 1023;
    const b = ((packed >>> 20) & 1023) / 1023;
    const a = (packed >>> 30) / 3;
    return vec4f(r, g, b, a);
  },
  'unorm8x4-bgra'(i) {
    const b = i.readByte() / 255;
    const g = i.readByte() / 255;
    const r = i.readByte() / 255;
    const a = i.readByte() / 255;
    return vec4f(r, g, b, a);
  },

  unstruct: readStructLike,

  disarray: readArrayLike,

  'loose-decorated'(input, schema: LooseDecorated) {
    const beginning = input.currentByteOffset;
    const value = readData(input, schema.inner);
    input.seekTo(beginning + sizeOf(schema));
    return value;
  },
  // TODO: Move texture IO logic here after we expand repr to have in/out variants
} satisfies CompleteDataReaders;

export function readData<TData extends wgsl.BaseData>(
  input: ISerialInput,
  schema: TData,
): Infer<TData> {
  const reader = (dataReaders as Record<string, unknown>)[schema.type] as DataReader<TData>;
  if (!reader) {
    throw new Error(`Cannot read data of type '${schema.type}'.`);
  }

  return reader(input, schema);
}

const endianness = getSystemEndianness();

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
  const isLittleEndian = endianness === 'little';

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

  const writer = new BufferWriter(buffer);
  writer.seekTo(startOffset);
  writeData(writer, schema, data);
}

export function readFromArrayBuffer<T extends wgsl.BaseData>(
  buffer: ArrayBuffer,
  schema: T,
  offset = 0,
): Infer<T> {
  // Readers align to the start of the buffer they read, which has to be where the data starts
  const bytes = offset === 0 ? buffer : buffer.slice(offset, offset + sizeOf(schema));
  return readData(new BufferReader(bytes), schema);
}
