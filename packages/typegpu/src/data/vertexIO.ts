import type { VertexFormat } from '../shared/vertexFormat.ts';
import { fromHalfBits, toHalfBits } from './halfBits.ts';
import type { FormatToWGSLType } from './vertexFormatData.ts';
import { vec4f } from './vector.ts';

type EmitWrite = (method: string, address: string, value: string) => string;

export type VertexIO = {
  byteSize: number;
  read(view: DataView, offset: number, little: boolean): unknown;
  write(view: DataView, offset: number, value: unknown, little: boolean): void;
  build(offset: string, value: string, emit: EmitWrite, partial: boolean): string;
};

// The interpreter and the JIT use the same component encoding.
const components = {
  uint8: ['Uint8', 1],
  sint8: ['Int8', 1],
  unorm8: ['Uint8', 1, 255],
  snorm8: ['Int8', 1, 127],
  uint16: ['Uint16', 2],
  sint16: ['Int16', 2],
  unorm16: ['Uint16', 2, 65535],
  snorm16: ['Int16', 2, 32767],
  float16: ['Float16', 2],
  float32: ['Float32', 4],
  uint32: ['Uint32', 4],
  sint32: ['Int32', 4],
} as const;

export function componentIO(
  format: VertexFormat,
  schema: FormatToWGSLType<VertexFormat>,
): VertexIO {
  const component = format.split('x')[0] as keyof typeof components;
  const [encoding, width, scale] = components[component];
  const count = 'componentCount' in schema ? schema.componentCount : 1;
  const getter = encoding === 'Float16' ? 'getUint16' : (`get${encoding}` as const);
  const setter = encoding === 'Float16' ? 'setUint16' : (`set${encoding}` as const);
  const channels = ['x', 'y', 'z', 'w'] as const;

  return {
    byteSize: width * count,
    read(view, offset, little) {
      function readLane(i: number) {
        const addr = offset + i * width;
        const lane = view[getter](addr, little);
        if (encoding === 'Float16') return fromHalfBits(lane);
        return scale ? lane / scale : lane;
      }
      if (count === 1) return readLane(0);
      const vector = schema as (...lanes: number[]) => unknown;
      if (count === 2) return vector(readLane(0), readLane(1));
      if (count === 3) return vector(readLane(0), readLane(1), readLane(2));
      return vector(readLane(0), readLane(1), readLane(2), readLane(3));
    },

    write(view, offset, value, little) {
      function writeLane(i: number, x: number) {
        const lane = encoding === 'Float16' ? toHalfBits(x) : scale ? Math.round(x * scale) : x;
        view[setter](offset + i * width, lane, little);
      }
      if (count === 1) return writeLane(0, value as number);
      const v = value as VertexLanes;
      writeLane(0, v.x);
      writeLane(1, v.y);
      if (count >= 3) writeLane(2, v.z);
      if (count === 4) writeLane(3, v.w);
    },

    build(offset, value, emit) {
      return Array.from({ length: count }, (_, i) => {
        const lane = count === 1 ? value : `${value}.${channels[i]}`;
        return emit(
          `set${encoding}`,
          `(${offset} + ${i * width})`,
          scale ? `Math.round(${lane} * ${scale})` : lane,
        );
      }).join('');
    },
  };
}

type VertexLanes = Record<'x' | 'y' | 'z' | 'w', number>;

// Both special formats are written as one block, even for partial writes.
function block(offset: string, code: string, partial: boolean) {
  return partial ? `if ((${offset}) < endOffset) {\n${code}}\n` : code;
}

const pack = (x: number, mask: number) => Math.round(Math.max(0, Math.min(1, x)) * mask) & mask;

export const rgb10a2: VertexIO = {
  byteSize: 4,
  read(view, offset, little) {
    const n = view.getUint32(offset, little);
    return vec4f(
      (n & 1023) / 1023,
      ((n >>> 10) & 1023) / 1023,
      ((n >>> 20) & 1023) / 1023,
      (n >>> 30) / 3,
    );
  },
  write(view, offset, value, little) {
    const v = value as VertexLanes;
    view.setUint32(
      offset,
      pack(v.x, 1023) | (pack(v.y, 1023) << 10) | (pack(v.z, 1023) << 20) | (pack(v.w, 3) << 30),
      little,
    );
  },
  build(offset, value, _, partial) {
    const code = `output.setUint32(${offset}, (Math.round(Math.max(0, Math.min(1, ${value}.x))*1023)&0x3FF)|((Math.round(Math.max(0, Math.min(1, ${value}.y))*1023)&0x3FF)<<10)|((Math.round(Math.max(0, Math.min(1, ${value}.z))*1023)&0x3FF)<<20)|((Math.round(Math.max(0, Math.min(1, ${value}.w))*3)&3)<<30), littleEndian);\n`;
    return block(offset, code, partial);
  },
};

const bgra = ['z', 'y', 'x', 'w'] as const;

export const bgra8: VertexIO = {
  byteSize: 4,
  read(view, offset) {
    const b = view.getUint8(offset);
    const g = view.getUint8(offset + 1);
    const r = view.getUint8(offset + 2);
    return vec4f(r / 255, g / 255, b / 255, view.getUint8(offset + 3) / 255);
  },
  write(view, offset, value) {
    const v = value as VertexLanes;
    view.setUint8(offset, Math.round(v.z * 255));
    view.setUint8(offset + 1, Math.round(v.y * 255));
    view.setUint8(offset + 2, Math.round(v.x * 255));
    view.setUint8(offset + 3, Math.round(v.w * 255));
  },
  build(offset, value, _, partial) {
    const code = bgra
      .map(
        (c, i) =>
          `output.setUint8((${offset} + ${i}), Math.round(${value}.${c} * 255), littleEndian);\n`,
      )
      .join('');
    return block(offset, code, partial);
  },
};
