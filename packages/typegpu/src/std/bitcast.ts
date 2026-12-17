import { unsupportedTypes } from './signatures.ts';
import { lowerBitcast } from '../tgsl/stdLowering.ts';
import { dualImpl } from '../core/function/dualImpl.ts';
import { f16, f32, fromHalfBits, i32, toHalfBits, u32 } from '../data/numeric.ts';
import * as ir from '../wgsir/index.ts';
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
} from '../data/vector.ts';
import type { AnyNumericVecInstance, AnyWgslData, F16, F32, I32, U32 } from '../data/wgslTypes.ts';
import { unifyStrict } from '../wgsir/typing.ts';
import { getName } from '../shared/meta.ts';
import type { Infer } from '../shared/repr.ts';
import { comptime } from '../core/function/comptime.ts';

const bitcastAllowedSchemas = [
  /* 2 bytes */
  f16,

  /* 4 bytes */
  f32,
  i32,
  u32,
  vec2h,

  /* 6 bytes */
  vec3h,

  /* 8 bytes */
  vec2f,
  vec2i,
  vec2u,
  vec4h,

  /* 12 bytes */
  vec3f,
  vec3i,
  vec3u,

  /* 16 bytes */
  vec4f,
  vec4i,
  vec4u,
] as const;

type BitcastAllowedTypes = (typeof bitcastAllowedSchemas)[number];

const buffer = new ArrayBuffer(16);
const bufViews = {
  f32: new Float32Array(buffer),
  u32: new Uint32Array(buffer),
  i32: new Int32Array(buffer),
  u16: new Uint16Array(buffer),
};

function writeToBuffer(
  item: AnyNumericVecInstance | number,
  target: Float32Array | Uint32Array | Int32Array,
): void {
  if (typeof item === 'number') {
    target[0] = item;
  } else {
    for (let i = 0; i < item.length; i++) {
      target[i] = item[i] as number;
    }
  }
}

function writeFloat16ToBuffer(item: AnyNumericVecInstance | number, target: Uint16Array): void {
  if (typeof item === 'number') {
    target[0] = toHalfBits(item);
  } else {
    for (let i = 0; i < item.length; i++) {
      target[i] = toHalfBits(item[i] as number);
    }
  }
}

function readFromBuffer<Schema extends BitcastAllowedTypes>(
  buf: Float32Array | Uint32Array | Int32Array,
  schema: Schema,
): Infer<Schema> {
  const length = 'componentCount' in schema ? schema.componentCount : 1;
  const items = [];
  for (let i = 0; i < length; i++) {
    items.push(buf[i]);
  }
  return schema(...items) as Infer<Schema>;
}

function readFloat16FromBuffer<Schema extends BitcastAllowedTypes>(
  buf: Uint16Array,
  schema: Schema,
): Infer<Schema> {
  const length = 'componentCount' in schema ? schema.componentCount : 1;
  const items = [];
  for (let i = 0; i < length; i++) {
    items.push(fromHalfBits(buf[i] as number));
  }
  return schema(...items) as Infer<Schema>;
}

const getCpuBitcast = <In extends BitcastAllowedTypes, Out extends BitcastAllowedTypes>(
  inType: In,
  outType: Out,
) => {
  const writeToPrimitive: F32 | U32 | I32 | F16 = 'primitive' in inType ? inType.primitive : inType;
  const readFromPrimitive: F32 | U32 | I32 | F16 =
    'primitive' in outType ? outType.primitive : outType;

  return (value: Infer<In>): Infer<Out> => {
    if (writeToPrimitive.type === 'f16') {
      writeFloat16ToBuffer(value, bufViews['u16']);
    } else {
      writeToBuffer(value, bufViews[writeToPrimitive.type]);
    }
    if (readFromPrimitive.type === 'f16') {
      return readFloat16FromBuffer(bufViews['u16'], outType);
    }
    return readFromBuffer(bufViews[readFromPrimitive.type], outType);
  };
};

function bitcastFor<In extends BitcastAllowedTypes, Out extends BitcastAllowedTypes>(
  inType: In,
  outType: Out,
): (value: Infer<In>) => Infer<Out> {
  const source = ir.nodeOf(inType) as ir.TypeNode;
  const returnType = ir.nodeOf(outType) as ir.TypeNode;
  return dualImpl({
    name: 'bitcast',
    arity: 1,
    normalImpl: getCpuBitcast<In, Out>(inType, outType),
    codegenImpl: lowerBitcast,
    signature: (arg) => {
      const argTypes = unifyStrict([arg], [source]);
      if (!argTypes) throw unsupportedTypes([arg], [source]);
      return { argTypes, returnType };
    },
    sideEffects: false,
  });
}

