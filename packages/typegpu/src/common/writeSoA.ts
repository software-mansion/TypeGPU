import { invariant } from '../errors.ts';
import { roundUp } from '../mathUtils.ts';
import type { Undecorate } from '../data/dataTypes.ts';
import { alignmentOf } from '../data/alignmentOf.ts';
import { undecorate } from '../data/dataTypes.ts';
import { offsetsForProps } from '../data/offsets.ts';
import { sizeOf } from '../data/sizeOf.ts';
import { strideOf } from '../data/schemaMemoryLayout.ts';
import type { BaseData, TypedArrayFor, WgslArray, WgslStruct } from '../data/wgslTypes.ts';
import { isAtomic, isMat, isMat2x2f, isMat3x3f, isWgslArray } from '../data/wgslTypes.ts';
import type { BufferWriteOptions, TgpuBuffer } from '../core/buffer/buffer.ts';
import { getName } from '../shared/meta.ts';
import type { Prettify } from '../shared/utilityTypes.ts';

type PackedScalarFor<T> =
  Undecorate<T> extends WgslArray<infer TElement> ? PackedScalarFor<TElement> : Undecorate<T>;

type PackedSoAInputFor<T> = TypedArrayFor<PackedScalarFor<T>>;

type SoAFieldsFor<T extends Record<string, BaseData>> = {
  [K in keyof T as [PackedSoAInputFor<T[K]>] extends [never] ? never : K]: PackedSoAInputFor<T[K]>;
};

type SoAInputFor<T extends Record<string, BaseData>> = [keyof T] extends [keyof SoAFieldsFor<T>]
  ? Prettify<SoAFieldsFor<T>>
  : never;

function packedSchemaOf(schema: BaseData): BaseData {
  const unpackedSchema = undecorate(schema);
  return isAtomic(unpackedSchema) ? unpackedSchema.inner : unpackedSchema;
}

function packedMatrixDimOf(schema: BaseData): 2 | 3 | 4 | undefined {
  return isMat3x3f(schema) ? 3 : isMat2x2f(schema) ? 2 : isMat(schema) ? 4 : undefined;
}

function packedSizeOf(schema: BaseData): number {
  const packedSchema = packedSchemaOf(schema);
  const matrixDim = packedMatrixDimOf(packedSchema);
  if (matrixDim) {
    return matrixDim * matrixDim * 4;
  }
  if (isWgslArray(packedSchema)) {
    return packedSchema.elementCount * packedSizeOf(packedSchema.elementType);
  }
  return sizeOf(packedSchema);
}

function computeSoAByteLength(
  arraySchema: WgslArray,
  soaData: Record<string, ArrayBufferView>,
): number | undefined {
  const structSchema = arraySchema.elementType as WgslStruct;
  let inferredCount: number | undefined;

  for (const key in structSchema.propTypes) {
    const srcArray = soaData[key];
    const fieldSchema = structSchema.propTypes[key];
    if (srcArray === undefined || fieldSchema === undefined) {
      continue;
    }
    const packedFieldSize = packedSizeOf(fieldSchema);
    if (packedFieldSize === 0) {
      continue;
    }
    const fieldElementCount = Math.floor(srcArray.byteLength / packedFieldSize);
    inferredCount =
      inferredCount === undefined ? fieldElementCount : Math.min(inferredCount, fieldElementCount);
  }
  if (inferredCount === undefined) {
    return undefined;
  }
  const elementStride = strideOf(arraySchema);
  return inferredCount * elementStride;
}

interface Run {
  src: number;
  dst: number;
  len: number;
}

function collectRuns(schema: BaseData, src: number, dst: number, out: Run[]): void {
  const unpackedSchema = undecorate(schema);
  const packedSchema = isAtomic(unpackedSchema) ? unpackedSchema.inner : unpackedSchema;
  const matrixDim = packedMatrixDimOf(packedSchema);
  if (matrixDim) {
    const packedColumnSize = matrixDim * 4;
    const gpuColumnStride = roundUp(packedColumnSize, alignmentOf(schema));
    for (let col = 0; col < matrixDim; col++) {
      out.push({
        src: src + col * packedColumnSize,
        dst: dst + col * gpuColumnStride,
        len: packedColumnSize,
      });
    }
    return;
  }
  if (isWgslArray(unpackedSchema)) {
    const packedElementSize = packedSizeOf(unpackedSchema.elementType);
    const gpuElementStride = strideOf(unpackedSchema);
    for (let i = 0; i < unpackedSchema.elementCount; i++) {
      collectRuns(
        unpackedSchema.elementType,
        src + i * packedElementSize,
        dst + i * gpuElementStride,
        out,
      );
    }
    return;
  }
  out.push({ src, dst, len: sizeOf(packedSchema) });
}

function runsOf(schema: BaseData): Run[] {
  const all: Run[] = [];
  collectRuns(schema, 0, 0, all);
  const joined: Run[] = [];
  for (const run of all) {
    const last = joined[joined.length - 1];
    if (last && last.src + last.len === run.src && last.dst + last.len === run.dst) {
      last.len += run.len;
    } else {
      joined.push({ ...run });
    }
  }
  return joined;
}

