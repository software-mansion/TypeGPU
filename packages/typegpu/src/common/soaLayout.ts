import { invariant } from '../errors.ts';
import { roundUp } from '../mathUtils.ts';
import { alignmentOf } from '../data/alignmentOf.ts';
import { undecorate } from '../data/dataTypes.ts';
import { offsetsForProps } from '../data/offsets.ts';
import { sizeOf } from '../data/sizeOf.ts';
import { strideOf } from '../data/schemaMemoryLayout.ts';
import type { BaseData, WgslStruct } from '../data/wgslTypes.ts';
import { isAtomic, isMat, isMat2x2f, isMat3x3f, isWgslArray } from '../data/wgslTypes.ts';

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

export interface Run {
  src: number;
  dst: number;
  len: number;
  count: number;
  srcStep: number;
  dstStep: number;
}

function addRun(out: Run[], src: number, dst: number, len: number): void {
  const last = out[out.length - 1];
  if (last?.count === 1 && last.src + last.len === src && last.dst + last.len === dst) {
    last.len += len;
  } else if (last?.len === len && last.count === 1) {
    last.srcStep = src - last.src;
    last.dstStep = dst - last.dst;
    last.count = 2;
  } else if (
    last?.len === len &&
    src === last.src + last.count * last.srcStep &&
    dst === last.dst + last.count * last.dstStep
  ) {
    last.count++;
  } else {
    out.push({ src, dst, len, count: 1, srcStep: 0, dstStep: 0 });
  }
}

function collectRuns(schema: BaseData, src: number, dst: number, out: Run[]): void {
  const packedSchema = packedSchemaOf(schema);
  const matrixDim = packedMatrixDimOf(packedSchema);
  if (matrixDim) {
    const columnSize = matrixDim * 4;
    const columnStride = roundUp(columnSize, alignmentOf(packedSchema));
    for (let col = 0; col < matrixDim; col++) {
      addRun(out, src + col * columnSize, dst + col * columnStride, columnSize);
    }
  } else if (isWgslArray(packedSchema)) {
    const elementSize = packedSizeOf(packedSchema.elementType);
    const elementStride = strideOf(packedSchema);
    const elementRuns: Run[] = [];
    collectRuns(packedSchema.elementType, 0, 0, elementRuns);
    const count = packedSchema.elementCount;
    for (let i = 0; i < count; i++) {
      for (const run of elementRuns) {
        for (let r = 0; r < run.count; r++) {
          addRun(
            out,
            src + i * elementSize + run.src + r * run.srcStep,
            dst + i * elementStride + run.dst + r * run.dstStep,
            run.len,
          );
        }
      }
    }
  } else {
    addRun(out, src, dst, sizeOf(packedSchema));
  }
}

export function alignOf(values: number[]): number {
  let unit = 4;
  for (const n of values) {
    while (unit > 1 && n % unit !== 0) {
      unit >>= 1;
    }
  }
  return unit;
}

export interface Field {
  key: string;
  offset: number;
  packedSize: number;
  runs: Run[];
  span: number;
  align: number;
}

const fieldsCache = new WeakMap<WgslStruct, Field[]>();

export function fieldsOf(structSchema: WgslStruct): Field[] {
  let fields = fieldsCache.get(structSchema);
  if (!fields) {
    const offsets = offsetsForProps(structSchema);
    fields = Object.entries(structSchema.propTypes).map(([key, schema]) => {
      invariant(offsets[key] !== undefined, `Field ${key} not found in struct schema`);
      const runs: Run[] = [];
      collectRuns(schema, 0, 0, runs);
      return {
        key,
        offset: offsets[key].offset,
        packedSize: packedSizeOf(schema),
        runs,
        span: Math.max(0, ...runs.map((r) => r.dst + (r.count - 1) * r.dstStep + r.len)),
        align: alignOf(runs.flatMap((r) => [r.src, r.dst, r.len, r.srcStep, r.dstStep])),
      };
    });
    fieldsCache.set(structSchema, fields);
  }
  return fields;
}
