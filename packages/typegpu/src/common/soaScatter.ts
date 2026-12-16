import { invariant } from '../errors.ts';
import { strideOf } from '../data/schemaMemoryLayout.ts';
import type { WgslArray, WgslStruct } from '../data/wgslTypes.ts';
import { canGenerateCode } from '../data/compiledIO.ts';
import { DEV } from '../shared/env.ts';
import { logger } from '../tgpuLogger.ts';
import { alignOf, fieldsOf, type Field, type Run } from './soaLayout.ts';

interface FieldWrite {
  field: Field;
  src: Uint8Array;
  count: number;
  dstBase: number;
  unit: number;
}

function forEachPiece(
  write: FieldWrite,
  i: number,
  stride: number,
  visit: (src: number, dst: number, len: number) => void,
): void {
  const { field, src } = write;
  for (const run of field.runs) {
    for (let r = 0; r < run.count; r++) {
      const s = i * field.packedSize + run.src + r * run.srcStep;
      const t = write.dstBase + i * stride + run.dst + r * run.dstStep;
      const len = Math.min(run.len, src.byteLength - s);
      if (len > 0) {
        visit(s, t, len);
      }
    }
  }
}

type CompiledScatter = (
  sources: ArrayBufferView[],
  d32: Uint32Array,
  d16: Uint16Array,
  count: number,
  base: number,
) => void;

const compiledScatters = new WeakMap<Field[], CompiledScatter | null>();

const UNROLL_WORDS = 64;
const MIN_COMPILED_ELEMENTS = 32;
const MAX_STATEMENTS = 256;

function statementsOf(field: Field, unit: number): number {
  return field.runs.reduce((sum, run) => {
    const n = run.len / unit;
    return sum + (run.count * n <= UNROLL_WORDS ? run.count * n : n > UNROLL_WORDS ? 1 : n);
  }, 0);
}

function compileScatter(fields: Field[], units: number[], stride: number): CompiledScatter | null {
  if (
    fields.reduce((sum, field, f) => sum + statementsOf(field, units[f] as number), 0) >
    MAX_STATEMENTS
  ) {
    return null;
  }
  const body: string[] = [];
  fields.forEach((field, f) => {
    const unit = units[f] as number;
    const d = `d${unit * 8}`;
    const e = `e${unit * 8}`;
    for (const run of field.runs) {
      const n = run.len / unit;
      const dst = (field.offset + run.dst) / unit;
      const src = run.src / unit;
      if (run.count * n <= UNROLL_WORDS) {
        for (let r = 0; r < run.count; r++) {
          for (let k = 0; k < n; k++) {
            const at = (step: number, base: number) => base + (r * step) / unit + k;
            body.push(
              `${d}[${e} + ${at(run.dstStep, dst)}] = s${f}[a${f} + ${at(run.srcStep, src)}];`,
            );
          }
        }
      } else {
        const copy =
          n > UNROLL_WORDS
            ? `${d}.set(s${f}.subarray(y, y + ${n}), x);`
            : Array.from({ length: n }, (_, k) => `${d}[x + ${k}] = s${f}[y + ${k}];`).join(' ');
        body.push(
          `for (let r = 0, x = ${e} + ${dst}, y = a${f} + ${src}; r < ${run.count}; r++, x += ${run.dstStep / unit}, y += ${run.srcStep / unit}) { ${copy} }`,
        );
      }
    }
  });
  const widths = [...new Set(units)];
  const init = [
    'i = 0',
    ...fields.map((_, f) => `a${f} = 0`),
    ...widths.map((u) => `e${u * 8} = base / ${u}`),
  ];
  const step = [
    'i++',
    ...fields.map((field, f) => `a${f} += ${field.packedSize / (units[f] as number)}`),
    ...widths.map((u) => `e${u * 8} += ${stride / u}`),
  ];
  const code = `${fields.map((_, f) => `const s${f} = sources[${f}];`).join('\n')}
for (let ${init.join(', ')}; i < count; ${step.join(', ')}) {
${body.join('\n')}
}
`;
  try {
    // oxlint-disable-next-line typescript-eslint/no-implied-eval
    return new Function('sources', 'd32', 'd16', 'count', 'base', code) as CompiledScatter;
  } catch (error) {
    if (DEV) {
      logger.warn('fallback', `Failed to compile writeSoA scatter: ${String(error)}`);
    }
    return null;
  }
}

function getCompiledScatter(
  fields: Field[],
  units: number[],
  stride: number,
): CompiledScatter | null {
  let scatter = compiledScatters.get(fields);
  if (scatter === undefined) {
    scatter = compileScatter(fields, units, stride);
    compiledScatters.set(fields, scatter);
  }
  return scatter;
}

