import {
  d,
  type StorageFlag,
  type TgpuBuffer,
  type TgpuComputePipeline,
  type TgpuRoot,
} from 'typegpu';
import { runtime } from '@typegpu/prune';
import { type DispatchStep, stepRunner } from '../runPass.ts';
import type { RunOptions } from '../types.ts';
import { decomposeWorkgroups } from '../workgroups.ts';
import { makeApplySumsKernel, makeScanKernel } from './kernels.ts';
import { BLOCK_SIZE, makeScanSchemas, type ScanElementType, type ScanSchemas } from './schemas.ts';
import type { BinaryOp } from './types.ts';

export type ScanBuffer<TElement extends ScanElementType = ScanElementType> = TgpuBuffer<
  d.WgslArray<TElement>
> &
  StorageFlag;

export interface PrefixScanOptions extends BinaryOp {
  /** Computes only the aggregate of the buffer instead of the full scan. Defaults to false */
  reduceOnly?: boolean;
}

/**
 * A reusable execution plan for scanning a specific buffer. All scratch buffers and
 * bind groups are created once, so `run` only records dispatches.
 */
export interface PrefixScanPlan<TElement extends ScanElementType = ScanElementType> {
  /**
   * The buffer holding the result after `run`. For a full prefix scan this is the scanned
   * buffer itself, for a reduction it is a single-element buffer owned by the plan.
   */
  readonly resultBuffer: ScanBuffer<TElement>;
  /** Eagerly initializes every pipeline synchronously. Calling this is optional */
  initSync(): void;
  /** Eagerly initializes every pipeline asynchronously. Calling this is optional */
  initAsync(): Promise<void>;
  /** Dispatches the scan. Can be called repeatedly */
  run(options?: RunOptions): void;
  /** Destroys the scratch buffers owned by this plan, including a reduction's result buffer */
  destroy(): void;
}

interface ScanPipelines {
  schemas: ScanSchemas;
  scan: TgpuComputePipeline;
  /** Only a full scan has it */
  applySums: TgpuComputePipeline | undefined;
}

interface CacheLike<K, V> {
  get(key: K): V | undefined;
  set(key: K, value: V): unknown;
}

function getOrCreate<K, V>(cache: CacheLike<K, V>, key: K, create: () => V): V {
  const cached = cache.get(key);
  if (cached !== undefined) {
    return cached;
  }

  const created = create();
  cache.set(key, created);
  return created;
}

const pipelineCache = new WeakMap<
  TgpuRoot,
  WeakMap<BinaryOp['operation'], Map<string, ScanPipelines>>
>();

function pipelinesFor(
  root: TgpuRoot,
  elementType: ScanElementType,
  options: PrefixScanOptions,
): ScanPipelines {
  const { operation, identityElement, reduceOnly = false } = options;
  const byOperation = getOrCreate(pipelineCache, root, () => new WeakMap());
  const byVariant = getOrCreate(byOperation, operation, () => new Map());

  return getOrCreate(byVariant, `${elementType.type}_${identityElement}_${reduceOnly}`, () => {
    const schemas = makeScanSchemas(elementType);
    return {
      schemas,
      scan: root.createComputePipeline({
        compute: makeScanKernel(schemas, operation, identityElement, reduceOnly),
      }),
      applySums: reduceOnly
        ? undefined
        : root.createComputePipeline({ compute: makeApplySumsKernel(schemas, operation) }),
    };
  });
}

/** Everything but the buffer is known already, so shaders are made here, and the rest per buffer */
function planner(root: TgpuRoot, target: ScanBuffer | ScanElementType, options: PrefixScanOptions) {
  const elementType = d.isData(target) ? target : target.dataType.elementType;
  const { schemas, scan, applySums } = pipelinesFor(root, elementType, options);
  const { scanLayout, applySumsLayout } = schemas;

  return runtime((buffer: ScanBuffer) => {
    if (buffer.dataType.elementCount === 0) {
      throw new Error('Cannot scan an empty buffer.');
    }

    const steps: DispatchStep[] = [];
    const scratch: ScanBuffer[] = [];
    const applyLevels: { target: ScanBuffer; sums: ScanBuffer; numWorkgroups: number }[] = [];

    let current: ScanBuffer = buffer;
    let resultBuffer: ScanBuffer = buffer;

    for (;;) {
      const numWorkgroups = Math.ceil(current.dataType.elementCount / BLOCK_SIZE);
      const sums = root.createBuffer(d.arrayOf(elementType, numWorkgroups)).$usage('storage');
      scratch.push(sums);

      steps.push({
        pipeline: scan.with(root.createBindGroup(scanLayout, { input: current, sums })),
        workgroups: decomposeWorkgroups(numWorkgroups),
      });

      if (numWorkgroups === 1) {
        if (!applySums) {
          resultBuffer = sums;
        }
        break;
      }

      applyLevels.push({ target: current, sums, numWorkgroups });
      current = sums;
    }

    if (applySums) {
      for (const level of applyLevels.toReversed()) {
        steps.push({
          pipeline: applySums.with(
            root.createBindGroup(applySumsLayout, { input: level.target, sums: level.sums }),
          ),
          workgroups: decomposeWorkgroups(level.numWorkgroups),
        });
      }
    }

    const plan: PrefixScanPlan = {
      resultBuffer,
      ...stepRunner(root.device, steps),

      destroy(): void {
        for (const buffer of scratch) {
          buffer.destroy();
        }
      },
    };

    return { plan, scratch };
  });
}

