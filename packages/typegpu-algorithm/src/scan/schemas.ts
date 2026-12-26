import { tgpu, d } from 'typegpu';

export const WORKGROUP_SIZE = 256;
export const ELEMENTS_PER_THREAD = 8;
/** Threads are folded in groups first, then the groups, so a block takes two barriers */
export const GROUP_SIZE = 16;
export const GROUP_COUNT = WORKGROUP_SIZE / GROUP_SIZE;
export const BLOCK_SIZE = WORKGROUP_SIZE * ELEMENTS_PER_THREAD;
const TILE_SLOTS = BLOCK_SIZE + BLOCK_SIZE / 32;

export type ScanElementType = d.F32 | d.U32 | d.I32;

export function makeScanSchemas(elementType: ScanElementType) {
  return {
    elementType,
    scanLayout: tgpu.bindGroupLayout({
      input: { storage: d.arrayOf(elementType), access: 'mutable' },
      sums: { storage: d.arrayOf(elementType), access: 'mutable' },
    }),
    tile: tgpu.workgroupVar(d.arrayOf(elementType, TILE_SLOTS)),
    threadSums: tgpu.workgroupVar(d.arrayOf(elementType, WORKGROUP_SIZE)),
    groupSums: tgpu.workgroupVar(d.arrayOf(elementType, GROUP_COUNT)),
  };
}

export type ScanSchemas = ReturnType<typeof makeScanSchemas>;
