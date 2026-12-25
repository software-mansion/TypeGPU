import { tgpu, d, std, type StorageFlag, type TgpuBuffer, type TgpuRoot } from 'typegpu';
import { runtime } from '@typegpu/prune';
import { dispatchIn, flatWorkgroupIndex } from '../dispatch.ts';
import { beginRunPass, dispatch } from '../runPass.ts';
import { createPrefixScan } from '../scan/index.ts';
import type { RunOptions, Sorter } from '../types.ts';
import { decomposeWorkgroups } from '../workgroups.ts';
import { makeCountKernel } from './count.ts';
import { normalizeKey } from './key.ts';
import { makeScatterKernel } from './scatter.ts';
import {
  histLayout,
  KEYS_PER_THREAD,
  makeRadixSchemas,
  RADIX_BITS,
  RADIX_SIZE,
  type RadixKeyType,
  type RadixSchemas,
  shiftLayout,
  tileCount,
  TILE_SIZE,
  TILE_THREADS,
} from './schemas.ts';
import type { RadixSorterBuffers, RadixSorterOptions, RadixSorterShape } from './types.ts';

type KeyBuffer = TgpuBuffer<d.WgslArray<RadixKeyType>> & StorageFlag;
type ValueBuffer = TgpuBuffer<d.WgslArray<d.AnyWgslData>> & StorageFlag;

function makeCopyKernel(schemas: RadixSchemas) {
  const { ioLayout, writeOutput } = schemas;

  return tgpu.computeFn({ workgroupSize: [TILE_THREADS], in: dispatchIn })(
    ({ lid, wid, numWorkgroups }) => {
      const tileId = flatWorkgroupIndex(wid, numWorkgroups);
      if (tileId >= tileCount()) {
        return;
      }

      const size = ioLayout.$.src.length;
      const tileBase = tileId * TILE_SIZE;
      for (const k of tgpu.unroll(std.range(KEYS_PER_THREAD))) {
        const idx = tileBase + k * TILE_THREADS + lid.x;
        if (idx < size) {
          writeOutput(ioLayout.$.src[idx] as number, idx, idx);
        }
      }
    },
  );
}