function viewOf(bytes: Uint8Array, unit: number): Uint32Array | Uint16Array {
  const View = unit === 4 ? Uint32Array : Uint16Array;
  return new View(
    bytes.buffer as ArrayBuffer,
    bytes.byteOffset,
    Math.floor(bytes.byteLength / unit),
  );
}

function scatterUnits(
  s: Uint32Array | Uint16Array,
  d: Uint32Array | Uint16Array,
  runs: Run[],
  count: number,
  sStep: number,
  dBase: number,
  dStep: number,
  shift: number,
): void {
  for (let i = 0, sb = 0, db = dBase; i < count; i++, sb += sStep, db += dStep) {
    for (const run of runs) {
      const n = run.len >> shift;
      for (let r = 0; r < run.count; r++) {
        const si = sb + ((run.src + r * run.srcStep) >> shift);
        const di = db + ((run.dst + r * run.dstStep) >> shift);
        for (let k = 0; k < n; k++) {
          d[di + k] = s[si + k] as number;
        }
      }
    }
  }
}

function scatterLoops(target: Uint8Array, write: FieldWrite, from: number, stride: number): number {
  const { unit, field } = write;
  const count = write.count - from;
  if (count <= 0) {
    return from;
  }
  scatterUnits(
    viewOf(write.src.subarray(from * field.packedSize), unit),
    viewOf(target, unit),
    field.runs,
    count,
    field.packedSize / unit,
    (write.dstBase + from * stride) / unit,
    stride / unit,
    unit >> 1,
  );
  return write.count;
}

export function scatterSoA(
  target: Uint8Array,
  arraySchema: WgslArray,
  soaData: Record<string, ArrayBufferView | undefined>,
  startOffset: number,
  endOffset: number,
): void {
  const elementStride = strideOf(arraySchema);
  invariant(
    startOffset % elementStride === 0,
    `startOffset (${startOffset}) must be aligned to the element stride (${elementStride})`,
  );
  const startElement = startOffset / elementStride;
  const endElement = Math.min(arraySchema.elementCount, Math.ceil(endOffset / elementStride));
  const elementCount = Math.max(0, endElement - startElement);
  const fields = fieldsOf(arraySchema.elementType as WgslStruct);
  const writes = fields.map((field): FieldWrite => {
    const unit = alignOf([field.packedSize, elementStride, field.offset, field.align]);
    const column = soaData[field.key];
    invariant(column !== undefined, `Missing SoA data for field '${field.key}'`);
    let src = new Uint8Array(column.buffer, column.byteOffset, column.byteLength);
    if (src.byteOffset % unit !== 0) {
      src = src.slice(0, Math.min(src.byteLength, elementCount * field.packedSize));
    }
    const dstBase = startElement * elementStride + field.offset;
    const available = field.packedSize === 0 ? 0 : Math.floor(src.byteLength / field.packedSize);
    const write: FieldWrite = {
      field,
      src,
      count: Math.min(elementCount, available),
      dstBase,
      unit,
    };
    let end = write.count > 0 ? dstBase + (write.count - 1) * elementStride + field.span : 0;
    if (write.count < elementCount) {
      forEachPiece(write, write.count, elementStride, (_, t, len) => {
        end = Math.max(end, t + len);
      });
    }
    if (end > target.byteLength) {
      throw new Error(
        `Field '${field.key}' does not fit in the ${target.byteLength} bytes of the buffer`,
      );
    }
    return write;
  });

  let done = 0;
  const scatter =
    elementCount >= MIN_COMPILED_ELEMENTS && canGenerateCode()
      ? getCompiledScatter(
          fields,
          writes.map((write) => write.unit),
          elementStride,
        )
      : null;
  const count = Math.min(elementCount, ...writes.map((write) => write.count));
  if (scatter && count > 0) {
    try {
      scatter(
        writes.map((write) => viewOf(write.src, write.unit)),
        viewOf(target, 4) as Uint32Array,
        viewOf(target, 2) as Uint16Array,
        count,
        startElement * elementStride,
      );
      done = count;
    } catch (error) {
      if (DEV) {
        logger.warn('fallback', `writeSoA scatter failed, using loops: ${String(error)}`);
      }
    }
  }
  writes.forEach((write) => {
    const copy = (s: number, t: number, len: number) => {
      target.set(write.src.subarray(s, s + len), t);
    };
    const full = scatterLoops(target, write, done, elementStride);
    for (let i = full; i <= write.count && i < elementCount; i++) {
      forEachPiece(write, i, elementStride, copy);
    }
  });
}
