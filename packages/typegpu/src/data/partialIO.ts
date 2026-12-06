import { BufferWriter, getSystemEndianness } from 'typed-binary';
import { isWgslBuffer } from './buffer.ts';
import { getCompiledWriter } from './compiledIO.ts';
import { bytesOf, writeData } from './dataIO.ts';
import { isDisarray, isUnstruct, undecorate } from './dataTypes.ts';
import { offsetsForProps } from './offsets.ts';
import { sizeOf } from './sizeOf.ts';
import { strideOf } from './schemaMemoryLayout.ts';
import type * as wgsl from './wgslTypes.ts';
import { isWgslArray, isWgslStruct, type BaseData } from './wgslTypes.ts';
import type { InferPatch } from '../shared/repr.ts';

export interface WriteInstruction {
  data: Uint8Array<ArrayBuffer>;
  gpuOffset: number;
  /** How many bytes to upload. Can be larger than `data`, e.g. to cover trailing padding. */
  uploadSize: number;
}

/**
 * Converts `{idx, value}[]` sparse arrays into `Record<number, T>` format.
 */
export function convertPartialToPatch(schema: wgsl.BaseData, data: unknown): unknown {
  if (data === undefined || data === null) {
    return data;
  }

  const inner = undecorate(schema);

  if (isWgslStruct(inner) || isUnstruct(inner)) {
    const result: Record<string, unknown> = {};
    const record = data as Record<string, unknown>;
    for (const key of Object.keys(inner.propTypes)) {
      const subSchema = inner.propTypes[key];
      const value = record[key];
      if (value !== undefined && subSchema) {
        result[key] = convertPartialToPatch(subSchema, value);
      }
    }
    return result;
  }

  if (isWgslArray(inner) || isDisarray(inner)) {
    const result: Record<number, unknown> = {};
    for (const { idx, value } of data as { idx: number; value: unknown }[]) {
      result[idx] = convertPartialToPatch(inner.elementType, value);
    }
    return result;
  }

  return data;
}

const isLittleEndian = getSystemEndianness() === 'little';

interface Segment {
  start: number;
  end: number;
  padding?: number | undefined;
}

/**
 * @param validateRange Called for every byte range that is about to be written, before any data
 *   is written into `targetBuffer`. Returns how many bytes to upload for that range.
 *   Throwing from it leaves `targetBuffer` untouched.
 */
