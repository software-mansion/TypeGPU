import * as ir from '../wgsir/index.ts';
import { vecOf } from '../wgsir/typeNodes.ts';
import * as TB from 'typed-binary';
import { builtin } from '../core/function/dualImpl.ts';
import { u32 } from '../data/numeric.ts';
import { clampScalar } from '../data/numberOps.ts';
import { vec2f, vec4f, vec4i, vec4u } from '../data/vector.ts';
import type { v2f, v4f, v4i, v4u } from '../data/wgslTypes.ts';
import { readFloat16, writeFloat16 } from '../data/float16Conversion.ts';

const littleEndian = { endianness: 'little' } as const;
const packedBuffer = new ArrayBuffer(4);
const packedWriter = new TB.BufferWriter(packedBuffer, littleEndian);
const packedReader = new TB.BufferReader(packedBuffer, littleEndian);

function readPacked(value: number): TB.BufferReader {
  packedWriter.seekTo(0);
  packedWriter.writeUint32(value);
  packedReader.seekTo(0);
  return packedReader;
}

function writePacked(write: (writer: TB.BufferWriter) => void): number {
  packedWriter.seekTo(0);
  write(packedWriter);
  packedReader.seekTo(0);
  return u32(packedReader.readUint32());
}

/**
 * @privateRemarks
 * https://gpuweb.github.io/gpuweb/wgsl/#unpack2x16float-builtin
 */
export const unpack2x16float = /* @__PURE__ */ builtin(
  'unpack2x16float',
  { argTypes: [ir.u32], returnType: /* @__PURE__ */ vecOf(2, ir.f32) },
  (e: number): v2f => {
    const reader = readPacked(e);
    return vec2f(readFloat16(reader), readFloat16(reader));
  },
);

/**
 * @privateRemarks
 * https://gpuweb.github.io/gpuweb/wgsl/#pack2x16float-builtin
 */
export const pack2x16float = /* @__PURE__ */ builtin(
  'pack2x16float',
  { argTypes: [/* @__PURE__ */ vecOf(2, ir.f32)], returnType: ir.u32 },
  (e: v2f): number =>
    writePacked((writer) => {
      writeFloat16(writer, e.x);
      writeFloat16(writer, e.y);
    }),
);

/**
 * @privateRemarks
 * https://www.w3.org/TR/WGSL/#pack2x16snorm-builtin
 */
export const pack2x16snorm = /* @__PURE__ */ builtin(
  'pack2x16snorm',
  { argTypes: [/* @__PURE__ */ vecOf(2, ir.f32)], returnType: ir.u32 },
  (e: v2f): number => {
    const x = Math.floor(0.5 + 32767 * clampScalar(e.x, -1, 1));
    const y = Math.floor(0.5 + 32767 * clampScalar(e.y, -1, 1));
    return writePacked((writer) => {
      writer.writeInt16(x);
      writer.writeInt16(y);
    });
  },
);

/**
 * @privateRemarks
 * https://www.w3.org/TR/WGSL/#pack2x16unorm-builtin
 */
export const pack2x16unorm = /* @__PURE__ */ builtin(
  'pack2x16unorm',
  { argTypes: [/* @__PURE__ */ vecOf(2, ir.f32)], returnType: ir.u32 },
  (e: v2f): number => {
    const x = Math.floor(0.5 + 65535 * clampScalar(e.x, 0, 1));
    const y = Math.floor(0.5 + 65535 * clampScalar(e.y, 0, 1));
    return writePacked((writer) => {
      writer.writeUint16(x);
      writer.writeUint16(y);
    });
  },
);

/**
 * @privateRemarks
 * https://gpuweb.github.io/gpuweb/wgsl/#unpack4x8unorm-builtin
 */
export const unpack4x8unorm = /* @__PURE__ */ builtin(
  'unpack4x8unorm',
  { argTypes: [ir.u32], returnType: /* @__PURE__ */ vecOf(4, ir.f32) },
  (e: number): v4f => {
    const reader = readPacked(e);
    return vec4f(
      reader.readUint8() / 255,
      reader.readUint8() / 255,
      reader.readUint8() / 255,
      reader.readUint8() / 255,
    );
  },
);

/**
 * @privateRemarks
 * https://www.w3.org/TR/WGSL/#unpack4x8snorm-builtin
 */
export const unpack4x8snorm = /* @__PURE__ */ builtin(
  'unpack4x8snorm',
  { argTypes: [ir.u32], returnType: /* @__PURE__ */ vecOf(4, ir.f32) },
  (e: number): v4f => {
    const reader = readPacked(e);
    return vec4f(
      Math.max(reader.readInt8() / 127, -1),
      Math.max(reader.readInt8() / 127, -1),
      Math.max(reader.readInt8() / 127, -1),
      Math.max(reader.readInt8() / 127, -1),
    );
  },
);

/**
 * @privateRemarks
 * https://www.w3.org/TR/WGSL/#unpack4xi8-builtin
 */
export const unpack4xI8 = /* @__PURE__ */ builtin(
  'unpack4xI8',
  { argTypes: [ir.u32], returnType: /* @__PURE__ */ vecOf(4, ir.i32) },
  (e: number): v4i => {
    const reader = readPacked(e);
    return vec4i(reader.readInt8(), reader.readInt8(), reader.readInt8(), reader.readInt8());
  },
);

/**
 * @privateRemarks
 * https://www.w3.org/TR/WGSL/#unpack4xu8-builtin
 */
