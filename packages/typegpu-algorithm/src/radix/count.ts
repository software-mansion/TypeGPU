import { tgpu, d, std } from 'typegpu';
import { dispatchIn, flatWorkgroupIndex } from '../dispatch.ts';
import {
  histLayout,
  KEYS_PER_THREAD,
  type RadixSchemas,
  shiftLayout,
  TILE_SIZE,
  TILE_THREADS,
  wgHist,
} from './schemas.ts';

interface CountOptions {
  elementCount: number;
  numTiles: number;
  subgroups?: boolean;
}

export function makeCountKernel(
  schemas: RadixSchemas,
  { elementCount, numTiles, subgroups = true }: CountOptions,
) {
  const { ioLayout, digitFn } = schemas;
  const needsBoundsCheck = elementCount % TILE_SIZE !== 0;
  const lastIndex = elementCount - 1;

  return tgpu.computeFn({ workgroupSize: [TILE_THREADS], in: dispatchIn })(
    ({ lid, wid, numWorkgroups }) => {
      const localIdx = lid.x;
      const tileId = flatWorkgroupIndex(wid, numWorkgroups);
      if (tileId >= numTiles) {
        return;
      }

      const tileBase = tileId * TILE_SIZE;
      const shift = shiftLayout.$.shift;

      for (const k of tgpu.unroll(std.range(KEYS_PER_THREAD))) {
        const globalIdx = tileBase + k * TILE_THREADS + localIdx;
        const loadIdx = needsBoundsCheck ? std.min(globalIdx, lastIndex) : globalIdx;
        const digit = digitFn(ioLayout.$.src[loadIdx] as number, shift);

        let count = std.select(d.u32(0), 1, needsBoundsCheck ? globalIdx < elementCount : true);
        if (subgroups && std.extensionEnabled('subgroups')) {
          // Digits of high key bytes are often all equal, one atomic then replaces contended ones
          const allEqual = std.subgroupAll(digit === std.subgroupBroadcastFirst(digit));
          const merged = std.select(d.u32(0), std.subgroupAdd(count), std.subgroupElect());
          count = std.select(count, merged, allEqual);
        }
        if (count > 0) {
          std.atomicAdd(wgHist.$[digit] as d.atomicU32, count);
        }
      }
      std.workgroupBarrier();

      histLayout.$.hist[localIdx * numTiles + tileId] = std.atomicLoad(
        wgHist.$[localIdx] as d.atomicU32,
      );
    },
  );
}
