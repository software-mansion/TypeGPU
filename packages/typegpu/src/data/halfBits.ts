// helpers for floating point conversion
const buf32 = new ArrayBuffer(4);
const f32arr = new Float32Array(buf32);
const u32arr = new Uint32Array(buf32);

/**
 * Convert a JavaScript number (treated as float32) to **binary16** bit pattern.
 * @param x 32-bit floating-point value
 * @returns 16-bit half-precision encoding (stored in a JS number)
 */
export function toHalfBits(x: number): number {
  f32arr[0] = x; // Write value; shared buffer now contains raw bits.
  const bits = u32arr[0] as number; // Read those bits as unsigned int.

  // 1. Extract sign, exponent, and mantissa from the 32‑bit layout.
  const sign = (bits >>> 31) & 0x1; // Bit 31 is the sign.
  let exp = (bits >>> 23) & 0xff; // Bits 30‑23 form the biased exponent.
  const mant = bits & 0x7fffff; // Bits 22‑0 are the significand.

  // 2. Handle special values (NaN, ±∞) before re‑biasing.
  if (exp === 0xff) {
    // Preserve the quiet‑NaN bit if mant≠0; otherwise this is ±∞.
    return (sign << 15) | 0x7c00 | (mant ? 0x0200 : 0);
  }

  // 3. Re‑bias the exponent from 127 → 15 (binary32 → binary16).
  exp = exp - 127 + 15;

  // 4. Underflow: exponent ≤ 0 yields sub‑normals or signed zero.
  if (exp <= 0) {
    // Below the smallest representable subnormal magnitude, round to ±0.
    if (exp < -10) {
      return sign << 15;
    }

    // Produce a sub‑normal: prepend the hidden 1, then round to nearest,
    // ties to even. `shift` is the number of low bits dropped from the
    // 24‑bit significand; the bit just below it is the rounding bit and
    // everything under that forms the sticky bit.
    const full = mant | 0x800000; // 24-bit significand incl. the implicit 1.
    const shift = 14 - exp; // in [14, 24]
    const roundBit = (full >>> (shift - 1)) & 1;
    const sticky = full & ((1 << (shift - 1)) - 1) ? 1 : 0;
    let half = full >>> shift;
    if (roundBit & (sticky | (half & 1))) {
      half += 1; // A carry here promotes to the smallest normal — that's fine,
      // the bit pattern (exp field 1, mant 0) is exactly 2^-14.
    }
    return (sign << 15) | half;
  }

  // 5. Overflow: if the biased exponent is 31 (0x1f) or higher, the number
  //    cannot be represented in half precision, so we return ±∞.
  if (exp >= 0x1f) {
    return (sign << 15) | 0x7c00; // ±∞
  }

  // 6. Normalised number: round mantissa to nearest, ties to even, then pack.
  const roundBit = (mant >>> 12) & 1;
  const sticky = mant & 0xfff ? 1 : 0;
  let half = mant >>> 13;
  if (roundBit & (sticky | (half & 1))) {
    half += 1;
  }
  if (half === 0x400) {
    // The carry propagated out of the 10‑bit mantissa; it overflowed.
    half = 0; // Rounded up to 1.0 × 2^(exp+1).
    ++exp; // Increment exponent (may overflow to ±∞).
    if (exp >= 0x1f) {
      return (sign << 15) | 0x7c00;
    }
  }

  return (sign << 15) | (exp << 10) | half;
}

/**
 * Convert a **binary16** encoded bit pattern back to JavaScript number.
 * @param h 16-bit half-precision bits
 * @returns JavaScript number (64-bit float) with same numerical value
 */
export function fromHalfBits(h: number): number {
  const sign = h & 0x8000 ? -1 : 1; // Sign multiplier (preserves −0).
  const exp = (h >> 10) & 0x1f; // 5‑bit exponent.
  const mant = h & 0x03ff; // 10‑bit significand.

  // 1. Zero and sub‑normals.
  if (exp === 0) {
    // oxlint-disable-next-line oxc/erasing-op -- negative zero exists
    return mant ? sign * mant * 2 ** -24 : sign * 0;
  }

  // 2. Special cases (exp == 31).
  if (exp === 0x1f) {
    return mant ? Number.NaN : sign === 1 ? Number.POSITIVE_INFINITY : Number.NEGATIVE_INFINITY;
  }

  // 3. Normalised numbers.
  return sign * (1 + mant / 1024) * 2 ** (exp - 15);
}

export function roundToF16(x: number): number {
  return fromHalfBits(toHalfBits(x));
}
