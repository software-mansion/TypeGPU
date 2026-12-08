import { ComptimeResourceAccessError, MissingSlotValueError } from '../../errors.ts';
import { $gpuValueOf } from '../../shared/symbols.ts';
import { isLazy, isSlot, type SlotValuePair, type TgpuSlot } from './slotTypes.ts';

export type SlotToValueMap = Map<TgpuSlot<unknown>, unknown>;

/**
 * The result of computing an item, along with the slot values it was computed with.
 */
export type SlotKeyedInstance<T> = { slotToValueMap: SlotToValueMap; result: T };

/**
 * Every instance of an item, one per combination of slot values it was computed with.
 */
export type InstanceMap<TKey extends object, T> = WeakMap<TKey, SlotKeyedInstance<T>[]>;

type ItemLayer = {
  type: 'item';
  usedSlots: Set<TgpuSlot<unknown>>;
};

type SlotBindingLayer = {
  type: 'slotBinding';
  bindingMap: WeakMap<TgpuSlot<unknown>, unknown>;
};

/**
 * Tracks slot bindings, and keeps instances of items (e.g. resolved items, lazy values) keyed by the slot values
 * they depend on. Used both during resolution, and when executing TypeGPU functions on the CPU.
 */
export class SlotScope {
  readonly #stack: (ItemLayer | SlotBindingLayer)[] = [];
  #itemDepth = 0;

  get itemDepth(): number {
    return this.#itemDepth;
  }

  #lookupSlot<T>(slot: TgpuSlot<T>): T | undefined {
    for (let i = this.#stack.length - 1; i >= 0; --i) {
      const layer = this.#stack[i] as ItemLayer | SlotBindingLayer;
      if (layer.type === 'item') {
        // Binding not available yet, so this layer is dependent on the slot's value.
        layer.usedSlots.add(slot);
      } else {
        const boundValue = layer.bindingMap.get(slot);

        // Binding a slot to `undefined` is the same as not binding it at all
        if (boundValue !== undefined) {
          return boundValue as T;
        }
      }
    }

    return slot.defaultValue;
  }

  /**
   * @throws {MissingSlotValueError}
   */
  readSlot<T>(slot: TgpuSlot<T>): T {
    const value = this.#lookupSlot(slot);

    if (value === undefined) {
      throw new MissingSlotValueError(slot);
    }

    return value;
  }

  withSlots<T>(pairs: SlotValuePair[], callback: () => T): T {
    if (pairs.length === 0) {
      return callback();
    }

    this.#stack.push({ type: 'slotBinding', bindingMap: new WeakMap(pairs) });

    try {
      return callback();
    } finally {
      this.#pop('slotBinding');
    }
  }

  /**
   * Returns an existing instance of `key`, if one was computed with the same
   * values of slots it depends on. Otherwise, computes it and stores it in `instances`.
   */
  getOrInstantiate<TKey extends object, T>(
    instances: InstanceMap<TKey, T>,
    key: TKey,
    compute: () => T,
  ): T {
    // All instances of `key` that exist so far
    const existingInstances = instances.get(key) ?? [];

    this.#stack.push({ type: 'item', usedSlots: new Set() });
    this.#itemDepth++;

    try {
      for (const instance of existingInstances) {
        const slotValuePairs = [...instance.slotToValueMap.entries()];

        if (
          slotValuePairs.every(([slot, expectedValue]) =>
            slot.areEqual(this.#lookupSlot(slot), expectedValue),
          )
        ) {
          return instance.result;
        }
      }

      // If we got here, no instance matches the current slot values
      const result = compute();

      // We know which slots the item used while computing
      const slotToValueMap: SlotToValueMap = new Map();
      for (const usedSlot of (this.#stack[this.#stack.length - 1] as ItemLayer).usedSlots) {
        slotToValueMap.set(usedSlot, this.#lookupSlot(usedSlot));
      }

      // Not reusing `existingInstances`, as `compute()` could have added instances of `key`
      // with different slot values (e.g. a lazy reading `self.with(slot, value).$`).
      const keyInstances = instances.get(key) ?? [];
      keyInstances.push({ slotToValueMap, result });
      instances.set(key, keyInstances);
      return result;
    } finally {
      this.#itemDepth--;
      this.#pop('item');
    }
  }

  /**
   * Reads slots, and dereferences resources (constants, accessors, lazy values, ...)
   * to the values they represent. Used when executing on the CPU.
   *
   * @param comptimeHolder The slot or accessor being read, if read by JS executed as part of
   *   a resolution (e.g. a lazy or comptime body). Used to point out that GPU resources should be
   *   referenced, not read.
   */
  getValue<T>(value: unknown, comptimeHolder?: object): T {
    let unwrapped = value;

    while (true) {
      if (isSlot(unwrapped)) {
        unwrapped = this.readSlot(unwrapped);
      } else if (isDereferenceable(unwrapped)) {
        unwrapped = comptimeHolder ? derefAtComptime(unwrapped, comptimeHolder) : unwrapped.$;
      } else {
        break;
      }
    }

    return unwrapped as T;
  }

  #pop(type: (ItemLayer | SlotBindingLayer)['type']) {
    const layer = this.#stack[this.#stack.length - 1];
    if (!layer || layer.type !== type) {
      throw new Error(`Internal error, expected a ${type} layer to be on top.`);
    }
    this.#stack.pop();
  }
}

function isDereferenceable(value: unknown): value is { $: unknown } {
  return (
    (typeof value === 'object' || typeof value === 'function') &&
    value !== null &&
    $gpuValueOf in value &&
    '$' in value
  );
}

function derefAtComptime(value: { $: unknown }, holder: object): unknown {
  if (isLazy(value)) {
    // Lazy values are computed at comptime, so errors thrown while computing them are their own
    return value.$;
  }

  try {
    return value.$;
  } catch (error) {
    if (error instanceof ComptimeResourceAccessError) {
      // Already explained by a nested slot or accessor
      throw error;
    }
    throw new ComptimeResourceAccessError(holder, value, { cause: error });
  }
}
