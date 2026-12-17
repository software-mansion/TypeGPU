import { pointerBuiltin, pointerArgument } from '../tgsl/stdLowering.ts';
import { callTyped, knownValue } from '../core/function/callArguments.ts';
import * as ir from '../wgsir/index.ts';
import { derefType, isPtr, pointerTo } from '../wgsir/typing.ts';
import type { Value } from '../tgsl/gen/value.ts';
import { dualImpl, MissingCpuImplError } from '../core/function/dualImpl.ts';
import { warnIfNotUniformAligned } from '../core/pipeline/webgpuLimitations.ts';
import { alignmentOf } from '../data/alignmentOf.ts';
import { type buffer } from '../data/buffer.ts';
import { undecorate } from '../data/dataTypes.ts';
import { offsetsForProps } from '../data/offsets.ts';
import { strideOf } from '../data/schemaMemoryLayout.ts';
import { type _ref as ref } from '../data/ref.ts';
import { sizeOf } from '../data/sizeOf.ts';
import {
  type BaseData,
  isMat,
  isVec,
  isVecBool,
  isWgslArray,
  isWgslData,
  isWgslStruct,
  type StorableData,
} from '../data/wgslTypes.ts';
import { typeName as describeType } from '../tgsl/gen/typeName.ts';
import { setName } from '../shared/meta.ts';
import type { InferGPU } from '../shared/repr.ts';
import { $gpuCallable } from '../shared/symbols.ts';
import { type DualFn } from '../types.ts';

// ----------
// Public API
// ----------

type ViewSchema = StorableData | ((count: number) => StorableData);

type UnwrapViewSchema<T> = T extends BaseData
  ? T
  : T extends (count: number) => infer TSchema
    ? TSchema extends BaseData
      ? TSchema
      : never
    : never;

type BufferViewFn = <TSchema extends ViewSchema>(
  schema: TSchema,
  buffer: buffer,
  byteOffset: number,
) => ref<InferGPU<UnwrapViewSchema<TSchema>>>;

type BufferArrayViewFn = <TSchema extends (count: number) => StorableData>(
  schema: TSchema,
  buffer: buffer,
  byteOffset: number,
  byteSize: number,
) => ref<InferGPU<UnwrapViewSchema<TSchema>>>;

/**
 * Reads the bytes of a `d.buffer` at `byteOffset` as `schema`, mirroring WGSL's `bufferView<T>`.
 * Returns a reference: access its members and elements directly, and read or write the whole value with `.$`.
 * The reference is mutable if the buffer is.
 *
 * A runtime-sized schema, such as `d.arrayOf(d.f32)`, extends to the end of the buffer.
 * The offset must be a multiple of the schema's alignment, and the schema must satisfy
 * the layout constraints of the buffer's address space.
 *
 * @example
 * const header = std.bufferView(Header, packet.$, 0);
 * header.count += 1;
 * std.bufferView(d.u32, packet.$, 64).$ = 7;
 */
export const bufferView = /* @__PURE__ */ createBufferViewFn(
  'bufferView',
) as unknown as DualFn<BufferViewFn>;

/**
 * Reads `byteSize` bytes of a `d.buffer` at `byteOffset` as a runtime-sized `schema`,
 * mirroring WGSL's `bufferArrayView<T>`. Use it to bound arrays that don't extend to the end
 * of the buffer: their `length` covers only `byteSize` bytes.
 * The schema must satisfy the layout constraints of the buffer's address space.
 *
 * @example
 * const indices = std.bufferArrayView(d.arrayOf(d.u32), packet.$, 16, indexCount * 4);
 */
export const bufferArrayView = /* @__PURE__ */ createBufferViewFn(
  'bufferArrayView',
) as unknown as DualFn<BufferArrayViewFn>;

/**
 * Returns the size of a `d.buffer` in bytes, mirroring WGSL's `bufferLength`.
 */
export const bufferLength = /* @__PURE__ */ dualImpl<(buffer: buffer) => number>({
  name: 'bufferLength',
  arity: 1,
  normalImpl: 'bufferLength is not supported outside of CODEGEN mode.',
  signature: (buffer) => {
    assertBuffer('bufferLength', buffer);
    return { argTypes: [buffer], returnType: ir.u32 };
  },
  codegenImpl: pointerBuiltin('bufferLength', false),
  sideEffects: false,
});

// --------------
// Implementation
// --------------

type ViewFnName = 'bufferView' | 'bufferArrayView';

const viewableScalars = new Set(['f32', 'f16', 'i32', 'u32']);

