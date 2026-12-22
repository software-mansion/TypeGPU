import { tgpu, d, std, type TgpuComputeFn, type TgpuRoot } from 'typegpu';
import { dispatchIn, flatWorkgroupIndex } from '../dispatch.ts';
import { BLOCK_SIZE, ELEMENTS_PER_THREAD, type ScanSchemas, WORKGROUP_SIZE } from './schemas.ts';

/** Upper bound of subgroups in a workgroup, or undefined when the root cannot use subgroups */
export function maxSubgroupsIn(root: TgpuRoot): number | undefined {
  const minSize = root.device.adapterInfo?.subgroupMinSize;
  return root.enabledFeatures.has('subgroups') && minSize ? WORKGROUP_SIZE / minSize : undefined;
}

const claimedSubgroups = tgpu.workgroupVar(d.atomic(d.u32));

/**
 * Hands every subgroup of the workgroup a dense index. WGSL does not tie subgroup lanes to
 * local invocation ids, so elements are assigned by this index and the lane instead
 */
function claimSubgroupIndex(): number {
  'use gpu';
  let index = d.u32(0);
  if (std.subgroupElect()) {
    index = std.atomicAdd(claimedSubgroups.$, 1);
  }
  return std.subgroupBroadcastFirst(index);
}

/** Sum-only counterpart of `makeScanKernel`. Each subgroup scans one contiguous run of the block */
export function makeSubgroupSumKernel(
  schemas: ScanSchemas,
  reduceOnly: boolean,
  maxSubgroups: number,
): TgpuComputeFn {
  const { elementType, scanLayout } = schemas;
  const subgroupSums = tgpu.workgroupVar(d.arrayOf(elementType, maxSubgroups));

  return tgpu.computeFn({
    workgroupSize: [WORKGROUP_SIZE],
    in: {
      ...dispatchIn,
      lane: d.builtin.subgroupInvocationId,
      subgroupSize: d.builtin.subgroupSize,
    },
  })(({ lid, wid, numWorkgroups, lane, subgroupSize }) => {
    const workgroupId = flatWorkgroupIndex(wid, numWorkgroups);
    const length = scanLayout.$.input.length;
    const subgroupIdx = claimSubgroupIndex();
    const runBase = workgroupId * BLOCK_SIZE + subgroupIdx * subgroupSize * ELEMENTS_PER_THREAD;

    const partialSums = d.arrayOf(elementType, ELEMENTS_PER_THREAD)();
    let sum = elementType(0);
    for (const k of tgpu.unroll(std.range(ELEMENTS_PER_THREAD))) {
      const idx = runBase + k * subgroupSize + lane;
      let value = elementType(0);
      if (idx < length) {
        value = scanLayout.$.input[idx] as number;
      }
      if (!reduceOnly) {
        partialSums[k] = sum + std.subgroupExclusiveAdd(value);
      }
      sum += std.subgroupAdd(value);
    }
    if (lane === 0) {
      subgroupSums.$[subgroupIdx] = sum;
    }
    std.workgroupBarrier();

    let before = elementType(0);
    let total = elementType(0);
    for (const s of tgpu.unroll(std.range(maxSubgroups))) {
      if (s === subgroupIdx) {
        before = total;
      }
      total += subgroupSums.$[s] as number;
    }

    if (lid.x === 0 && workgroupId < scanLayout.$.sums.length) {
      scanLayout.$.sums[workgroupId] = total;
    }

    if (!reduceOnly) {
      for (const k of tgpu.unroll(std.range(ELEMENTS_PER_THREAD))) {
        const idx = runBase + k * subgroupSize + lane;
        if (idx < length) {
          scanLayout.$.input[idx] = before + (partialSums[k] as number);
        }
      }
    }
  });
}
