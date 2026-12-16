import type { TgpuMutable } from '../../core/buffer/bufferBinding.ts';
import { fn, type TgpuFn } from '../../core/function/tgpuFn.ts';
import { slot } from '../../core/slot/slot.ts';
import { privateVar } from '../../core/variable/tgpuVariable.ts';
import type { AnyData } from '../../data/dataTypes.ts';
import { mat2x2f, mat3x3f, mat4x4f } from '../../data/matrix.ts';
import { bool, f16, f32, i32, u32 } from '../../data/numeric.ts';
import { sizeOf } from '../../data/sizeOf.ts';
import {
  vec2b,
  vec2f,
  vec2h,
  vec2i,
  vec2u,
  vec3b,
  vec3f,
  vec3h,
  vec3i,
  vec3u,
  vec4b,
  vec4f,
  vec4h,
  vec4i,
  vec4u,
} from '../../data/vector.ts';
import {
  type AnyWgslData,
  type Atomic,
  type BaseData,
  isWgslArray,
  isWgslStruct,
  type U32,
  type Void,
  type WgslArray,
} from '../../data/wgslTypes.ts';
import { getName } from '../../shared/meta.ts';
import type { ResolutionCtx } from '../../types.ts';
import { typeNodeOf } from '../../data/wgsirNode.ts';
import * as wgsir from '../../wgsir/index.ts';
import { irImplementation } from '../../core/function/irImplementation.ts';
import type { LogGeneratorOptions, SerializedLogCallData } from './types.ts';

// ------------------
// IR building blocks
// ------------------

// The serializers are built as IR, since the library can't use 'use gpu' functions. They used to be
// WGSL strings, and are flagged to keep their signatures spelled like those (`array<u32,4>`).

function int(value: number): wgsir.LiteralNode {
  return [wgsir.literalKind, wgsir.abstractInt, value];
}

function param(nameHint: string, schema: BaseData): wgsir.ParamDecl {
  return [wgsir.paramKind, typeNodeOf(schema), nameHint, []];
}

function fnDecl(
  nameHint: string | undefined,
  params: wgsir.ParamDecl[],
  statements: wgsir.Stmt[],
  returnType: wgsir.TypeNode = wgsir.voidType,
): wgsir.FnDecl {
  return [wgsir.fnKind, returnType, nameHint, params, [wgsir.blockKind, statements], [], [], true];
}

function call(ctx: ResolutionCtx, callee: unknown, args: wgsir.Expr[]): wgsir.CallNode {
  return [wgsir.callKind, wgsir.voidType, ctx.resolve(callee).value as wgsir.FnDecl, args];
}

function builtinCall(name: string, args: wgsir.Expr[]): wgsir.BuiltinCallNode {
  return [wgsir.builtinCallKind, wgsir.u32, name, args];
}

/** The element of a vector (or a column of a matrix) */
function elementType(type: wgsir.TypeNode): wgsir.TypeNode {
  if (wgsir.isMatrixType(type)) {
    // A column has as many elements as the matrix has rows
    const rows = (type[0] - wgsir.mat2x2Kind) % 3;
    return [(wgsir.vec2Kind + rows) as typeof wgsir.vec2Kind, type[1] ?? wgsir.f32];
  }
  return (type as wgsir.VectorTypeNode)[1] as wgsir.TypeNode;
}

function component(value: wgsir.Expr, c: string): wgsir.SwizzleNode {
  return [wgsir.swizzleKind, elementType(value[1]), value, c];
}

function at(value: wgsir.Expr, index: number): wgsir.IndexNode {
  return [wgsir.indexKind, elementType(value[1]), value, int(index)];
}

/** `bitcast<u32>(value)` */
function bitcast(value: wgsir.Expr): wgsir.BuiltinCallNode {
  return builtinCall('bitcast', [value]);
}

/** `u32(value)` */
function toU32(value: wgsir.Expr): wgsir.ConstructNode {
  return [wgsir.constructKind, wgsir.u32, [value]];
}

/** `pack2x16float(vec2f(f32(x), f32(y)))`, or `pack2x16float(vec2f(f32(x), 0.))` */
function packHalves(x: wgsir.Expr, y?: wgsir.Expr): wgsir.BuiltinCallNode {
  const toF32 = (v: wgsir.Expr): wgsir.ConstructNode => [wgsir.constructKind, wgsir.f32, [v]];
  const second: wgsir.Expr = y ? toF32(y) : [wgsir.literalKind, wgsir.abstractFloat, 0];
  return builtinCall('pack2x16float', [
    [wgsir.constructKind, [wgsir.vec2Kind, wgsir.f32], [toF32(x), second]],
  ]);
}