export function getPatchInstructions<TData extends wgsl.BaseData>(
  schema: TData,
  data: unknown,
  targetBuffer?: ArrayBuffer,
  validateRange?: (start: number, end: number, padding?: number) => number,
): WriteInstruction[] {
  const totalSize = sizeOf(schema);
  if (totalSize === 0 || data === undefined || data === null) {
    return [];
  }

  if (!targetBuffer && Number.isNaN(totalSize)) {
    throw new Error('Cannot patch a runtime-sized schema without a targetBuffer.');
  }

  const buf = targetBuffer ?? new ArrayBuffer(totalSize);
  const writer = new BufferWriter(buf);
  const compiledView = new DataView(buf);

  const segments: Segment[] = [];
  // Deferred until every range is validated
  const pendingWrites: (() => void)[] = [];

  function collectRaw(
    value: ArrayBuffer | ArrayBufferView,
    offset: number,
    maxSize: number,
    padding?: number,
  ) {
    const bytes = bytesOf(value);
    const copyLen = Math.min(bytes.byteLength, maxSize);
    if (copyLen <= 0) {
      return;
    }
    pendingWrites.push(() => {
      new Uint8Array(buf, offset, copyLen).set(bytes.subarray(0, copyLen));
    });
    // The padding follows the declared end of the region, so a shorter write must not use it
    segments.push({
      start: offset,
      end: offset + copyLen,
      padding: copyLen === maxSize ? padding : undefined,
    });
  }

  function collect(node: wgsl.BaseData, value: unknown, offset: number, padding?: number) {
    if (value === undefined || value === null) {
      return;
    }

    const inner = undecorate(node);

    if (isWgslStruct(inner) || isUnstruct(inner)) {
      const propOffsets = offsetsForProps(inner);
      for (const [key, propOffset] of Object.entries(propOffsets)) {
        const childValue = (value as Record<string, unknown>)[key];
        const subSchema = inner.propTypes[key];
        if (childValue !== undefined && subSchema) {
          collect(subSchema, childValue, offset + propOffset.offset, propOffset.padding ?? padding);
        }
      }
      return;
    }

    if (isWgslArray(inner) || isDisarray(inner)) {
      const elementStride = strideOf(inner);
      const elementPadding = elementStride - sizeOf(inner.elementType);

      const elementCount =
        isWgslArray(inner) && inner.elementCount === 0
          ? Math.max(
              0,
              Math.floor((buf.byteLength - offset - sizeOf(inner.elementType)) / elementStride) + 1,
            )
          : inner.elementCount;

      if (ArrayBuffer.isView(value)) {
        collectRaw(
          value,
          offset,
          Math.min(elementCount * elementStride, buf.byteLength - offset),
          padding,
        );
        return;
      }

      if (Array.isArray(value)) {
        for (let i = 0; i < Math.min(elementCount, value.length); i++) {
          collect(inner.elementType, value[i], offset + i * elementStride, elementPadding);
        }
        return;
      }

      const sparse = value as Record<string, unknown>;
      for (const key of Object.keys(sparse)) {
        const idx = Number(key);
        // Only keys that are written like an index count as one ('' or '0x1' do not)
        if (Number.isNaN(idx) || String(idx) !== key) {
          throw new Error(`'${key}' is not a valid array index.`);
        }
        if (!Number.isInteger(idx) || idx < 0 || idx >= elementCount) {
          throw new Error(
            `Index ${key} is out of bounds for an array of ${elementCount} elements.`,
          );
        }
        collect(inner.elementType, sparse[key], offset + idx * elementStride, elementPadding);
      }
      return;
    }

    if (isWgslBuffer(inner)) {
      collectRaw(
        value as ArrayBuffer | ArrayBufferView,
        offset,
        inner.byteSize === 0 ? buf.byteLength - offset : inner.byteSize,
        padding,
      );
      return;
    }

    const leafSize = sizeOf(node);
    const compiledWriter = getCompiledWriter(node);
    pendingWrites.push(() => {
      if (compiledWriter) {
        compiledWriter(compiledView, offset, value, isLittleEndian, offset + leafSize);
      } else {
        writer.seekTo(offset);
        writeData(writer, node, value);
      }
    });
    segments.push({ start: offset, end: offset + leafSize, padding });
  }

  collect(schema, data, 0);

  const runs: Segment[] = [];
  let run: Segment | null = null;

  for (const seg of segments) {
    if (run && seg.start === run.end + (run.padding ?? 0)) {
      run = { start: run.start, end: seg.end, padding: seg.padding };
    } else {
      if (run) {
        runs.push(run);
      }
      run = seg;
    }
  }
  if (run) {
    runs.push(run);
  }

  const uploads = runs.map(({ start, end, padding }) => ({
    start,
    end,
    uploadSize: validateRange?.(start, end, padding) ?? end - start,
  }));

  for (const write of pendingWrites) {
    write();
  }

  return uploads.map(({ start, end, uploadSize }) => ({
    gpuOffset: start,
    data: new Uint8Array(buf, start, end - start).slice(),
    uploadSize,
  }));
}

export function patchArrayBuffer<T extends BaseData>(
  buffer: ArrayBuffer,
  schema: T,
  data: InferPatch<T>,
) {
  const instructions = getPatchInstructions(schema, data, buffer);
  const mappedView = new Uint8Array(buffer);
  for (const { data, gpuOffset } of instructions) {
    mappedView.set(data, gpuOffset);
  }
}
