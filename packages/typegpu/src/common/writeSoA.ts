import { roundUp } from '../mathUtils.ts';
import type { Undecorate } from '../data/dataTypes.ts';
import { sizeOf } from '../data/sizeOf.ts';
import { strideOf } from '../data/schemaMemoryLayout.ts';
import type { BaseData, TypedArrayFor, WgslArray, WgslStruct } from '../data/wgslTypes.ts';
import type { BufferWriteOptions, TgpuBuffer } from '../core/buffer/buffer.ts';
import { getName } from '../shared/meta.ts';
import type { Prettify } from '../shared/utilityTypes.ts';
import { fieldsOf } from './soaLayout.ts';
import { scatterSoA } from './soaScatter.ts';

type PackedScalarFor<T> =
  Undecorate<T> extends WgslArray<infer TElement> ? PackedScalarFor<TElement> : Undecorate<T>;

type PackedSoAInputFor<T> = TypedArrayFor<PackedScalarFor<T>>;

type SoAFieldsFor<T extends Record<string, BaseData>> = {
  [K in keyof T as [PackedSoAInputFor<T[K]>] extends [never] ? never : K]: PackedSoAInputFor<T[K]>;
};

type SoAInputFor<T extends Record<string, BaseData>> = [keyof T] extends [keyof SoAFieldsFor<T>]
  ? Prettify<SoAFieldsFor<T>>
  : never;

// Mirrors the check in `buffer.write()`. That check only runs after the data has been
// scattered into `buffer.arrayBuffer`, so we check up front to leave it untouched on failure.
function assertAlignedWrite(buffer: TgpuBuffer<BaseData>, startOffset: number, endOffset: number) {
  // Writes that reach the end of the schema also cover the padding up to a multiple of 4
  const paddedEndOffset = endOffset === sizeOf(buffer.dataType) ? roundUp(endOffset, 4) : endOffset;

  if (startOffset % 4 !== 0 || (paddedEndOffset - startOffset) % 4 !== 0) {
    throw new Error(
      `Cannot write to bytes ${startOffset}-${endOffset} of buffer '${getName(buffer) ?? '<unnamed>'}'. ` +
        'WebGPU requires writes to start and end at a multiple of 4 bytes. ' +
        'Align the range to 4 bytes, write the whole buffer, or use 4-byte elements (e.g. d.u32 instead of d.u16).',
    );
  }
}

export function writeSoA<TProps extends Record<string, BaseData>>(
  buffer: TgpuBuffer<WgslArray<WgslStruct<TProps>>>,
  data: SoAInputFor<TProps>,
  options?: BufferWriteOptions,
): void {
  const arrayBuffer = buffer.arrayBuffer;
  const startOffset = options?.startOffset ?? 0;
  const bufferSize = sizeOf(buffer.dataType);
  const soaData = data as Record<string, ArrayBufferView | undefined>;
  const counts = fieldsOf(buffer.dataType.elementType).flatMap((field) => {
    const column = soaData[field.key];
    return column && field.packedSize > 0 ? [Math.floor(column.byteLength / field.packedSize)] : [];
  });
  const naturalSize =
    counts.length > 0 ? Math.min(...counts) * strideOf(buffer.dataType) : undefined;
  const endOffset =
    options?.endOffset ??
    (naturalSize === undefined ? bufferSize : Math.min(startOffset + naturalSize, bufferSize));

  // Writes to mapped memory have no alignment rules
  if (buffer.buffer.mapState !== 'mapped') {
    assertAlignedWrite(buffer, startOffset, endOffset);
  }

  scatterSoA(new Uint8Array(arrayBuffer), buffer.dataType, soaData, startOffset, endOffset);
  buffer.write(arrayBuffer, { startOffset, endOffset });
}

export namespace writeSoA {
  export type InputFor<TProps extends Record<string, BaseData>> = SoAInputFor<TProps>;
}