function createBufferViewFn(name: ViewFnName) {
  const impl = (() => {
    throw new MissingCpuImplError(`${name} is not supported outside of CODEGEN mode.`);
  }) as DualFn<(...args: unknown[]) => never>;
  setName(impl, name);
  impl.toString = () => name;

  impl[$gpuCallable] = (ctx, [schemaArg, bufferArg, ...indices]) => {
    const [offsetArg, sizeArg] = indices;
    if (!schemaArg || !bufferArg || !offsetArg || (name === 'bufferArrayView' && !sizeArg)) {
      throw new Error(`Missing arguments to std.${name}.`);
    }

    const schema = unwrapViewSchema(name, schemaArg);
    const viewType = ctx.resolveType(schema);
    const typeName = describeType(viewType);
    assertViewable(name, typeName, schema);
    const buffer = pointerArgument(ctx.toNode(bufferArg));
    const ptr = buffer[1];
    const bytes = assertBuffer(name, ptr);
    if (!isPtr(ptr) || (ptr[1] !== 'storage' && ptr[1] !== 'uniform' && ptr[1] !== 'workgroup')) {
      throw new Error(
        `std.${name} needs a buffer in the storage, uniform or workgroup address space.`,
      );
    }
    if (ptr[1] === 'uniform') warnIfNotUniformAligned(schema);

    return callTyped(
      ctx,
      {
        name,
        arity: name === 'bufferArrayView' ? 3 : 2,
        sideEffects: false,
        signature: (bufferType, ...indices) => ({
          argTypes: [bufferType, ...indices.map((t) => (t === ir.i32 ? ir.i32 : ir.u32))],
          returnType: pointerTo(viewType, ptr[1], ptr[3]),
        }),
        lower: (_ctx, args, type) => {
          assertViewFits(name, typeName, schema, bytes, args[1] as ir.ExprNode, args[2]);
          return [ir.builtinCallKind, type, name, args];
        },
      },
      [buffer, ...indices],
    );
  };

  return impl;
}

function unwrapViewSchema(name: ViewFnName, arg: Value): BaseData {
  const value = knownValue(arg)?.value;
  const schema = !isWgslData(value) && typeof value === 'function' ? value(0) : value;
  if (!isWgslData(schema)) {
    throw new Error(`std.${name} expects a schema as its first argument.`);
  }

  const runtimeSized = Number.isNaN(sizeOf(schema));
  if (name === 'bufferArrayView' && !runtimeSized) {
    throw new Error(
      `std.bufferArrayView needs a runtime-sized schema, such as d.arrayOf(d.u32). Use std.bufferView for '${schema}'.`,
    );
  }
  return undecorate(schema);
}

function assertViewable(name: ViewFnName, typeName: string, schema: BaseData): void {
  const inner = undecorate(schema);
  if (isWgslStruct(inner)) {
    for (const prop of Object.values(inner.propTypes)) {
      assertViewable(name, typeName, prop);
    }
    return;
  }
  if (isWgslArray(inner)) {
    assertViewable(name, typeName, inner.elementType);
    return;
  }
  const viewable =
    viewableScalars.has(inner.type) || (isVec(inner) && !isVecBool(inner)) || isMat(inner);
  if (!viewable) {
    throw new Error(
      `std.${name} cannot view '${typeName}', because it contains '${inner.type}', and views can only hold host-shareable types without atomics.`,
    );
  }
}

function assertBuffer(name: ViewFnName | 'bufferLength', dataType: ir.TypeNode): number {
  const inner = derefType(dataType);
  if (typeof inner !== 'object' || inner[0] !== ir.bufferKind) {
    throw new Error(
      `std.${name} expects a d.buffer, got '${describeType(inner)}'. Declare the buffer with d.buffer(n).`,
    );
  }
  return typeof inner[1] === 'number' ? inner[1] : 0;
}

/**
 * Where the runtime-sized array of `schema` starts, and the distance between its elements.
 */
function runtimeArrayOf(schema: BaseData): { offset: number; stride: number } | undefined {
  if (isWgslArray(schema)) {
    return schema.elementCount === 0 ? { offset: 0, stride: strideOf(schema) } : undefined;
  }
  if (isWgslStruct(schema)) {
    const [key, lastProp] = Object.entries(schema.propTypes).pop() as [string, BaseData];
    const tail = runtimeArrayOf(undecorate(lastProp));
    return (
      tail && {
        offset: (offsetsForProps(schema)[key]?.offset ?? 0) + tail.offset,
        stride: tail.stride,
      }
    );
  }
  return undefined;
}

function assertViewFits(
  name: ViewFnName,
  typeName: string,
  schema: BaseData,
  byteSize: number,
  offsetArg: ir.ExprNode,
  sizeArg: ir.ExprNode | undefined,
): void {
  const tail = runtimeArrayOf(schema);
  const minSize = tail ? tail.offset + tail.stride : sizeOf(schema);

  const size = sizeArg && knownValue(sizeArg)?.value;
  if (tail && typeof size === 'number') {
    if (size < minSize) {
      throw new Error(
        `std.${name} cannot view '${typeName}' in ${size} bytes, because it needs at least ${minSize}.`,
      );
    }
    if ((size - tail.offset) % tail.stride !== 0) {
      throw new Error(
        `std.${name} cannot view '${typeName}' in ${size} bytes, because its array does not end on a whole element (stride ${tail.stride}).`,
      );
    }
  }

  const offset = knownValue(offsetArg)?.value;
  if (typeof offset !== 'number') {
    return;
  }

  const alignment = alignmentOf(schema);
  if (offset % alignment !== 0) {
    throw new Error(
      `std.${name} cannot view '${typeName}' at byte ${offset}, because the offset is not a multiple of its alignment (${alignment}).`,
    );
  }

  const viewSize = typeof size === 'number' ? size : minSize;
  if (byteSize > 0 && offset + viewSize > byteSize) {
    throw new Error(
      `std.${name} cannot view '${typeName}' at byte ${offset} of d.buffer(${byteSize}), because the view needs ${viewSize} bytes and only ${Math.max(byteSize - offset, 0)} are left.`,
    );
  }
}