const xyzw = ['x', 'y', 'z', 'w'];

/** Each of the `count` components of `v`, converted with `convert` */
function components(count: number, convert: (c: wgsir.Expr) => wgsir.Expr) {
  return (v: wgsir.Expr) => xyzw.slice(0, count).map((c) => convert(component(v, c)));
}

/** `m[i][j]` of each column of an `n`-by-`n` matrix, padded with zeros up to 4-element columns */
function matrixWords(n: number) {
  return (m: wgsir.Expr) => {
    const words: wgsir.Expr[] = [];
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        words.push(bitcast(at(at(m, i), j)));
      }
      if (n === 3) {
        words.push([wgsir.literalKind, wgsir.u32, 0]);
      }
    }
    return words;
  };
}

const identity = (value: wgsir.Expr) => value;

/**
 * The u32 words that each kind of value is serialized to, and the name of the parameter that
 * holds the value.
 */
const serializedWords: Record<string, [BaseData, string, (value: wgsir.Expr) => wgsir.Expr[]]> = {
  f32: [f32, 'n', (n) => [bitcast(n)]],
  f16: [f16, 'n', (n) => [packHalves(n)]],
  i32: [i32, 'n', (n) => [bitcast(n)]],
  u32: [u32, 'n', (n) => [n]],
  bool: [bool, 'b', (b) => [toU32(b)]],
  vec2f: [vec2f, 'v', components(2, bitcast)],
  vec3f: [vec3f, 'v', components(3, bitcast)],
  vec4f: [vec4f, 'v', components(4, bitcast)],
  vec2h: [vec2h, 'v', (v) => [packHalves(component(v, 'x'), component(v, 'y'))]],
  vec3h: [
    vec3h,
    'v',
    (v) => [packHalves(component(v, 'x'), component(v, 'y')), packHalves(component(v, 'z'))],
  ],
  vec4h: [
    vec4h,
    'v',
    (v) => [
      packHalves(component(v, 'x'), component(v, 'y')),
      packHalves(component(v, 'z'), component(v, 'w')),
    ],
  ],
  vec2i: [vec2i, 'v', components(2, bitcast)],
  vec3i: [vec3i, 'v', components(3, bitcast)],
  vec4i: [vec4i, 'v', components(4, bitcast)],
  vec2u: [vec2u, 'v', components(2, identity)],
  vec3u: [vec3u, 'v', components(3, identity)],
  vec4u: [vec4u, 'v', components(4, identity)],
  'vec2<bool>': [vec2b, 'v', components(2, toU32)],
  'vec3<bool>': [vec3b, 'v', components(3, toU32)],
  'vec4<bool>': [vec4b, 'v', components(4, toU32)],
  mat2x2f: [mat2x2f, 'm', matrixWords(2)],
  mat3x3f: [mat3x3f, 'm', matrixWords(3)],
  mat4x4f: [mat4x4f, 'm', matrixWords(4)],
};

// --------------
// Serializer map
// --------------

type SerializerMap = {
  [K in AnyWgslData['type']]?: TgpuFn<(args_0: Extract<AnyWgslData, { type: K }>) => Void>;
};

/**
 * The serializers are only needed when shaders log something, so they're created on first use
 * instead of on import (creating them is not free, and most apps never log from shaders).
 */
