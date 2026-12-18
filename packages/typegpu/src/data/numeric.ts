import { DEV } from '../shared/env.ts';
import { roundToF16 } from './halfBits.ts';
export { fromHalfBits, toHalfBits } from './halfBits.ts';
import * as wgsir from '../wgsir/index.ts';
import { $internal } from '../shared/symbols.ts';
import {
  type AbstractFloat,
  type AbstractInt,
  type BaseData,
  type Bool,
  type F16,
  type F32,
  type I32,
  type U16,
  type U32,
} from './wgslTypes.ts';
import { callableSchema } from '../core/function/createCallableSchema.ts';
import { FiniteMathAssumptionError } from '../errors.ts';

const boolCast = /* @__PURE__ */ callableSchema({
  name: 'bool',
  schema: () => bool,
  normalImpl(v: number | boolean = false) {
    if (typeof v === 'boolean') {
      return v;
    }

    if (typeof v === 'number') {
      if (!Number.isFinite(v)) {
        throw new FiniteMathAssumptionError(v, bool);
      }
      return Boolean(v);
    }

    throw new Error(
      DEV
        ? `Invalid argument type for 'd.bool'. Got '${typeof v}', expected number or boolean`
        : "Invalid argument type for 'd.bool'.",
    );
  },
});

/**
 * A schema that represents a boolean value. (equivalent to `bool` in WGSL)
 *
 * Can also be called to cast a value to a bool in accordance with WGSL casting rules.
 *
 * @example
 * const value = bool(); // false
 * @example
 * const value = bool(0); // false
 * @example
 * const value = bool(-0); // false
 * @example
 * const value = bool(21.37); // true
 */
export const bool: Bool = Object.assign(boolCast, {
  [$internal]: {},
  '~wgsir': wgsir.bool,
  type: 'bool',
}) as unknown as Bool;

const u32Cast = /* @__PURE__ */ callableSchema({
  name: 'u32',
  schema: () => u32,
  normalImpl(v?: number | boolean) {
    if (v === undefined) {
      return 0;
    }
    if (typeof v === 'boolean') {
      return v ? 1 : 0;
    }
    if (!Number.isFinite(v)) {
      throw new FiniteMathAssumptionError(v, u32);
    }
    if (!Number.isInteger(v)) {
      const truncated = Math.trunc(v);
      if (truncated < 0) {
        return 0;
      }
      if (truncated > 0xffffffff) {
        return 0xffffffff;
      }
      return truncated;
    }
    // Integer input: treat as bit reinterpretation (i32 -> u32)
    return (v & 0xffffffff) >>> 0;
  },
});

/**
 * A schema that represents an unsigned 32-bit integer value. (equivalent to `u32` in WGSL)
 *
 * Can also be called to cast a value to an u32 in accordance with WGSL casting rules.
 *
 * @example
 * const value = u32(); // 0
 * @example
 * const value = u32(7); // 7
 * @example
 * const value = u32(3.14); // 3
 * @example
 * const value = u32(-1); // 4294967295
 * @example
 * const value = u32(-3.1); // 0
 */
export const u32: U32 = Object.assign(u32Cast, {
  [$internal]: {},
  '~wgsir': wgsir.u32,
  type: 'u32',
}) as unknown as U32;

const i32Cast = /* @__PURE__ */ callableSchema({
  name: 'i32',
  schema: () => i32,
  normalImpl(v?: number | boolean) {
    if (v === undefined) {
      return 0;
    }
    if (typeof v === 'boolean') {
      return v ? 1 : 0;
    }
    if (!Number.isFinite(v)) {
      throw new FiniteMathAssumptionError(v, i32);
    }
    return v | 0;
  },
});

export const u16: U16 = {
  [$internal]: {},
  type: 'u16',
} as U16;

/**
 * A schema that represents a signed 32-bit integer value. (equivalent to `i32` in WGSL)
 *
 * Can also be called to cast a value to an i32 in accordance with WGSL casting rules.
 *
 * @example
 * const value = i32(); // 0
 * @example
 * const value = i32(3.14); // 3
 * @example
 * const value = i32(-3.9); // -3
 * @example
 * const value = i32(10000000000) // 1410065408
 */
export const i32: I32 = Object.assign(i32Cast, {
  [$internal]: {},
  '~wgsir': wgsir.i32,
  type: 'i32',
}) as unknown as I32;

const f32Cast = /* @__PURE__ */ callableSchema({
  name: 'f32',
  schema: () => f32,
  normalImpl(v?: number | boolean) {
    if (v === undefined) {
      return 0;
    }
    if (typeof v === 'boolean') {
      return v ? 1 : 0;
    }
    if (!Number.isFinite(v)) {
      throw new FiniteMathAssumptionError(v, f32);
    }
    return Math.fround(v);
  },
});

/**
 * A schema that represents a 32-bit float value. (equivalent to `f32` in WGSL)
 *
 * Can also be called to cast a value to an f32.
 *
 * @example
 * const value = f32(); // 0
 * @example
 * const value = f32(1.23); // 1.23
 * @example
 * const value = f32(true); // 1
 */
export const f32: F32 = Object.assign(f32Cast, {
  [$internal]: {},
  '~wgsir': wgsir.f32,
  type: 'f32',
}) as unknown as F32;

// TODO: make usage of f16() in GPU mode check for feature availability and throw if not available
const f16Cast = /* @__PURE__ */ callableSchema({
  name: 'f16',
  schema: () => f16,
  normalImpl(v?: number | boolean) {
    if (v === undefined) {
      return 0;
    }
    if (typeof v === 'boolean') {
      return v ? 1 : 0;
    }
    if (!Number.isFinite(v)) {
      throw new FiniteMathAssumptionError(v, f16);
    }
    return roundToF16(v);
  },
});

/**
 * A schema that represents a 16-bit float value. (equivalent to `f16` in WGSL)
 *
 * Can also be called to cast a value to an f16.
 *
 * @example
 * const value = f16(); // 0
 * @example
 * const value = f32(1.23); // 1.23
 * @example
 * const value = f16(true); // 1
 * @example
 * const value = f16(21877.5); // 21872
 */
export const f16: F16 = Object.assign(f16Cast, {
  [$internal]: {},
  '~wgsir': wgsir.f16,
  type: 'f16',
}) as unknown as F16;

export const abstractInt = {
  [$internal]: {},
  '~wgsir': wgsir.abstractInt,
  type: 'abstractInt',
  toString() {
    return 'abstractInt';
  },
  concretized: i32,
} as unknown as AbstractInt;

export const abstractFloat = {
  [$internal]: {},
  '~wgsir': wgsir.abstractFloat,
  type: 'abstractFloat',
  toString() {
    return 'abstractFloat';
  },
  concretized: f32,
} as unknown as AbstractFloat;

/** The schema WGSL's concretization turns an abstract schema into. */
export function concretize<T extends BaseData>(type: T): T | F32 | I32 {
  if (type.type === 'abstractFloat') {
    return f32;
  }
  if (type.type === 'abstractInt') {
    return i32;
  }
  return type;
}
