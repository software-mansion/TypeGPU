import { invariant } from '../errors.ts';
import { roundUp } from '../mathUtils.ts';
import type { Undecorate } from '../data/dataTypes.ts';
import { undecorate } from '../data/dataTypes.ts';
import { canGenerateCode } from '../data/compiledIO.ts';
import { offsetsForProps } from '../data/offsets.ts';
import { sizeOf } from '../data/sizeOf.ts';
import { strideOf } from '../data/schemaMemoryLayout.ts';
import type { BaseData, TypedArrayFor, WgslArray, WgslStruct } from '../data/wgslTypes.ts';
import { isAtomic, isMat, isVec, isWgslArray, isWgslStruct } from '../data/wgslTypes.ts';
import type { BufferWriteOptions, TgpuBuffer } from '../core/buffer/buffer.ts';
import { DEV } from '../shared/env.ts';
import { getName } from '../shared/meta.ts';
import type { Prettify } from '../shared/utilityTypes.ts';
import { logger } from '../tgpuLogger.ts';

type PackedScalarFor<T> =
  Undecorate<T> extends WgslArray<infer TElement> ? PackedScalarFor<TElement> : Undecorate<T>;

type PackedSoAInputFor<T> = TypedArrayFor<PackedScalarFor<T>>;

type SoAFieldsFor<T extends Record<string, BaseData>> = {
  [K in keyof T as [PackedSoAInputFor<T[K]>] extends [never] ? never : K]: PackedSoAInputFor<T[K]>;
};

type SoAInputFor<T extends Record<string, BaseData>> = [keyof T] extends [keyof SoAFieldsFor<T>]
  ? Prettify<SoAFieldsFor<T>>
  : never;

type ScalarSize = 2 | 4;
type ScalarView = Uint16Array | Uint32Array;
type Targets = Partial<Record<ScalarSize, ScalarView>>;
type Index = [base: string, offset: number];
type CompiledScatter = (targets: Targets, columns: ScalarView[], count: number) => void;

interface SoAField {
  key: string;
  scalarSize: ScalarSize;
  offsets: number[];
}

interface SoAPlan {
  fields: SoAField[];
  sizes: ScalarSize[];
  compiled?: CompiledScatter | null;
}

interface Run {
  start: number;
  length: number;
}

const MIN_BULK_SCALARS = 64;
const MIN_LOOP_SCALARS = 64;
const MAX_STATEMENTS = 256;

const plans = new WeakMap<WgslStruct, SoAPlan>();

function bareSchemaOf(schema: BaseData): BaseData {
  const bare = undecorate(schema);
  return isAtomic(bare) ? bare.inner : bare;
}

function scalarSizeOf(schema: BaseData): number {
  const bare = bareSchemaOf(schema);
  if (isWgslArray(bare)) {
    return scalarSizeOf(bare.elementType);
  }
  if (isWgslStruct(bare)) {
    return 0;
  }
  return sizeOf(isMat(bare) || isVec(bare) ? bare.primitive : bare);
}

function scalarOffsetsOf(schema: BaseData, scalarSize: number): number[] {
  const bare = bareSchemaOf(schema);
  if (isMat(bare) && bare.type.startsWith('mat3x3')) {
    return [0, 1, 2, 4, 5, 6, 8, 9, 10];
  }
  if (isWgslArray(bare)) {
    const stride = strideOf(bare) / scalarSize;
    const element = scalarOffsetsOf(bare.elementType, scalarSize);
    const offsets: number[] = [];
    for (let i = 0; i < bare.elementCount; i++) {
      for (const offset of element) {
        offsets.push(i * stride + offset);
      }
    }
    return offsets;
  }
  return Array.from({ length: sizeOf(bare) / scalarSize }, (_, i) => i);
}