interface FieldLayout {
  key: string;
  offset: number;
  packedSize: number;
  runs: Run[];
}

const layouts = new WeakMap<WgslStruct, FieldLayout[]>();

function layoutOf(structSchema: WgslStruct): FieldLayout[] {
  const cached = layouts.get(structSchema);
  if (cached) {
    return cached;
  }
  const offsets = offsetsForProps(structSchema);
  const fields: FieldLayout[] = [];
  for (const key in structSchema.propTypes) {
    const fieldSchema = structSchema.propTypes[key];
    if (fieldSchema === undefined) {
      continue;
    }
    const offset = offsets[key]?.offset;
    invariant(offset !== undefined, () => `Field ${key} not found in struct schema`);
    fields.push({ key, offset, packedSize: packedSizeOf(fieldSchema), runs: runsOf(fieldSchema) });
  }
  layouts.set(structSchema, fields);
  return fields;
}

// Many runs per element: one pass over the elements instead of one pass per run
const MAX_RUNS_PER_PASS = 8;

// Separate from scatterHalves: with the array type decided at run time this loop was ~5x slower in Safari
function scatterWords(
  s: Uint32Array,
  d: Uint32Array,
  runs: Run[],
  count: number,
  sStep: number,
  dBase: number,
  dStep: number,
): void {
  if (runs.length > MAX_RUNS_PER_PASS) {
    for (let i = 0, sb = 0, db = dBase; i < count; i++, sb += sStep, db += dStep) {
      for (const run of runs) {
        const n = run.len >> 2;
        const si = sb + (run.src >> 2);
        const di = db + (run.dst >> 2);
        for (let k = 0; k < n; k++) {
          d[di + k] = s[si + k] as number;
        }
      }
    }
    return;
  }
  for (const run of runs) {
    const n = run.len >> 2;
    let si = run.src >> 2;
    let di = dBase + (run.dst >> 2);
    if (n === 1) {
      for (let i = 0; i < count; i++, si += sStep, di += dStep) {
        d[di] = s[si] as number;
      }
    } else if (n === 2) {
      for (let i = 0; i < count; i++, si += sStep, di += dStep) {
        d[di] = s[si] as number;
        d[di + 1] = s[si + 1] as number;
      }
    } else if (n === 3) {
      for (let i = 0; i < count; i++, si += sStep, di += dStep) {
        d[di] = s[si] as number;
        d[di + 1] = s[si + 1] as number;
        d[di + 2] = s[si + 2] as number;
      }
    } else if (n === 4) {
      for (let i = 0; i < count; i++, si += sStep, di += dStep) {
        d[di] = s[si] as number;
        d[di + 1] = s[si + 1] as number;
        d[di + 2] = s[si + 2] as number;
        d[di + 3] = s[si + 3] as number;
      }
    } else {
      for (let i = 0; i < count; i++, si += sStep, di += dStep) {
        for (let k = 0; k < n; k++) {
          d[di + k] = s[si + k] as number;
        }
      }
    }
  }
}

function scatterHalves(
  s: Uint16Array,
  d: Uint16Array,
  runs: Run[],
  count: number,
  sStep: number,
  dBase: number,
  dStep: number,
): void {
  if (runs.length > MAX_RUNS_PER_PASS) {
    for (let i = 0, sb = 0, db = dBase; i < count; i++, sb += sStep, db += dStep) {
      for (const run of runs) {
        const n = run.len >> 1;
        const si = sb + (run.src >> 1);
        const di = db + (run.dst >> 1);
        for (let k = 0; k < n; k++) {
          d[di + k] = s[si + k] as number;
        }
      }
    }
    return;
  }
  for (const run of runs) {
    const n = run.len >> 1;
    let si = run.src >> 1;
    let di = dBase + (run.dst >> 1);
    if (n === 1) {
      for (let i = 0; i < count; i++, si += sStep, di += dStep) {
        d[di] = s[si] as number;
      }
    } else if (n === 2) {
      for (let i = 0; i < count; i++, si += sStep, di += dStep) {
        d[di] = s[si] as number;
        d[di + 1] = s[si + 1] as number;
      }
    } else if (n === 3) {
      for (let i = 0; i < count; i++, si += sStep, di += dStep) {
        d[di] = s[si] as number;
        d[di + 1] = s[si + 1] as number;
        d[di + 2] = s[si + 2] as number;
      }
    } else {
      for (let i = 0; i < count; i++, si += sStep, di += dStep) {
        for (let k = 0; k < n; k++) {
          d[di + k] = s[si + k] as number;
        }
      }
    }
  }
}

function scatterBytes(
  s: Uint8Array,
  d: Uint8Array,
  runs: Run[],
  count: number,
  sStep: number,
  dBase: number,
  dStep: number,
): void {
  for (let i = 0, sb = 0, db = dBase; i < count; i++, sb += sStep, db += dStep) {
    for (const run of runs) {
      d.set(s.subarray(sb + run.src, sb + run.src + run.len), db + run.dst);
    }
  }
}

