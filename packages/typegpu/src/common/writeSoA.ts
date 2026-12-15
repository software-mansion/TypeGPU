import { invariant } from '../errors.ts';
import { roundUp } from '../mathUtils.ts';
import type { Undecorate } from '../data/dataTypes.ts';
import { alignmentOf } from '../data/alignmentOf.ts';
import { undecorate } from '../data/dataTypes.ts';
import { offsetsForProps } from '../data/offsets.ts';
import { sizeOf } from '../data/sizeOf.ts';
import { strideOf } from '../data/schemaMemoryLayout.ts';
import type { BaseData, TypedArrayFor, WgslArray, WgslStruct } from '../data/wgslTypes.ts';
import { isAtomic, isMat, isMat2x2f, isMat3x3f, isVec, isWgslArray } from '../data/wgslTypes.ts';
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

  for (const key of Object.keys(structSchema.propTypes)) {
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
  count: number;
  srcStep: number;
  dstStep: number;
}

function addRun(out: Run[], src: number, dst: number, len: number): void {
  const last = out[out.length - 1];
  if (last) {
    if (last.count === 1 && last.src + last.len === src && last.dst + last.len === dst) {
      last.len += len;
      return;
    }
    if (last.len === len) {
      if (last.count === 1) {
        last.srcStep = src - last.src;
        last.dstStep = dst - last.dst;
        last.count = 2;
        return;
      }
      if (
        src === last.src + last.count * last.srcStep &&
        dst === last.dst + last.count * last.dstStep
      ) {
        last.count++;
        return;
      }
    }
  }
  out.push({ src, dst, len, count: 1, srcStep: 0, dstStep: 0 });
}

function collectRuns(schema: BaseData, src: number, dst: number, out: Run[]): void {
  const unpackedSchema = undecorate(schema);
  const packedSchema = isAtomic(unpackedSchema) ? unpackedSchema.inner : unpackedSchema;
  const matrixDim = packedMatrixDimOf(packedSchema);
  if (matrixDim) {
    const packedColumnSize = matrixDim * 4;
    const gpuColumnStride = roundUp(packedColumnSize, alignmentOf(packedSchema));
    for (let col = 0; col < matrixDim; col++) {
      addRun(out, src + col * packedColumnSize, dst + col * gpuColumnStride, packedColumnSize);
    }
    return;
  }
  if (isWgslArray(unpackedSchema)) {
    const packedElementSize = packedSizeOf(unpackedSchema.elementType);
    const gpuElementStride = strideOf(unpackedSchema);
    const elementRuns = runsOf(unpackedSchema.elementType);
    for (let i = 0; i < unpackedSchema.elementCount; i++) {
      for (const run of elementRuns) {
        for (let r = 0; r < run.count; r++) {
          addRun(
            out,
            src + i * packedElementSize + run.src + r * run.srcStep,
            dst + i * gpuElementStride + run.dst + r * run.dstStep,
            run.len,
          );
        }
      }
    }
    return;
  }
  addRun(out, src, dst, sizeOf(packedSchema));
}

function runsOf(schema: BaseData): Run[] {
  const out: Run[] = [];
  collectRuns(schema, 0, 0, out);
  return out;
}

function componentSizeOf(schema: BaseData): number {
  const unpackedSchema = undecorate(schema);
  const packedSchema = isAtomic(unpackedSchema) ? unpackedSchema.inner : unpackedSchema;
  if (isWgslArray(packedSchema)) {
    return componentSizeOf(packedSchema.elementType);
  }
  if (isVec(packedSchema)) {
    return sizeOf(packedSchema.primitive);
  }
  return packedMatrixDimOf(packedSchema) ? 4 : Math.min(4, sizeOf(packedSchema));
}

interface FieldLayout {
  key: string;
  offset: number;
  packedSize: number;
  componentSize: number;
  runs: Run[];
  runCount: number;
  span: number;
  runAlign: number;
}

const layouts = new WeakMap<WgslStruct, FieldLayout[]>();

function alignOf(values: number[]): number {
  let unit = 4;
  for (const n of values) {
    while (unit > 1 && n % unit !== 0) {
      unit >>= 1;
    }
  }
  return unit;
}

function layoutOf(structSchema: WgslStruct): FieldLayout[] {
  const cached = layouts.get(structSchema);
  if (cached) {
    return cached;
  }
  const offsets = offsetsForProps(structSchema);
  const fields: FieldLayout[] = [];
  for (const key of Object.keys(structSchema.propTypes)) {
    const fieldSchema = structSchema.propTypes[key];
    if (fieldSchema === undefined) {
      continue;
    }
    const offset = offsets[key]?.offset;
    invariant(offset !== undefined, () => `Field ${key} not found in struct schema`);
    const runs = runsOf(fieldSchema);
    fields.push({
      key,
      offset,
      packedSize: packedSizeOf(fieldSchema),
      componentSize: componentSizeOf(fieldSchema),
      runs,
      runCount: runs.reduce((sum, run) => sum + run.count, 0),
      span: runs.reduce(
        (end, run) => Math.max(end, run.dst + (run.count - 1) * run.dstStep + run.len),
        0,
      ),
      runAlign: alignOf(
        runs.flatMap((run) => [run.src, run.dst, run.len, run.srcStep, run.dstStep]),
      ),
    });
  }
  layouts.set(structSchema, fields);
  return fields;
}