function planOf(struct: WgslStruct): SoAPlan {
  let plan = plans.get(struct);
  if (!plan) {
    const fields = Object.entries(offsetsForProps(struct)).map(([key, { offset }]): SoAField => {
      const schema = struct.propTypes[key] as BaseData;
      const scalarSize = scalarSizeOf(schema);
      invariant(
        scalarSize === 2 || scalarSize === 4,
        `writeSoA cannot write field '${key}', it is not made of 16-bit or 32-bit scalars`,
      );
      const start = offset / scalarSize;
      return {
        key,
        scalarSize,
        offsets: scalarOffsetsOf(schema, scalarSize).map((o) => start + o),
      };
    });
    const sizes = ([2, 4] as const).filter((size) => fields.some((f) => f.scalarSize === size));
    plan = { fields, sizes };
    plans.set(struct, plan);
  }
  return plan;
}

function runsOf(offsets: number[]): Run[] {
  const runs: Run[] = [];
  for (const offset of offsets) {
    const last = runs.at(-1);
    if (last && last.start + last.length === offset) {
      last.length++;
    } else {
      runs.push({ start: offset, length: 1 });
    }
  }
  return runs;
}

function regularStepOf(runs: Run[]): number | undefined {
  const [first, second] = runs as [Run, Run];
  const step = second.start - first.start;
  const regular = runs.every(
    (run, r) => run.length === first.length && run.start === first.start + r * step,
  );
  return regular ? step : undefined;
}

function at([base, offset]: Index, k = 0): string {
  const n = offset + k;
  return n === 0 ? base : `${base} + ${n}`;
}

function rowStart(scalarsPerRow: number): string {
  return scalarsPerRow === 1 ? 'i' : `i * ${scalarsPerRow}`;
}

function copyCode(dst: string, to: Index, src: string, from: Index, length: number): string[] {
  return length >= MIN_BULK_SCALARS
    ? [`${dst}.set(${src}.subarray(${at(from)}, ${at(from, length)}), ${at(to)});`]
    : Array.from({ length }, (_, k) => `${dst}[${at(to, k)}] = ${src}[${at(from, k)}];`);
}

function fieldCode({ scalarSize, offsets }: SoAField, f: number, stride: number): string[] {
  const dst = `d${scalarSize}`;
  const src = `c${f}`;
  const row = rowStart(stride / scalarSize);
  const from: Index = [rowStart(offsets.length), 0];
  const runs = runsOf(offsets);
  const { start, length } = runs[0] as Run;
  if (runs.length === 1) {
    return copyCode(dst, [row, start], src, from, length);
  }
  const step = offsets.length >= MIN_LOOP_SCALARS ? regularStepOf(runs) : undefined;
  if (step === undefined) {
    return offsets.map((offset, k) => `${dst}[${at([row, offset])}] = ${src}[${at(from, k)}];`);
  }
  return [
    `for (let r = 0, x = ${at([row, start])}, y = ${at(from)}; r < ${runs.length}; r++, x += ${step}, y += ${length}) {`,
    ...copyCode(dst, ['x', 0], src, ['y', 0], length),
    '}',
  ];
}

function compileScatter({ fields, sizes }: SoAPlan, stride: number): CompiledScatter | null {
  const copies = fields.flatMap((field, f) => fieldCode(field, f, stride));
  if (copies.length > MAX_STATEMENTS) {
    return null;
  }
  const body = `const { ${sizes.map((size) => `${size}: d${size}`).join(', ')} } = targets;
const [${fields.map((_, f) => `c${f}`).join(', ')}] = columns;
for (let i = 0; i < count; i++) {
${copies.join('\n')}
}`;
  try {
    // oxlint-disable-next-line typescript-eslint/no-implied-eval
    return new Function('targets', 'columns', 'count', body) as CompiledScatter;
  } catch (error) {
    if (DEV) {
      logger.warn('fallback', `Failed to compile writeSoA scatter: ${String(error)}`);
    }
    return null;
  }
}

function scatterField(
  dst: ScalarView,
  src: ScalarView,
  offsets: number[],
  stride: number,
  from: number,
  to: number,
): void {
  const end = Math.min(src.length, to * offsets.length);
  let s = from * offsets.length;
  for (let base = from * stride; s < end; base += stride) {
    for (let k = 0; k < offsets.length && s < end; k++) {
      dst[base + (offsets[k] as number)] = src[s++] as number;
    }
  }
}