const casts = {
  /* 2 bytes */
  f16: {
    f16: bitcastFor(f16, f16),
  },

  /* 4 bytes */
  f32: {
    f32: bitcastFor(f32, f32),
    i32: bitcastFor(f32, i32),
    u32: bitcastFor(f32, u32),
    vec2h: bitcastFor(f32, vec2h),
  },
  i32: {
    f32: bitcastFor(i32, f32),
    i32: bitcastFor(i32, i32),
    u32: bitcastFor(i32, u32),
    vec2h: bitcastFor(i32, vec2h),
  },
  u32: {
    f32: bitcastFor(u32, f32),
    i32: bitcastFor(u32, i32),
    u32: bitcastFor(u32, u32),
    vec2h: bitcastFor(u32, vec2h),
  },
  vec2h: {
    f32: bitcastFor(vec2h, f32),
    i32: bitcastFor(vec2h, i32),
    u32: bitcastFor(vec2h, u32),
    vec2h: bitcastFor(vec2h, vec2h),
  },

  /* 6 bytes */
  vec3h: {
    vec3h: bitcastFor(vec3h, vec3h),
  },

  /* 8 bytes */
  vec2f: {
    vec2f: bitcastFor(vec2f, vec2f),
    vec2i: bitcastFor(vec2f, vec2i),
    vec2u: bitcastFor(vec2f, vec2u),
    vec4h: bitcastFor(vec2f, vec4h),
  },
  vec2i: {
    vec2f: bitcastFor(vec2i, vec2f),
    vec2i: bitcastFor(vec2i, vec2i),
    vec2u: bitcastFor(vec2i, vec2u),
    vec4h: bitcastFor(vec2i, vec4h),
  },
  vec2u: {
    vec2f: bitcastFor(vec2u, vec2f),
    vec2i: bitcastFor(vec2u, vec2i),
    vec2u: bitcastFor(vec2u, vec2u),
    vec4h: bitcastFor(vec2u, vec4h),
  },
  vec4h: {
    vec2f: bitcastFor(vec4h, vec2f),
    vec2i: bitcastFor(vec4h, vec2i),
    vec2u: bitcastFor(vec4h, vec2u),
    vec4h: bitcastFor(vec4h, vec4h),
  },

  /* 12 bytes */
  vec3f: {
    vec3f: bitcastFor(vec3f, vec3f),
    vec3i: bitcastFor(vec3f, vec3i),
    vec3u: bitcastFor(vec3f, vec3u),
  },
  vec3i: {
    vec3f: bitcastFor(vec3i, vec3f),
    vec3i: bitcastFor(vec3i, vec3i),
    vec3u: bitcastFor(vec3i, vec3u),
  },
  vec3u: {
    vec3f: bitcastFor(vec3u, vec3f),
    vec3i: bitcastFor(vec3u, vec3i),
    vec3u: bitcastFor(vec3u, vec3u),
  },

  /* 16 bytes */
  vec4f: {
    vec4f: bitcastFor(vec4f, vec4f),
    vec4i: bitcastFor(vec4f, vec4i),
    vec4u: bitcastFor(vec4f, vec4u),
  },
  vec4i: {
    vec4f: bitcastFor(vec4i, vec4f),
    vec4i: bitcastFor(vec4i, vec4i),
    vec4u: bitcastFor(vec4i, vec4u),
  },
  vec4u: {
    vec4f: bitcastFor(vec4u, vec4f),
    vec4i: bitcastFor(vec4u, vec4i),
    vec4u: bitcastFor(vec4u, vec4u),
  },
} as const;

type SchemaFor<Type extends string> = Extract<AnyWgslData, { type: Type }>;

function getBitcast<
  FromType extends keyof typeof casts,
  ToType extends keyof (typeof casts)[FromType] & string,
>(from: SchemaFor<FromType>, to: SchemaFor<ToType>) {
  if ('type' in from && from.type in casts) {
    const intermediate = casts[from.type];
    if ('type' in to && to.type in intermediate) {
      return intermediate[to.type];
    }
  }
  throw new Error(`Incorrect bitcast from ${getName(from)} to ${getName(to)}.`);
}

export const bitcast = /* @__PURE__ */ comptime(getBitcast);