function createSerializerState() {
  const dataBlockIndex = privateVar(u32, 0).$name('dataBlockIndex');
  const dataByteIndex = privateVar(u32, 0).$name('dataByteIndex');
  const dataBufferSlot = slot().$name('dataBuffer');

  // let i = dataByteIndex;
  // dataByteIndex = dataByteIndex + 1u;
  // return i;
  const nextByteIndex = fn(
    [],
    u32,
  )(
    irImplementation((ctx, { nameHint }) => {
      const byteIndex = ctx.resolve(dataByteIndex).value as wgsir.GlobalVarDecl;
      const i: wgsir.LetDecl = [wgsir.letKind, wgsir.u32, 'i', byteIndex];
      // Bare, because that's how it was always spelled
      const next: wgsir.BinaryNode = [
        wgsir.binaryKind,
        wgsir.u32,
        '+',
        byteIndex,
        [wgsir.literalKind, wgsir.u32, 1],
        true,
      ];
      return fnDecl(
        nameHint,
        [],
        [i, [wgsir.assignKind, '=', byteIndex, next], [wgsir.returnKind, i]],
        wgsir.u32,
      );
    }),
  ).$name('nextByteIndex');

  /** `dataBuffer[dataBlockIndex].serializedData[nextByteIndex()]` */
  const nextWord = (ctx: ResolutionCtx): wgsir.IndexNode => {
    const buffer = ctx.resolve(dataBufferSlot).value as wgsir.GlobalVarDecl;
    const blockIndex = ctx.resolve(dataBlockIndex).value as wgsir.GlobalVarDecl;
    const entryType = (buffer[1] as wgsir.ArrayTypeNode)[1] as wgsir.StructTypeNode;
    const wordsType = (entryType[2].find(([name]) => name === 'serializedData') as
      | wgsir.StructMemberNode
      | undefined)?.[1] as wgsir.TypeNode;
    const entry: wgsir.IndexNode = [wgsir.indexKind, entryType, buffer, blockIndex];
    return [
      wgsir.indexKind,
      wgsir.u32,
      [wgsir.memberKind, wordsType, entry, 'serializedData'],
      [wgsir.callKind, wgsir.u32, ctx.resolve(nextByteIndex).value as wgsir.FnDecl, []],
    ];
  };

  const serializerMap: SerializerMap = {};
  for (const [type, [schema, paramName, words]] of Object.entries(serializedWords)) {
    const serializer = fn([schema as AnyWgslData])(
      irImplementation((ctx, { nameHint }) => {
        const value = param(paramName, schema);
        const statements: wgsir.Stmt[] = words(value).map((word) => [
          wgsir.assignKind,
          '=',
          nextWord(ctx),
          word,
        ]);
        return fnDecl(nameHint, [value], statements);
      }),
    ).$name(`serialize${(type[0] as string).toLocaleUpperCase()}${type.slice(1)}`);
    // oxlint-disable-next-line typescript/no-explicit-any -- the keys match the schemas
    (serializerMap as Record<string, any>)[type] = serializer;
  }

  return { dataBlockIndex, dataByteIndex, dataBufferSlot, serializerMap };
}

let serializerState: ReturnType<typeof createSerializerState> | undefined;

function getSerializerState() {
  if (!serializerState) {
    serializerState = createSerializerState();
  }
  return serializerState;
}

// -------
// Helpers
// -------

/**
 * Returns a serializer TGPU function for a given WGSL data type.
 * If the data type is a base type, one of the preexisting functions (with the `dataBufferSlot` filled) is returned.
 * Otherwise, a new function is generated.
 *
 * @param dataType - The WGSL data type descriptor to return a serializer for
 * @param dataBuffer - A buffer to store serialized log call data (a necessary external for the returned function)
 */
function getSerializer<T extends BaseData>(
  dataType: T,
  dataBuffer: TgpuMutable<WgslArray<SerializedLogCallData>>,
): TgpuFn<(args_0: T) => Void> {
  const { serializerMap, dataBufferSlot } = getSerializerState();
  const maybeSerializer = serializerMap[dataType.type as AnyWgslData['type']];
  if (maybeSerializer) {
    return (maybeSerializer as TgpuFn<(args_0: T) => Void>).with(dataBufferSlot, dataBuffer);
  }
  if (isWgslStruct(dataType)) {
    const props = Object.keys(dataType.propTypes);
    const propTypes = Object.values(dataType.propTypes);
    const propsSerializer = createCompoundSerializer(propTypes, dataBuffer);
    // propsSerializer(arg.a, arg.b, ...);
    return fn([dataType])(
      irImplementation((ctx, { nameHint }) => {
        const arg = param('arg', dataType);
        const members = props.map(
          (prop, i): wgsir.MemberNode => [
            wgsir.memberKind,
            typeNodeOf(propTypes[i]),
            arg,
            prop,
          ],
        );
        return fnDecl(nameHint, [arg], [call(ctx, propsSerializer, members)]);
      }),
    ).$name(`${getName(dataType) ?? 'struct'}Serializer`);
  }
  if (isWgslArray(dataType)) {
    const elementType = dataType.elementType as AnyWgslData;
    const length = dataType.elementCount;
    const elementSerializer = getSerializer(elementType, dataBuffer);
    // elementSerializer(arg[0]); elementSerializer(arg[1]); ...
    return fn([dataType])(
      irImplementation((ctx, { nameHint }) => {
        const arg = param('arg', dataType);
        const elementNode = typeNodeOf(elementType);
        const statements = Array.from({ length }, (_, i) =>
          call(ctx, elementSerializer, [[wgsir.indexKind, elementNode, arg, int(i)]]),
        );
        return fnDecl(nameHint, [arg], statements);
      }),
    ).$name('arraySerializer');
  }
  throw new Error(`Cannot serialize data of type ${dataType.type}`);
}

