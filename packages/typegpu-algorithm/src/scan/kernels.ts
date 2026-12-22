import { tgpu, d, std } from 'typegpu';
import { dispatchIn, flatWorkgroupIndex } from '../dispatch.ts';
import {
  BLOCK_SIZE,
  ELEMENTS_PER_THREAD,
  GROUP_COUNT,
  GROUP_SIZE,
  type ScanSchemas,
  WORKGROUP_SIZE,
} from './schemas.ts';
import type { BinaryOp, ScanOptions } from './types.ts';

function makeLoad({ elementType, scanLayout }: ScanSchemas, identity: number) {
  return function load(idx: number): number {
    'use gpu';
    let value = elementType(identity);
    if (idx < scanLayout.$.input.length) {
      value = scanLayout.$.input[idx] as number;
    }
    return value;
  };
}

/** Writes the aggregate of every block to `sums` */
export function makeReduceKernel(
  schemas: ScanSchemas,
  { operation: op, identityElement: identity }: BinaryOp,
) {
  const { elementType, scanLayout, threadSums, groupSums } = schemas;
  const load = makeLoad(schemas, identity);

  return tgpu.computeFn({ workgroupSize: [WORKGROUP_SIZE], in: dispatchIn })(
    ({ lid, wid, numWorkgroups }) => {
      const blockIdx = flatWorkgroupIndex(wid, numWorkgroups);
      if (blockIdx >= scanLayout.$.sums.length) {
        return;
      }

      const threadIdx = lid.x;
      const firstIdx = blockIdx * BLOCK_SIZE + threadIdx * ELEMENTS_PER_THREAD;
      let threadSum = elementType(identity);
      for (const i of tgpu.unroll(std.range(ELEMENTS_PER_THREAD))) {
        threadSum = op(threadSum, load(firstIdx + i));
      }
      threadSums.$[threadIdx] = threadSum;
      std.workgroupBarrier();

      if (threadIdx < GROUP_COUNT) {
        let groupSum = elementType(identity);
        for (const i of tgpu.unroll(std.range(GROUP_SIZE))) {
          groupSum = op(groupSum, threadSums.$[threadIdx * GROUP_SIZE + i] as number);
        }
        groupSums.$[threadIdx] = groupSum;
      }
      std.workgroupBarrier();

      if (threadIdx === 0) {
        let blockSum = elementType(identity);
        for (const i of tgpu.unroll(std.range(GROUP_COUNT))) {
          blockSum = op(blockSum, groupSums.$[i] as number);
        }
        scanLayout.$.sums[blockIdx] = blockSum;
      }
    },
  );
}

function padded(i: number): number {
  'use gpu';
  return i + (i >>> 5);
}

const claimedThreads = tgpu.workgroupVar(d.atomic(d.u32));

/**
 * Numbers the threads so that every subgroup covers a contiguous range. WGSL ties subgroup
 * lanes neither to local invocation ids nor to full subgroups, so the ranges are claimed
 */
function claimThreadIdx(lane: number): number {
  'use gpu';
  const laneCount = std.subgroupAdd(d.u32(1));
  let firstThread = d.u32(0);
  if (std.subgroupElect()) {
    firstThread = std.atomicAdd(claimedThreads.$, laneCount);
  }
  return std.subgroupBroadcastFirst(firstThread) + lane;
}

/** Exclusive scan of every block, seeded with the block's entry in `sums` */
export function makeScanKernel(
  schemas: ScanSchemas,
  { operation: op, identityElement: identity, subgroups = true }: ScanOptions,
) {
  const { elementType, scanLayout, tile, threadSums, groupSums } = schemas;
  const load = makeLoad(schemas, identity);
  const isSubgroupSum = subgroups && op === std.add && identity === 0;

  /** Aggregate of the threads before this one, folded in groups of threads */
  function foldBefore(threadIdx: number, threadSum: number): number {
    'use gpu';
    threadSums.$[threadIdx] = threadSum;
    std.workgroupBarrier();

    const group = std.intdiv(threadIdx, GROUP_SIZE);
    let inGroup = elementType(identity);
    for (let i = group * GROUP_SIZE; i < threadIdx; i++) {
      inGroup = op(inGroup, threadSums.$[i] as number);
    }
    if (threadIdx % GROUP_SIZE === GROUP_SIZE - 1) {
      groupSums.$[group] = op(inGroup, threadSum);
    }
    std.workgroupBarrier();

    let before = elementType(identity);
    for (let i = d.u32(0); i < group; i++) {
      before = op(before, groupSums.$[i] as number);
    }
    return op(before, inGroup);
  }

  /** Subgroup counterpart of `foldBefore` for sums */
  function sumBefore(threadIdx: number, threadSum: number, lane: number): number {
    'use gpu';
    const inSubgroup = std.subgroupExclusiveAdd(threadSum);
    const subgroupSum = std.subgroupAdd(threadSum);
    const laneCount = std.subgroupAdd(d.u32(1));
    // Only the first thread of a subgroup holds a sum, the other entries stay zero
    if (lane === 0) {
      threadSums.$[threadIdx] = subgroupSum;
    }
    std.workgroupBarrier();

    const firstThread = threadIdx - lane;
    let before = elementType(0);
    for (let i = lane; i < firstThread; i += laneCount) {
      before += threadSums.$[i] as number;
    }
    return std.subgroupAdd(before) + inSubgroup;
  }

  return tgpu.computeFn({
    workgroupSize: [WORKGROUP_SIZE],
    in: { ...dispatchIn, lane: d.builtin.subgroupInvocationId },
  })(({ lid, wid, numWorkgroups, lane }) => {
    const blockIdx = flatWorkgroupIndex(wid, numWorkgroups);
    if (blockIdx >= scanLayout.$.sums.length) {
      return;
    }

    const threadIdx =
      isSubgroupSum && std.extensionEnabled('subgroups') ? claimThreadIdx(lane) : lid.x;
    const firstIdx = blockIdx * BLOCK_SIZE + threadIdx * ELEMENTS_PER_THREAD;
    const partialSums = d.arrayOf(elementType, ELEMENTS_PER_THREAD)();
    let threadSum = elementType(identity);
    for (const i of tgpu.unroll(std.range(ELEMENTS_PER_THREAD))) {
      partialSums[i] = threadSum;
      threadSum = op(threadSum, load(firstIdx + i));
    }

    const beforeThread =
      isSubgroupSum && std.extensionEnabled('subgroups')
        ? sumBefore(threadIdx, threadSum, lane)
        : foldBefore(threadIdx, threadSum);
    const before = op(scanLayout.$.sums[blockIdx] as number, beforeThread);

    for (const i of tgpu.unroll(std.range(ELEMENTS_PER_THREAD))) {
      tile.$[padded(threadIdx * ELEMENTS_PER_THREAD + i)] = op(before, partialSums[i] as number);
    }
    std.workgroupBarrier();

    // Some GPUs are only fast when neighboring threads store to neighboring elements
    for (const i of tgpu.unroll(std.range(ELEMENTS_PER_THREAD))) {
      const tileIdx = i * WORKGROUP_SIZE + lid.x;
      const idx = blockIdx * BLOCK_SIZE + tileIdx;
      if (idx < scanLayout.$.input.length) {
        scanLayout.$.input[idx] = tile.$[padded(tileIdx)] as number;
      }
    }
  });
}
