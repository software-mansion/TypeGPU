import { tgpu, d, std, type TgpuComputeFn, type TgpuRoot } from 'typegpu';
import { dispatchIn, flatWorkgroupIndex } from '../dispatch.ts';
import { BLOCK_SIZE, ELEMENTS_PER_THREAD, type ScanSchemas, WORKGROUP_SIZE } from './schemas.ts';

/** Whether sums on this root can use subgroup operations */
export function hasSubgroups(root: TgpuRoot): boolean {
  return root.enabledFeatures.has('subgroups');
}

const SLOT_SHIFT = 16;
const LANES_MASK = (1 << SLOT_SHIFT) - 1;

/** Consecutive elements a lane sums on its own before the subgroup combines them */
const CHUNK_SIZE = 4;
const CHUNKS_PER_THREAD = ELEMENTS_PER_THREAD / CHUNK_SIZE;

/** Number of subgroups that claimed a slot in the upper half, their total lanes in the lower */
const claimed = tgpu.workgroupVar(d.atomic(d.u32));

/**
 * Claims the next slot and `lanes` consecutive positions for the calling subgroup. WGSL ties
 * lanes to neither local invocation ids nor full subgroups, so elements are assigned by claim
 */
function claim(lanes: number): number {
  'use gpu';
  let previous = d.u32(0);
  if (std.subgroupElect()) {
    previous = std.atomicAdd(claimed.$, (d.u32(1) << SLOT_SHIFT) | lanes);
  }
  return std.subgroupBroadcastFirst(previous);
}

/** Sum-only counterpart of `makeReduceKernel` */
export function makeSubgroupReduceKernel(schemas: ScanSchemas): TgpuComputeFn {
  const { elementType, scanLayout, workgroupMemory } = schemas;

  return tgpu.computeFn({
    workgroupSize: [WORKGROUP_SIZE],
    in: { ...dispatchIn, lane: d.builtin.subgroupInvocationId },
  })(({ lid, wid, numWorkgroups, lane }) => {
    const lanes = std.subgroupAdd(d.u32(1));
    const workgroupId = flatWorkgroupIndex(wid, numWorkgroups);
    const length = scanLayout.$.input.length;

    let sum = elementType(0);
    for (const k of tgpu.unroll(std.range(ELEMENTS_PER_THREAD))) {
      const idx = workgroupId * BLOCK_SIZE + k * WORKGROUP_SIZE + lid.x;
      if (idx < length) {
        sum += scanLayout.$.input[idx] as number;
      }
    }
    sum = std.subgroupAdd(sum);
    if (std.subgroupElect()) {
      workgroupMemory.$[std.atomicAdd(claimed.$, 1)] = sum;
    }
    std.workgroupBarrier();

    const count = std.atomicLoad(claimed.$);
    let total = elementType(0);
    for (let s = lane; s < count; s += lanes) {
      total += workgroupMemory.$[s] as number;
    }
    total = std.subgroupAdd(total);
    if (lid.x === 0 && workgroupId < scanLayout.$.sums.length) {
      scanLayout.$.sums[workgroupId] = total;
    }
  });
}

/** Sum-only counterpart of `makeScanKernel`. Each subgroup scans one contiguous run of the block */
export function makeSubgroupScanKernel(schemas: ScanSchemas): TgpuComputeFn {
  const { elementType, scanLayout, workgroupMemory } = schemas;

  return tgpu.computeFn({
    workgroupSize: [WORKGROUP_SIZE],
    in: { ...dispatchIn, lane: d.builtin.subgroupInvocationId },
  })(({ wid, numWorkgroups, lane }) => {
    const workgroupId = flatWorkgroupIndex(wid, numWorkgroups);
    const length = scanLayout.$.input.length;
    const lanes = std.subgroupAdd(d.u32(1));
    const claimedBefore = claim(lanes);
    const slot = claimedBefore >>> SLOT_SHIFT;
    const firstIdx =
      workgroupId * BLOCK_SIZE +
      (claimedBefore & LANES_MASK) * ELEMENTS_PER_THREAD +
      lane * CHUNK_SIZE;

    const partialSums = d.arrayOf(elementType, ELEMENTS_PER_THREAD)();
    let sum = elementType(0);
    for (const c of tgpu.unroll(std.range(CHUNKS_PER_THREAD))) {
      let chunkSum = elementType(0);
      for (const i of tgpu.unroll(std.range(CHUNK_SIZE))) {
        const idx = firstIdx + c * lanes * CHUNK_SIZE + i;
        partialSums[c * CHUNK_SIZE + i] = chunkSum;
        if (idx < length) {
          chunkSum += scanLayout.$.input[idx] as number;
        }
      }

      const chunkOffset = sum + std.subgroupExclusiveAdd(chunkSum);
      for (const i of tgpu.unroll(std.range(CHUNK_SIZE))) {
        partialSums[c * CHUNK_SIZE + i] = (partialSums[c * CHUNK_SIZE + i] as number) + chunkOffset;
      }
      sum += std.subgroupAdd(chunkSum);
    }
    if (lane === 0) {
      workgroupMemory.$[slot] = sum;
    }
    std.workgroupBarrier();

    let before = elementType(0);
    for (let s = lane; s < slot; s += lanes) {
      before += workgroupMemory.$[s] as number;
    }
    before = std.subgroupAdd(before);
    if (workgroupId < scanLayout.$.sums.length) {
      before += scanLayout.$.sums[workgroupId] as number;
    }

    for (const c of tgpu.unroll(std.range(CHUNKS_PER_THREAD))) {
      for (const i of tgpu.unroll(std.range(CHUNK_SIZE))) {
        const idx = firstIdx + c * lanes * CHUNK_SIZE + i;
        if (idx < length) {
          scanLayout.$.input[idx] = before + (partialSums[c * CHUNK_SIZE + i] as number);
        }
      }
    }
  });
}
