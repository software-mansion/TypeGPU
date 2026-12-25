import type { d, StorageFlag, TgpuBuffer } from 'typegpu';
import type { Sorter } from '../types.ts';

interface BitonicSortOrder {
  /** Custom comparison function. Returns true if first argument should come before second.
   * Default: ascending order (a < b) */
  compare?: ((a: number, b: number) => boolean) | undefined;
}

/** The buffers of a sorter other than the one with keys */
export interface BitonicSorterBuffers<TValue extends d.AnyWgslData = d.AnyWgslData> {
  /**
   * Payload buffer reordered alongside the keys, e.g. indices into another data structure.
   * Must have the same element count as the key buffer.
   */
  values?: (TgpuBuffer<d.WgslArray<TValue>> & StorageFlag) | undefined;
}

export interface BitonicSorterOptions<TValue extends d.AnyWgslData = d.AnyWgslData>
  extends BitonicSortOrder, BitonicSorterBuffers<TValue> {}

/** What a sorter is made for before there are any buffers */
export interface BitonicSorterShape<
  TValue extends d.AnyWgslData = d.AnyWgslData,
> extends BitonicSortOrder {
  /** Type of the payload elements, when there are any */
  values?: TValue | undefined;
}

export interface BitonicSorter extends Sorter {
  /** Size the keys are padded to, a power of two */
  readonly paddedSize: number;
}