// Many runs per element: one pass over the elements instead of one pass per run
const MAX_RUNS_PER_PASS = 8;

function copyWords(
  s: Uint32Array,
  d: Uint32Array,
  n: number,
  si: number,
  di: number,
  count: number,
  sStep: number,
  dStep: number,
): void {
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

// Separate from scatterHalves: with the array type decided at run time this loop was ~5x slower in Safari
function scatterWords(
  s: Uint32Array,
  d: Uint32Array,
  layout: FieldLayout,
  count: number,
  sStep: number,
  dBase: number,
  dStep: number,
): void {
  if (layout.runCount > MAX_RUNS_PER_PASS) {
    for (let i = 0, sb = 0, db = dBase; i < count; i++, sb += sStep, db += dStep) {
      for (const run of layout.runs) {
        const n = run.len >> 2;
        const rs = run.srcStep >> 2;
        const rd = run.dstStep >> 2;
        let si = sb + (run.src >> 2);
        let di = db + (run.dst >> 2);
        for (let r = 0; r < run.count; r++, si += rs, di += rd) {
          for (let k = 0; k < n; k++) {
            d[di + k] = s[si + k] as number;
          }
        }
      }
    }
    return;
  }
  for (const run of layout.runs) {
    for (let r = 0; r < run.count; r++) {
      copyWords(
        s,
        d,
        run.len >> 2,
        (run.src + r * run.srcStep) >> 2,
        dBase + ((run.dst + r * run.dstStep) >> 2),
        count,
        sStep,
        dStep,
      );
    }
  }
}

function copyHalves(
  s: Uint16Array,
  d: Uint16Array,
  n: number,
  si: number,
  di: number,
  count: number,
  sStep: number,
  dStep: number,
): void {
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

function scatterHalves(
  s: Uint16Array,
  d: Uint16Array,
  layout: FieldLayout,
  count: number,
  sStep: number,
  dBase: number,
  dStep: number,
): void {
  if (layout.runCount > MAX_RUNS_PER_PASS) {
    for (let i = 0, sb = 0, db = dBase; i < count; i++, sb += sStep, db += dStep) {
      for (const run of layout.runs) {
        const n = run.len >> 1;
        const rs = run.srcStep >> 1;
        const rd = run.dstStep >> 1;
        let si = sb + (run.src >> 1);
        let di = db + (run.dst >> 1);
        for (let r = 0; r < run.count; r++, si += rs, di += rd) {
          for (let k = 0; k < n; k++) {
            d[di + k] = s[si + k] as number;
          }
        }
      }
    }
    return;
  }
  for (const run of layout.runs) {
    for (let r = 0; r < run.count; r++) {
      copyHalves(
        s,
        d,
        run.len >> 1,
        (run.src + r * run.srcStep) >> 1,
        dBase + ((run.dst + r * run.dstStep) >> 1),
        count,
        sStep,
        dStep,
      );
    }
  }
}

function scatterBytes(
  s: Uint8Array,
  d: Uint8Array,
  layout: FieldLayout,
  count: number,
  sStep: number,
  dBase: number,
  dStep: number,
): void {
  for (let i = 0, sb = 0, db = dBase; i < count; i++, sb += sStep, db += dStep) {
    for (const run of layout.runs) {
      for (let r = 0; r < run.count; r++) {
        const from = sb + run.src + r * run.srcStep;
        d.set(s.subarray(from, from + run.len), db + run.dst + r * run.dstStep);
      }
    }
  }
}

interface FieldWrite {
  layout: FieldLayout;
  src: Uint8Array;
  count: number;
  dstBase: number;
  unit: number;
}

function unitOf(write: FieldWrite, target: Uint8Array, stride: number): number {
  return Math.min(
    write.layout.runAlign,
    alignOf([
      write.src.byteOffset,
      target.byteOffset,
      write.layout.packedSize,
      stride,
      write.dstBase,
    ]),
  );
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
      layout,
      count,
      sStep,
      dBase,
      dStep,
    );
  } else if (unit === 2) {
    scatterHalves(
      new Uint16Array(sBuffer, src.byteOffset, sLength),
      new Uint16Array(dBuffer, target.byteOffset, dLength),
      layout,
      count,
      sStep,
      dBase,
      dStep,
    );
  } else {
    scatterBytes(src, target, layout, count, sStep, dBase, dStep);
  }
}

// The element after the last full one: what a short column has of it, cut at endOffset per component
function forEachTailPiece(
  write: FieldWrite,
  stride: number,
  endOffset: number,
  visit: (src: number, dst: number, len: number) => void,
): void {
  const { layout, src } = write;
  const srcAt = write.count * layout.packedSize;
  const dstAt = write.dstBase + write.count * stride;
  for (const run of layout.runs) {
    for (let r = 0; r < run.count; r++) {
      const s = srcAt + run.src + r * run.srcStep;
      const t = dstAt + run.dst + r * run.dstStep;
      const untilEnd = endOffset - t;
      const len = Math.min(
        run.len,
        src.byteLength - s,
        untilEnd > 0 ? roundUp(untilEnd, layout.componentSize) : 0,
      );
      if (len > 0) {
        visit(s, t, len);
      }
    }
  }
}

