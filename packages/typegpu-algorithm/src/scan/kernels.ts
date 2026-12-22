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
 * Hands every subgroup its own range of `laneCount` threads and returns the first one. WGSL ties
 * subgroup lanes neither to local invocation ids nor to full subgroups, so ranges are claimed
 */
function claimThreads(lane: number, laneCount: number): number {
  'use gpu';
  let firstThread = d.u32(0);
  if (lane === 0) {
    firstThread = std.atomicAdd(claimedThreads.$, laneCount);
  }
  return std.subgroupBroadcastFirst(firstThread);
}

/** Exclusive scan of every block, seeded with the block's entry in `sums` */
export function makeScanKernel(
  schemas: ScanSchemas,
  { operation: op, identityElement: identity, subgroups = true }: ScanOptions,
) {
  const { elementType, scanLayout, tile, threadSums, groupSums } = schemas;
  const load = makeLoad(schemas, identity);
  const isSubgroupSum = subgroups && op === std.add && identity === 0;

  function store(idx: number, value: number) {
    'use gpu';
    if (idx < scanLayout.$.input.length) {
      scanLayout.$.input[idx] = value;
    }
  }

  /** Every thread scans consecutive elements, the thread sums are folded in groups */
  function scanBlock(blockStart: number, seed: number, threadIdx: number) {
    'use gpu';
    const firstIdx = threadIdx * ELEMENTS_PER_THREAD;
    const partialSums = d.arrayOf(elementType, ELEMENTS_PER_THREAD)();
    let threadSum = elementType(identity);
    for (const i of tgpu.unroll(std.range(ELEMENTS_PER_THREAD))) {
      partialSums[i] = threadSum;
      threadSum = op(threadSum, load(blockStart + firstIdx + i));
    }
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

    let before = elementType(seed);
    for (let i = d.u32(0); i < group; i++) {
      before = op(before, groupSums.$[i] as number);
    }
    before = op(before, inGroup);
    for (const i of tgpu.unroll(std.range(ELEMENTS_PER_THREAD))) {
      tile.$[padded(firstIdx + i)] = op(before, partialSums[i] as number);
    }
    std.workgroupBarrier();

    // Some GPUs are only fast when neighboring threads store to neighboring elements
    for (const i of tgpu.unroll(std.range(ELEMENTS_PER_THREAD))) {
      const tileIdx = i * WORKGROUP_SIZE + threadIdx;
      store(blockStart + tileIdx, tile.$[padded(tileIdx)] as number);
    }
  }

  /** Sum-only counterpart of `scanBlock`. Every subgroup scans consecutive rows of elements */
  function sumBlock(blockStart: number, seed: number, lane: number) {
    'use gpu';
    const laneCount = std.subgroupAdd(d.u32(1));
    const firstThread = claimThreads(lane, laneCount);
    const firstIdx = blockStart + firstThread * ELEMENTS_PER_THREAD + lane;

    // One loop per step, so that the reductions of different rows can overlap
    const values = d.arrayOf(elementType, ELEMENTS_PER_THREAD)();
    for (const i of tgpu.unroll(std.range(ELEMENTS_PER_THREAD))) {
      values[i] = load(firstIdx + i * laneCount);
    }
    const partialSums = d.arrayOf(elementType, ELEMENTS_PER_THREAD)();
    for (const i of tgpu.unroll(std.range(ELEMENTS_PER_THREAD))) {
      partialSums[i] = std.subgroupExclusiveAdd(values[i] as number);
    }
    let subgroupSum = elementType(0);
    for (const i of tgpu.unroll(std.range(ELEMENTS_PER_THREAD))) {
      const inRow = partialSums[i] as number;
      partialSums[i] = subgroupSum + inRow;
      // The last lane holds the sum of the row
      subgroupSum += std.subgroupShuffle(inRow + (values[i] as number), laneCount - 1);
    }
    // Only the first thread of a subgroup holds a sum, the other entries stay zero
    if (lane === 0) {
      threadSums.$[firstThread] = subgroupSum;
    }
    std.workgroupBarrier();

    let earlierSums = elementType(0);
    for (let i = lane; i < firstThread; i += laneCount) {
      earlierSums += threadSums.$[i] as number;
    }
    const before = seed + std.subgroupAdd(earlierSums);
    for (const i of tgpu.unroll(std.range(ELEMENTS_PER_THREAD))) {
      store(firstIdx + i * laneCount, before + (partialSums[i] as number));
    }
  }

  return tgpu.computeFn({
    workgroupSize: [WORKGROUP_SIZE],
    in: { ...dispatchIn, lane: d.builtin.subgroupInvocationId },
  })(({ lid, wid, numWorkgroups, lane }) => {
    const blockIdx = flatWorkgroupIndex(wid, numWorkgroups);
    if (blockIdx >= scanLayout.$.sums.length) {
      return;
    }

    const blockStart = blockIdx * BLOCK_SIZE;
    const seed = scanLayout.$.sums[blockIdx] as number;
    if (isSubgroupSum && std.extensionEnabled('subgroups')) {
      sumBlock(blockStart, seed, lane);
    } else {
      scanBlock(blockStart, seed, lid.x);
    }
  });
}