export const unpack4xU8 = /* @__PURE__ */ builtin(
  'unpack4xU8',
  { argTypes: [ir.u32], returnType: /* @__PURE__ */ vecOf(4, ir.u32) },
  (e: number): v4u => {
    const reader = readPacked(e);
    return vec4u(reader.readUint8(), reader.readUint8(), reader.readUint8(), reader.readUint8());
  },
);

/**
 * @privateRemarks
 * https://www.w3.org/TR/WGSL/#unpack2x16snorm-builtin
 */
export const unpack2x16snorm = /* @__PURE__ */ builtin(
  'unpack2x16snorm',
  { argTypes: [ir.u32], returnType: /* @__PURE__ */ vecOf(2, ir.f32) },
  (e: number): v2f => {
    const reader = readPacked(e);
    return vec2f(
      Math.max(reader.readInt16() / 32767, -1),
      Math.max(reader.readInt16() / 32767, -1),
    );
  },
);

/**
 * @privateRemarks
 * https://www.w3.org/TR/WGSL/#unpack2x16unorm-builtin
 */
export const unpack2x16unorm = /* @__PURE__ */ builtin(
  'unpack2x16unorm',
  { argTypes: [ir.u32], returnType: /* @__PURE__ */ vecOf(2, ir.f32) },
  (e: number): v2f => {
    const reader = readPacked(e);
    return vec2f(reader.readUint16() / 65535, reader.readUint16() / 65535);
  },
);

/**
 * @privateRemarks
 * https://gpuweb.github.io/gpuweb/wgsl/#pack4x8unorm-builtin
 */
export const pack4x8unorm = /* @__PURE__ */ builtin(
  'pack4x8unorm',
  { argTypes: [/* @__PURE__ */ vecOf(4, ir.f32)], returnType: ir.u32 },
  (e: v4f): number =>
    writePacked((writer) => {
      writer.writeUint8(Math.floor(0.5 + 255 * clampScalar(e.x, 0, 1)));
      writer.writeUint8(Math.floor(0.5 + 255 * clampScalar(e.y, 0, 1)));
      writer.writeUint8(Math.floor(0.5 + 255 * clampScalar(e.z, 0, 1)));
      writer.writeUint8(Math.floor(0.5 + 255 * clampScalar(e.w, 0, 1)));
    }),
);

/**
 * @privateRemarks
 * https://www.w3.org/TR/WGSL/#pack4x8snorm-builtin
 */
export const pack4x8snorm = /* @__PURE__ */ builtin(
  'pack4x8snorm',
  { argTypes: [/* @__PURE__ */ vecOf(4, ir.f32)], returnType: ir.u32 },
  (e: v4f): number =>
    writePacked((writer) => {
      writer.writeInt8(Math.floor(0.5 + 127 * clampScalar(e.x, -1, 1)));
      writer.writeInt8(Math.floor(0.5 + 127 * clampScalar(e.y, -1, 1)));
      writer.writeInt8(Math.floor(0.5 + 127 * clampScalar(e.z, -1, 1)));
      writer.writeInt8(Math.floor(0.5 + 127 * clampScalar(e.w, -1, 1)));
    }),
);

/**
 * @privateRemarks
 * https://www.w3.org/TR/WGSL/#pack4xi8-builtin
 */
export const pack4xI8 = /* @__PURE__ */ builtin(
  'pack4xI8',
  { argTypes: [/* @__PURE__ */ vecOf(4, ir.i32)], returnType: ir.u32 },
  (e: v4i): number =>
    writePacked((writer) => {
      writer.writeInt8(e.x);
      writer.writeInt8(e.y);
      writer.writeInt8(e.z);
      writer.writeInt8(e.w);
    }),
);

/**
 * @privateRemarks
 * https://www.w3.org/TR/WGSL/#pack4xu8-builtin
 */
export const pack4xU8 = /* @__PURE__ */ builtin(
  'pack4xU8',
  { argTypes: [/* @__PURE__ */ vecOf(4, ir.u32)], returnType: ir.u32 },
  (e: v4u): number =>
    writePacked((writer) => {
      writer.writeUint8(e.x);
      writer.writeUint8(e.y);
      writer.writeUint8(e.z);
      writer.writeUint8(e.w);
    }),
);

/**
 * @privateRemarks
 * https://www.w3.org/TR/WGSL/#pack4xi8clamp-builtin
 */
export const pack4xI8Clamp = /* @__PURE__ */ builtin(
  'pack4xI8Clamp',
  { argTypes: [/* @__PURE__ */ vecOf(4, ir.i32)], returnType: ir.u32 },
  (e: v4i): number =>
    writePacked((writer) => {
      writer.writeInt8(clampScalar(e.x, -128, 127));
      writer.writeInt8(clampScalar(e.y, -128, 127));
      writer.writeInt8(clampScalar(e.z, -128, 127));
      writer.writeInt8(clampScalar(e.w, -128, 127));
    }),
);

/**
 * @privateRemarks
 * https://www.w3.org/TR/WGSL/#pack4xu8clamp-builtin
 */
export const pack4xU8Clamp = /* @__PURE__ */ builtin(
  'pack4xU8Clamp',
  { argTypes: [/* @__PURE__ */ vecOf(4, ir.u32)], returnType: ir.u32 },
  (e: v4u): number =>
    writePacked((writer) => {
      writer.writeUint8(clampScalar(e.x, 0, 255));
      writer.writeUint8(clampScalar(e.y, 0, 255));
      writer.writeUint8(clampScalar(e.z, 0, 255));
      writer.writeUint8(clampScalar(e.w, 0, 255));
    }),
);