/**
 * Creates a compound serializer TGPU function that serializes multiple arguments of different types to the data buffer.
 *
 * @param dataTypes - Array of WGSL data types that define the types of arguments to be serialized
 * @param dataBuffer - A buffer to store serialized log call data (a necessary external for the returned function)
 */
function createCompoundSerializer(
  dataTypes: BaseData[],
  dataBuffer: TgpuMutable<WgslArray<SerializedLogCallData>>,
) {
  const serializers = dataTypes.map((arg) => getSerializer(arg, dataBuffer));

  // serializer0(_arg_0); serializer1(_arg_1); ...
  return fn(dataTypes as AnyData[])(
    irImplementation((ctx, { nameHint }) => {
      const params = dataTypes.map((type, i) => param(`_arg_${i}`, type));
      const statements: wgsir.Stmt[] = params.map((arg, i) =>
        call(ctx, serializers[i], [arg]),
      );
      // Without any arguments, the body used to be an empty line
      return fnDecl(nameHint, params, statements.length > 0 ? statements : [wgsir.blankLineStmt]);
    }),
  ).$name('compoundSerializer');
}

/**
 * Creates a TGPU function that serializes data to the log buffer.
 *
 * @param id - Identifier for this logging function instance
 * @param dataTypes - Array of WGSL data types that will be logged by this function
 * @param dataBuffer - Mutable buffer array to store serialized log call data
 * @param indexBuffer - Atomic counter buffer to track the next available log data slot
 * @param logOptions - Configuration options
 */
export function createLoggingFunction(
  id: number,
  dataTypes: AnyWgslData[],
  dataBuffer: TgpuMutable<WgslArray<SerializedLogCallData>>,
  indexBuffer: TgpuMutable<Atomic<U32>>,
  logOptions: Required<LogGeneratorOptions>,
): TgpuFn {
  const serializedSize = dataTypes.map(sizeOf).reduce((a, b) => a + b, 0);
  if (serializedSize > logOptions.logSizeLimit) {
    throw new Error(
      `Logged data needs to fit in ${logOptions.logSizeLimit} bytes (one of the logs requires ${serializedSize} bytes). Consider increasing the limit by passing appropriate options to tgpu.init().`,
    );
  }

  const { dataBlockIndex, dataByteIndex } = getSerializerState();
  const compoundSerializer = createCompoundSerializer(dataTypes, dataBuffer).$name(
    `log${id}serializer`,
  );
  // dataBlockIndex = atomicAdd(&indexBuffer, 1);
  // if (dataBlockIndex >= logCountLimit) {
  //   return;
  // }
  // dataBuffer[dataBlockIndex].id = id;
  // dataByteIndex = 0;
  //
  // compoundSerializer(_arg_0, _arg_1, ...);
  return fn(dataTypes)(
    irImplementation((ctx, { nameHint }) => {
      const blockIndex = ctx.resolve(dataBlockIndex).value as wgsir.GlobalVarDecl;
      const counter = ctx.resolve(indexBuffer).value as wgsir.GlobalVarDecl;
      const buffer = ctx.resolve(dataBuffer).value as wgsir.GlobalVarDecl;
      const byteIndex = ctx.resolve(dataByteIndex).value as wgsir.GlobalVarDecl;
      const params = dataTypes.map((type, i) => param(`_arg_${i}`, type));

      const entryType = (buffer[1] as wgsir.ArrayTypeNode)[1];
      const entry: wgsir.IndexNode = [wgsir.indexKind, entryType, buffer, blockIndex];
      const counterPtr: wgsir.AddressOfNode = [
        wgsir.addressOfKind,
        [wgsir.ptrKind, 'storage', counter[1], 'read_write'],
        counter,
        true,
      ];
      return fnDecl(
        nameHint,
        params,
        [
          // The text this replaces declared `dataBlockIndex` before `indexBuffer`
          [wgsir.useKind, blockIndex],
          [wgsir.assignKind, '=', blockIndex, builtinCall('atomicAdd', [counterPtr, int(1)])],
          [
            wgsir.ifKind,
            // Bare, because that's how it was always spelled
            [wgsir.binaryKind, wgsir.bool, '>=', blockIndex, int(logOptions.logCountLimit), true],
            [wgsir.blockKind, [[wgsir.returnKind, undefined]]],
            undefined,
          ],
          [wgsir.assignKind, '=', [wgsir.memberKind, wgsir.u32, entry, 'id'], int(id)],
          [wgsir.assignKind, '=', byteIndex, int(0)],
          wgsir.blankLineStmt,
          call(ctx, compoundSerializer, params),
        ],
      );
    }),
  ).$name(`log${id}`);
}
