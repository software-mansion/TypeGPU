import { getResolutionCtx, inCodegenMode, provideSlotScope } from '../../execMode.ts';
import { readAtComptime } from '../comptimeAccess.ts';
import { getName, setName } from '../../shared/meta.ts';
import type { GPUValueOf } from '../../shared/repr.ts';
import { $gpuValueOf, $internal, $soul } from '../../shared/symbols.ts';
import { getGpuValueRecursively } from '../valueProxyUtils.ts';
import type { TgpuSlot, TgpuSlotSoul } from './slotTypes.ts';

// ----------
// Public API
// ----------

/*#__NO_SIDE_EFFECTS__*/
export function slot<T>(defaultValue?: T): TgpuSlot<T> {
  return new TgpuSlotImpl(defaultValue);
}

// --------------
// Implementation
// --------------

class TgpuSlotImpl<T> implements TgpuSlot<T> {
  readonly [$internal] = true;
  readonly [$soul]: TgpuSlotSoul<T>;
  readonly resourceType = 'slot';

  constructor(defaultValue: T | undefined = undefined) {
    this[$soul] = {
      type: 'slot',
      defaultValue,
      label: undefined,
    };
  }

  get defaultValue(): T | undefined {
    return this[$soul].defaultValue;
  }

  $name(label: string) {
    setName(this, label);
    return this;
  }

  areEqual(a: T, b: T): boolean {
    return Object.is(a, b);
  }

  toString(): string {
    return `slot:${getName(this) ?? '<unnamed>'}`;
  }

  get [$gpuValueOf](): GPUValueOf<T> {
    const ctx = getResolutionCtx();
    if (!ctx) {
      throw new Error(`Cannot access tgpu.slot's value outside of resolution.`);
    }

    return getGpuValueRecursively(ctx.unwrap(this));
  }

  get $(): GPUValueOf<T> {
    if (inCodegenMode()) {
      // Generating shader code, where resources held by the slot are referenced instead of read.
      return this[$gpuValueOf];
    }
    // Executing JS, either on the CPU or as part of a resolution (e.g. a lazy or comptime body).
    // Both are comptime, so resources held by the slot are read like any other CPU value, and
    // GPU-only resources throw. To reference such a resource instead, return the slot itself.
    const read = () => provideSlotScope((scope) => scope.getValue<GPUValueOf<T>>(this));
    return getResolutionCtx() ? readAtComptime(this, read) : read();
  }

  set $(_value: GPUValueOf<T>) {
    throw new Error(
      `Cannot assign to '${this.toString()}.$', as slots are read-only. To provide a value for the slot, use '.with(${getName(this) ?? 'slot'}, value)' instead.`,
    );
  }
}