function elementRange(arraySchema: WgslArray, startOffset: number, endOffset: number) {
  const elementStride = strideOf(arraySchema);
  if (startOffset % elementStride !== 0) {
    throw new Error(
      `startOffset (${startOffset}) must be a multiple of the element stride (${elementStride})`,
    );
  }
  const startElement = startOffset / elementStride;
  const endElement = Math.min(arraySchema.elementCount, Math.ceil(endOffset / elementStride));
  return { elementStride, startElement, elementCount: Math.max(0, endElement - startElement) };
}

function scatterSoA(
  target: Uint8Array,
  arraySchema: WgslArray,
  soaData: Record<string, Uint8Array>,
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
    let src = soaData[layout.key] as Uint8Array;
    if (src.buffer === target.buffer) {
      src = src.slice(0, Math.min(src.byteLength, elementCount * layout.packedSize));
    }
    const dstBase = startElement * elementStride + layout.offset;
    const available = layout.packedSize === 0 ? 0 : Math.floor(src.byteLength / layout.packedSize);
    const beforeEnd = Math.max(
      0,
      Math.floor((endOffset - dstBase - layout.span) / elementStride) + 1,
    );
    const write: FieldWrite = {
      layout,
      src,
      count: Math.min(elementCount, available, beforeEnd),
      dstBase,
      unit: 4,
    };
    write.unit = unitOf(write, target, elementStride);
    let end = write.count > 0 ? dstBase + (write.count - 1) * elementStride + layout.span : 0;
    if (write.count < elementCount) {
      forEachTailPiece(write, elementStride, endOffset, (_, dst, len) => {
        end = Math.max(end, dst + len);
      });
    }
    if (end > target.byteLength) {
      throw new Error(
        `Field '${layout.key}' does not fit in the ${target.byteLength} bytes of the buffer`,
      );
    }
    return write;
  });

  for (const write of writes) {
    if (write.count > 0) {
      scatterField(target, write, elementStride);
    }
    if (write.count < elementCount) {
      const { src } = write;
      forEachTailPiece(write, elementStride, endOffset, (from, to, len) => {
        target.set(src.subarray(from, from + len), to);
      });
    }
  }
}

function isArrayBufferLike(value: unknown): value is ArrayBufferLike {
  const tag = Object.prototype.toString.call(value);
  return tag === '[object ArrayBuffer]' || tag === '[object SharedArrayBuffer]';
}

function columnsOf(structSchema: WgslStruct, data: object): Record<string, Uint8Array> {
  const columns: Record<string, Uint8Array> = Object.create(null);
  for (const key of Object.keys(structSchema.propTypes)) {
    const column = (data as Record<string, Partial<ArrayBufferView> | null | undefined>)[key];
    if (column === undefined || column === null) {
      throw new Error(`Missing SoA data for field '${key}'`);
    }
    const { buffer, byteOffset, byteLength } = column;
    if (
      !isArrayBufferLike(buffer) ||
      !Number.isSafeInteger(byteOffset) ||
      !Number.isSafeInteger(byteLength)
    ) {
      throw new Error(`SoA data for field '${key}' must be a typed array or a DataView`);
    }
    if ((buffer as ArrayBuffer & { detached?: boolean }).detached) {
      throw new Error(`SoA data for field '${key}' is in a detached ArrayBuffer`);
    }
    columns[key] = new Uint8Array(buffer, byteOffset, byteLength);
  }
  return columns;
}

function checkOffset(name: string, value: number, min: number, max: number): number {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`${name} (${value}) must be an integer between ${min} and ${max}`);
  }
  return value;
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
  const columns = columnsOf(buffer.dataType.elementType, data);
  const bufferSize = sizeOf(buffer.dataType);
  const startOffset = checkOffset('startOffset', options?.startOffset ?? 0, 0, bufferSize);
  const naturalSize = computeSoAByteLength(buffer.dataType, columns);
  const endOffset =
    options?.endOffset === undefined || options.endOffset === null
      ? naturalSize === undefined
        ? bufferSize
        : Math.min(startOffset + naturalSize, bufferSize)
      : checkOffset('endOffset', options.endOffset, startOffset, bufferSize);
  const arrayBuffer = buffer.arrayBuffer;

  // Writes to mapped memory have no alignment rules
  if (buffer.buffer.mapState !== 'mapped') {
    assertAlignedWrite(buffer, startOffset, endOffset);
  }

  scatterSoA(new Uint8Array(arrayBuffer), buffer.dataType, columns, startOffset, endOffset);
  buffer.write(arrayBuffer, { startOffset, endOffset });
}

export namespace writeSoA {
  export type InputFor<TProps extends Record<string, BaseData>> = SoAInputFor<TProps>;
}