/**
 * Creates a reusable plan for an exclusive prefix scan (or, with `reduceOnly`, a reduction)
 * of `buffer` in place with the given associative operation. Pipelines are shared between
 * plans created for the same `root`, `operation`, `identityElement` and element type.
 *
 * Given an element type instead of a buffer, returns a function that creates plans for buffers
 * of any size. It's one that can be returned from `precompile()`.
 */
export function createPrefixScan<TElement extends ScanElementType>(
  root: TgpuRoot,
  buffer: ScanBuffer<TElement>,
  options: PrefixScanOptions,
): PrefixScanPlan<TElement>;
export function createPrefixScan<TElement extends ScanElementType>(
  root: TgpuRoot,
  elementType: TElement,
  options: PrefixScanOptions,
): (buffer: ScanBuffer<TElement>) => PrefixScanPlan<TElement>;
export function createPrefixScan(
  root: TgpuRoot,
  bufferOrType: unknown,
  options: PrefixScanOptions,
): unknown {
  const target = bufferOrType as ScanBuffer | ScanElementType;
  const prepare = planner(root, target, options);
  const create = runtime((buffer: ScanBuffer) => prepare(buffer).plan);
  return d.isData(target) ? create : create(target);
}

/**
 * Performs an exclusive prefix scan of `buffer` in place and returns it. Given an element type
 * instead of a buffer, returns a function that does so with any buffer.
 */
export function prefixScan<TElement extends ScanElementType>(
  root: TgpuRoot,
  buffer: ScanBuffer<TElement>,
  binaryOp: BinaryOp,
): ScanBuffer<TElement>;
export function prefixScan<TElement extends ScanElementType>(
  root: TgpuRoot,
  elementType: TElement,
  binaryOp: BinaryOp,
): (buffer: ScanBuffer<TElement>) => ScanBuffer<TElement>;
export function prefixScan(root: TgpuRoot, bufferOrType: unknown, binaryOp: BinaryOp): unknown {
  const target = bufferOrType as ScanBuffer | ScanElementType;
  const prepare = planner(root, target, { ...binaryOp, reduceOnly: false });
  const scan = runtime((buffer: ScanBuffer) => {
    const { plan } = prepare(buffer);
    plan.run();
    plan.destroy();
    return buffer;
  });
  return d.isData(target) ? scan : scan(target);
}

/**
 * Reduces `buffer` with the given associative operation, returning a single-element buffer
 * with the aggregate. The input is left untouched and the caller owns the returned buffer.
 * Given an element type instead of a buffer, returns a function that does so with any buffer.
 */
export function reduce<TElement extends ScanElementType>(
  root: TgpuRoot,
  buffer: ScanBuffer<TElement>,
  binaryOp: BinaryOp,
): ScanBuffer<TElement>;
export function reduce<TElement extends ScanElementType>(
  root: TgpuRoot,
  elementType: TElement,
  binaryOp: BinaryOp,
): (buffer: ScanBuffer<TElement>) => ScanBuffer<TElement>;
export function reduce(root: TgpuRoot, bufferOrType: unknown, binaryOp: BinaryOp): unknown {
  const target = bufferOrType as ScanBuffer | ScanElementType;
  const prepare = planner(root, target, { ...binaryOp, reduceOnly: true });
  const run = runtime((buffer: ScanBuffer) => {
    const { plan, scratch } = prepare(buffer);
    plan.run();
    for (const scratchBuffer of scratch) {
      if (scratchBuffer !== plan.resultBuffer) {
        scratchBuffer.destroy();
      }
    }
    return plan.resultBuffer;
  });
  return d.isData(target) ? run : run(target);
}