/** Makes the shaders, and returns what makes a sorter of given buffers with them */
function sorterMaker(root: TgpuRoot, keyType: RadixKeyType, shape: RadixSorterShape) {
  const { keyBits, sortKey } = normalizeKey(keyType, shape);
  const schemas = makeRadixSchemas(keyType, sortKey, shape.values);
  const { ioLayout, valuesLayout } = schemas;
  const valueArray = shape.values && d.arrayOf(shape.values);
  const numPasses = Math.ceil(keyBits / RADIX_BITS);

  const count = root.createComputePipeline({ compute: makeCountKernel(schemas) });
  const scatter = root.createComputePipeline({ compute: makeScatterKernel(schemas) });
  const copy = root.createComputePipeline({ compute: makeCopyKernel(schemas) });
  const scan = createPrefixScan(root, d.u32, { operation: std.add, identityElement: 0 });

  return runtime((keyBuffer: KeyBuffer, io: RadixSorterBuffers = {}): Sorter => {
    const valueBuffer = io.values as ValueBuffer | undefined;
    const outKeys = (io.out?.keys ?? keyBuffer) as KeyBuffer;
    const outValues = (io.out ? io.out.values : valueBuffer) as ValueBuffer | undefined;
    const size = keyBuffer.dataType.elementCount;

    if (size === 0) {
      throw new Error('Cannot create a radix sorter for an empty buffer.');
    }
    if ((valueBuffer === undefined) !== (outValues === undefined)) {
      throw new Error('Sorting with values requires both `values` and `out.values`.');
    }
    if ((valueBuffer === undefined) !== (valueArray === undefined)) {
      throw new Error('Sorting with values requires both their type and a buffer of them.');
    }
    for (const [name, buffer] of [
      ['values', valueBuffer],
      ['out.keys', outKeys],
      ['out.values', outValues],
    ] as const) {
      if (buffer && buffer.dataType.elementCount !== size) {
        throw new Error(
          `The ${name} buffer (${buffer.dataType.elementCount} elements) must match the key buffer (${size} elements).`,
        );
      }
    }

    const numTiles = Math.ceil(size / TILE_SIZE);
    const tileDispatch = decomposeWorkgroups(numTiles);
    const aliasesInput =
      outKeys.buffer === keyBuffer.buffer ||
      (valueBuffer !== undefined && outValues?.buffer === valueBuffer.buffer);
    const endsInTemp = aliasesInput && numPasses % 2 === 1;

    const histBuffer = root.createBuffer(d.arrayOf(d.u32, numTiles * RADIX_SIZE)).$usage('storage');
    const tempKeys = root.createBuffer(d.arrayOf(keyType, size)).$usage('storage') as KeyBuffer;
    const tempValues =
      valueArray && (root.createBuffer(valueArray(size)).$usage('storage') as ValueBuffer);
    const owned: { destroy(): void }[] = [histBuffer, tempKeys];
    if (tempValues) {
      owned.push(tempValues);
    }

    const scanPlan = scan(histBuffer);

    const histBg = root.createBindGroup(histLayout, { hist: histBuffer });
    const countPipeline = count.with(histBg);
    const scatterPipeline = scatter.with(histBg);

    function ioBindGroups(
      src: KeyBuffer,
      dst: KeyBuffer,
      srcVals?: ValueBuffer,
      dstVals?: ValueBuffer,
    ) {
      const io = root.createBindGroup(ioLayout, { src, dst });
      const vals =
        srcVals && dstVals ? root.createBindGroup(valuesLayout, { srcVals, dstVals }) : undefined;
      return { io, vals };
    }

    const passes = Array.from({ length: numPasses }, (_, pass) => {
      const toOut = (numPasses - 1 - pass) % 2 === (endsInTemp ? 1 : 0);
      const dst = toOut ? outKeys : tempKeys;
      const src = pass === 0 ? keyBuffer : toOut ? tempKeys : outKeys;
      const dstVals = toOut ? outValues : tempValues;
      const srcVals = pass === 0 ? valueBuffer : toOut ? tempValues : outValues;
      const { io, vals } = ioBindGroups(src, dst, srcVals, dstVals);

      const shift = root.createBuffer(d.u32, pass * RADIX_BITS).$usage('uniform');
      owned.push(shift);
      const shiftBg = root.createBindGroup(shiftLayout, { shift });

      const scatterPass = scatterPipeline.with(io).with(shiftBg);
      return {
        count: countPipeline.with(io).with(shiftBg),
        scatter: vals ? scatterPass.with(vals) : scatterPass,
      };
    });

    // The histogram tells the copy how many tiles there are
    const finalCopy = endsInTemp
      ? (() => {
          const { io, vals } = ioBindGroups(tempKeys, outKeys, tempValues, outValues);
          const bound = copy.with(histBg).with(io);
          return vals ? bound.with(vals) : bound;
        })()
      : undefined;

    const pipelines = [countPipeline, scatterPipeline, ...(finalCopy ? [finalCopy] : [])];

    return {
      size,

      initSync(): void {
        for (const pipeline of pipelines) {
          pipeline.initSync();
        }
        scanPlan.initSync();
      },

      async initAsync(): Promise<void> {
        await Promise.all([...pipelines.map((p) => p.initAsync()), scanPlan.initAsync()]);
      },

      run(runOptions?: RunOptions): void {
        const recording = beginRunPass(root.device, runOptions);
        for (const pass of passes) {
          dispatch(pass.count, recording.pass, tileDispatch);
          scanPlan.run({ pass: recording.pass });
          dispatch(pass.scatter, recording.pass, tileDispatch);
        }
        if (finalCopy) {
          dispatch(finalCopy, recording.pass, tileDispatch);
        }
        recording.finish();
      },

      destroy(): void {
        scanPlan.destroy();
        for (const buffer of owned) {
          buffer.destroy();
        }
      },
    };
  });
}

/**
 * Creates a stable LSD radix sorter for a `u32`, `i32` or `f32` key buffer, optionally
 * reordering a payload buffer alongside the keys. All GPU resources are created up front,
 * so `run` only records dispatches.
 *
 * Given types of keys and values instead of buffers, returns a function that creates sorters
 * for buffers of any size. It's one that can be returned from `precompile()`.
 *
 * For `f32` keys, -0 and +0 compare equal.
 */
export function createRadixSorter<
  TKey extends RadixKeyType,
  TValue extends d.AnyWgslData = d.AnyWgslData,
>(
  root: TgpuRoot,
  keys: TgpuBuffer<d.WgslArray<TKey>> & StorageFlag,
  options?: RadixSorterOptions<TKey, TValue>,
): Sorter;
export function createRadixSorter<
  TKey extends RadixKeyType,
  TValue extends d.AnyWgslData = d.AnyWgslData,
>(
  root: TgpuRoot,
  keyType: TKey,
  shape?: RadixSorterShape<TValue>,
): (
  keys: TgpuBuffer<d.WgslArray<TKey>> & StorageFlag,
  io?: RadixSorterBuffers<TKey, TValue>,
) => Sorter;
export function createRadixSorter(
  root: TgpuRoot,
  keysOrType: unknown,
  options: RadixSorterOptions | RadixSorterShape = {},
): unknown {
  const target = keysOrType as KeyBuffer | RadixKeyType;
  if (d.isData(target)) {
    return sorterMaker(root, target, options as RadixSorterShape);
  }
  const { values, out, ...rest } = options as RadixSorterOptions;
  const shape = { ...rest, values: values?.dataType.elementType };
  return sorterMaker(root, target.dataType.elementType, shape)(target, { values, out });
}