interface FieldWrite {
  layout: FieldLayout;
  src: ArrayBufferView;
  count: number;
  dstBase: number;
  unit: number;
}

function unitOf(write: FieldWrite, target: Uint8Array, stride: number): number {
  let unit = 4;
  const fit = (n: number) => {
    while (n % unit !== 0) {
      unit >>= 1;
    }
  };
  fit(write.src.byteOffset);
  fit(target.byteOffset);
  fit(write.layout.packedSize);
  fit(stride);
  fit(write.dstBase);
  for (const run of write.layout.runs) {
    fit(run.src);
    fit(run.dst);
    fit(run.len);
  }
  return unit;
}

function scatterField(target: Uint8Array, write: FieldWrite, stride: number): void {
  const { src, unit, count, layout } = write;
  const sBuffer = src.buffer as ArrayBuffer;
  const dBuffer = target.buffer as ArrayBuffer;
  const sLength = Math.floor(src.byteLength / unit);
  const dLength = Math.floor(target.byteLength / unit);
  const sStep = layout.packedSize / unit;
  const dBase = write.dstBase / unit;
  const dStep = stride / unit;
  if (unit === 4) {
    scatterWords(
      new Uint32Array(sBuffer, src.byteOffset, sLength),
      new Uint32Array(dBuffer, target.byteOffset, dLength),
      layout.runs,
      count,
      sStep,
      dBase,
      dStep,
    );
  } else if (unit === 2) {
    scatterHalves(
      new Uint16Array(sBuffer, src.byteOffset, sLength),
      new Uint16Array(dBuffer, target.byteOffset, dLength),
      layout.runs,
      count,
      sStep,
      dBase,
      dStep,
    );
  } else {
    scatterBytes(
      new Uint8Array(sBuffer, src.byteOffset, sLength),
      new Uint8Array(dBuffer, target.byteOffset, dLength),
      layout.runs,
      count,
      sStep,
      dBase,
      dStep,
    );
  }
}

function elementRange(arraySchema: WgslArray, startOffset: number, endOffset: number) {
  const elementStride = strideOf(arraySchema);
  invariant(
    startOffset % elementStride === 0,
    () => `startOffset (${startOffset}) must be aligned to the element stride (${elementStride})`,
  );
  const startElement = Math.floor(startOffset / elementStride);
  const endElement = Math.min(arraySchema.elementCount, Math.ceil(endOffset / elementStride));
  return { elementStride, startElement, elementCount: Math.max(0, endElement - startElement) };
}

function scatterSoA(
  target: Uint8Array,
  arraySchema: WgslArray,
  soaData: Record<string, ArrayBufferView>,
  startOffset: number,
  endOffset: number,
): void {
  const { elementStride, startElement, elementCount } = elementRange(
    arraySchema,
    startOffset,
    endOffset,
  );
  // Copies of columns that are views into the target are made before the first store
  const writes: FieldWrite[] = layoutOf(arraySchema.elementType as WgslStruct).map((layout) => {
    let src = soaData[layout.key];
    invariant(src !== undefined, () => `Missing SoA data for field '${layout.key}'`);
    if (src.buffer === target.buffer) {
      const used = Math.min(src.byteLength, elementCount * layout.packedSize);
      src = new Uint8Array(src.buffer, src.byteOffset, used).slice();
    }
    const available = layout.packedSize === 0 ? 0 : Math.floor(src.byteLength / layout.packedSize);
    const write = {
      layout,
      src,
      count: Math.min(elementCount, available),
      dstBase: startElement * elementStride + layout.offset,
      unit: 4,
    };
    write.unit = unitOf(write, target, elementStride);
    return write;
  });

  for (const write of writes) {
    if (write.count > 0) {
      scatterField(target, write, elementStride);
    }
    if (write.count < elementCount) {
      const { src, layout } = write;
      const srcBytes = new Uint8Array(src.buffer, src.byteOffset, src.byteLength);
      const srcAt = write.count * layout.packedSize;
      const dstAt = write.dstBase + write.count * elementStride;
      for (const run of layout.runs) {
        const len = Math.min(run.len, srcBytes.length - srcAt - run.src);
        if (len > 0) {
          target.set(srcBytes.subarray(srcAt + run.src, srcAt + run.src + len), dstAt + run.dst);
        }
      }
    }
  }
}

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
  const naturalSize = computeSoAByteLength(
    buffer.dataType,
    data as Record<string, ArrayBufferView>,
  );
  const endOffset =
    options?.endOffset ??
    (naturalSize === undefined ? bufferSize : Math.min(startOffset + naturalSize, bufferSize));

  // Writes to mapped memory have no alignment rules
  if (buffer.buffer.mapState !== 'mapped') {
    assertAlignedWrite(buffer, startOffset, endOffset);
  }

  scatterSoA(
    new Uint8Array(arrayBuffer),
    buffer.dataType,
    data as Record<string, ArrayBufferView>,
    startOffset,
    endOffset,
  );
  buffer.write(arrayBuffer, { startOffset, endOffset });
}

export namespace writeSoA {
  export type InputFor<TProps extends Record<string, BaseData>> = SoAInputFor<TProps>;
}
