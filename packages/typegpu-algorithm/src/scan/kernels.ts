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
import type { BinaryOp } from './types.ts';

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

export function makeReduceKernel(
  schemas: ScanSchemas,
  op: BinaryOp['operation'],
  identity: number,
) {
  const { elementType, scanLayout, threadSums, groupSums } = schemas;
  const load = makeLoad(schemas, identity);

  return tgpu.computeFn({ workgroupSize: [WORKGROUP_SIZE], in: dispatchIn })(
    ({ lid, wid, numWorkgroups }) => {
      const workgroupId = flatWorkgroupIndex(wid, numWorkgroups);
      const localIdx = lid.x;
      const tileBase = workgroupId * BLOCK_SIZE;

      let sum = elementType(identity);
      for (const i of tgpu.unroll(std.range(ELEMENTS_PER_THREAD))) {
        sum = op(sum, load(tileBase + localIdx * ELEMENTS_PER_THREAD + i));
      }
      threadSums.$[localIdx] = sum;
      std.workgroupBarrier();

      if (localIdx < GROUP_COUNT) {
        let groupSum = elementType(identity);
        for (const i of tgpu.unroll(std.range(GROUP_SIZE))) {
          groupSum = op(groupSum, threadSums.$[localIdx * GROUP_SIZE + i] as number);
        }
        groupSums.$[localIdx] = groupSum;
      }
      std.workgroupBarrier();

      if (localIdx === 0 && workgroupId < scanLayout.$.sums.length) {
        let total = elementType(identity);
        for (const g of tgpu.unroll(std.range(GROUP_COUNT))) {
          total = op(total, groupSums.$[g] as number);
        }
        scanLayout.$.sums[workgroupId] = total;
      }
    },
  );
}

/** Exclusive scan of every block, starting from the block's entry in `sums` */
export function makeScanKernel(schemas: ScanSchemas, op: BinaryOp['operation'], identity: number) {
  const { elementType, scanLayout, threadSums, groupSums } = schemas;
  const load = makeLoad(schemas, identity);

  return tgpu.computeFn({ workgroupSize: [WORKGROUP_SIZE], in: dispatchIn })(
    ({ lid, wid, numWorkgroups }) => {
      const workgroupId = flatWorkgroupIndex(wid, numWorkgroups);
      const localIdx = lid.x;
      const tileBase = workgroupId * BLOCK_SIZE;

      const partialSums = d.arrayOf(elementType, ELEMENTS_PER_THREAD)();
      let sum = elementType(identity);
      for (const i of tgpu.unroll(std.range(ELEMENTS_PER_THREAD))) {
        partialSums[i] = sum;
        sum = op(sum, load(tileBase + localIdx * ELEMENTS_PER_THREAD + i));
      }
      threadSums.$[localIdx] = sum;
      std.workgroupBarrier();

      const group = d.u32(localIdx / GROUP_SIZE);
      let beforeInGroup = elementType(identity);
      for (let i = group * GROUP_SIZE; i < localIdx; i++) {
        beforeInGroup = op(beforeInGroup, threadSums.$[i] as number);
      }
      if (localIdx % GROUP_SIZE === GROUP_SIZE - 1) {
        groupSums.$[group] = op(beforeInGroup, sum);
      }
      std.workgroupBarrier();

      let before = elementType(identity);
      if (workgroupId < scanLayout.$.sums.length) {
        before = scanLayout.$.sums[workgroupId] as number;
      }
      for (let g = d.u32(0); g < group; g++) {
        before = op(before, groupSums.$[g] as number);
      }
      before = op(before, beforeInGroup);

      for (const i of tgpu.unroll(std.range(ELEMENTS_PER_THREAD))) {
        const idx = tileBase + localIdx * ELEMENTS_PER_THREAD + i;
        if (idx < scanLayout.$.input.length) {
          scanLayout.$.input[idx] = op(before, partialSums[i] as number);
        }
      }
    },
  );
}