function viewOf(buffer: ArrayBufferLike, offset: number, length: number, scalarSize: number) {
  const View = scalarSize === 2 ? Uint16Array : Uint32Array;
  return new View(buffer as ArrayBuffer, offset, length);
}

function columnOf(column: ArrayBufferView, scalarSize: number, target: ArrayBuffer): ScalarView {
  const length = Math.floor(column.byteLength / scalarSize);
  // A column inside the target buffer would be overwritten while we read it
  if (column.buffer !== target && column.byteOffset % scalarSize === 0) {
    return viewOf(column.buffer, column.byteOffset, length, scalarSize);
  }
  const bytes = new Uint8Array(column.buffer, column.byteOffset, length * scalarSize);
  return viewOf(bytes.slice().buffer, 0, length, scalarSize);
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
  const { arrayBuffer, dataType } = buffer;
  const stride = strideOf(dataType);
  const plan = planOf(dataType.elementType);
  const { fields, sizes } = plan;

  const columns = fields.map(({ key, scalarSize }) => {
    const column = (data as Record<string, ArrayBufferView | undefined>)[key];
    invariant(column !== undefined, `Missing SoA data for field '${key}'`);
    return columnOf(column, scalarSize, arrayBuffer);
  });
  const wholeElements = Math.min(
    ...fields.map(({ offsets }, f) =>
      Math.floor((columns[f] as ScalarView).length / offsets.length),
    ),
  );

  const startOffset = options?.startOffset ?? 0;
  const endOffset =
    options?.endOffset ?? Math.min(startOffset + wholeElements * stride, sizeOf(dataType));
  invariant(
    startOffset % stride === 0,
    `startOffset (${startOffset}) must be aligned to the element stride (${stride})`,
  );

  // Writes to mapped memory have no alignment rules
  if (buffer.buffer.mapState !== 'mapped') {
    assertAlignedWrite(buffer, startOffset, endOffset);
  }

  const writeSize = Math.max(0, Math.min(endOffset, sizeOf(dataType)) - startOffset);
  const writeEnd = startOffset + writeSize;
  const coveredEnd = startOffset + roundUp(writeSize, sizes.at(-1) ?? 1);
  if (coveredEnd > arrayBuffer.byteLength) {
    throw new Error(
      `Cannot write to bytes ${startOffset}-${writeEnd} of buffer ` +
        `'${getName(buffer) ?? '<unnamed>'}', which has ${arrayBuffer.byteLength} bytes`,
    );
  }
  const targets: Targets = {};
  for (const size of sizes) {
    targets[size] = viewOf(arrayBuffer, startOffset, Math.ceil(writeSize / size), size);
  }
  // A range that ends inside a scalar keeps the bytes after its end
  const tail =
    coveredEnd > writeEnd
      ? new Uint8Array(arrayBuffer, writeEnd, coveredEnd - writeEnd).slice()
      : undefined;

  let done = 0;
  const wholeRows = Math.min(wholeElements, Math.floor(writeSize / stride));
  if (wholeRows > 0 && canGenerateCode()) {
    if (plan.compiled === undefined) {
      plan.compiled = compileScatter(plan, stride);
    }
    if (plan.compiled) {
      plan.compiled(targets, columns, wholeRows);
      done = wholeRows;
    }
  }
  const rowCount = Math.ceil(writeSize / stride);
  fields.forEach(({ scalarSize, offsets }, f) => {
    const dst = targets[scalarSize] as ScalarView;
    scatterField(dst, columns[f] as ScalarView, offsets, stride / scalarSize, done, rowCount);
  });
  if (tail) {
    new Uint8Array(arrayBuffer).set(tail, writeEnd);
  }

  buffer.write(arrayBuffer, { startOffset, endOffset });
}

export namespace writeSoA {
  export type InputFor<TProps extends Record<string, BaseData>> = SoAInputFor<TProps>;
}
