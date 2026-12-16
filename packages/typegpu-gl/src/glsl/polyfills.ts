/**
 * Bodies of helper functions for WGSL builtins that GLSL ES 3.00 doesn't have. Each one is
 * emitted at most once per shader, and only when something calls it. Locals inside of them never
 * clash with user code: a local only shadows globals, and the helpers only call GLSL builtins.
 */

const bytesOf = (value: string) =>
  `uvec4((${value} & 255u), ((${value} >> 8u) & 255u), ((${value} >> 16u) & 255u), ((${value} >> 24u) & 255u))`;

const packBytes = 'return (((bytes.x | (bytes.y << 8u)) | (bytes.z << 16u)) | (bytes.w << 24u));';

const signedBytes =
  'ivec4(int(((bytes.x ^ 128u) - 128u)), int(((bytes.y ^ 128u) - 128u)), int(((bytes.z ^ 128u) - 128u)), int(((bytes.w ^ 128u) - 128u)))';

const truncatedBytes = (value: string) =>
  `uvec4(uint((${value}.x & 255)), uint((${value}.y & 255)), uint((${value}.z & 255)), uint((${value}.w & 255)))`;

/** WGSL's `pack4x8*` and `unpack4x8*` (and the 4xI8/4xU8 ones), `[returnType, paramType, body]` */
export const packing: Record<string, readonly [string, string, string]> = {
  // WGSL rounds with floor(x + 0.5), GLSL's round leaves ties up to the implementation
  pack4x8unorm: [
    'uint',
    'vec4',
    `uvec4 bytes = uvec4(floor(((clamp(value, vec4(0), vec4(1)) * 255.0) + 0.5)));\n  ${packBytes}`,
  ],
  pack4x8snorm: [
    'uint',
    'vec4',
    `ivec4 quantized = ivec4(floor(((clamp(value, vec4(-1), vec4(1)) * 127.0) + 0.5)));\n  uvec4 bytes = ${truncatedBytes('quantized')};\n  ${packBytes}`,
  ],
  pack4xI8: ['uint', 'ivec4', `uvec4 bytes = ${truncatedBytes('value')};\n  ${packBytes}`],
  pack4xU8: [
    'uint',
    'uvec4',
    `uvec4 bytes = uvec4((value.x & 255u), (value.y & 255u), (value.z & 255u), (value.w & 255u));\n  ${packBytes}`,
  ],
  pack4xI8Clamp: [
    'uint',
    'ivec4',
    `ivec4 clamped = clamp(value, ivec4(-128), ivec4(127));\n  uvec4 bytes = ${truncatedBytes('clamped')};\n  ${packBytes}`,
  ],
  pack4xU8Clamp: ['uint', 'uvec4', `uvec4 bytes = min(value, uvec4(255));\n  ${packBytes}`],
  unpack4x8unorm: [
    'vec4',
    'uint',
    `uvec4 bytes = ${bytesOf('value')};\n  return (vec4(bytes) / 255.0);`,
  ],
  unpack4x8snorm: [
    'vec4',
    'uint',
    `uvec4 bytes = ${bytesOf('value')};\n  return max((vec4(${signedBytes}) / 127.0), vec4(-1));`,
  ],
  unpack4xI8: ['ivec4', 'uint', `uvec4 bytes = ${bytesOf('value')};\n  return ${signedBytes};`],
  unpack4xU8: ['uvec4', 'uint', `uvec4 bytes = ${bytesOf('value')};\n  return bytes;`],
};

/**
 * Bit manipulation builtins, written with operators that work component-wise, so the same body
 * serves scalars and vectors. `U` is the unsigned type of the same shape as the argument.
 * The signed variants convert to and from `U` around these.
 */
export function countOneBits(U: string): string {
  // Counting bits in parallel ("SWAR"): pairs, then nibbles, then bytes, then summing the bytes
  return `${U} v = x - ((x >> 1u) & 0x55555555u);
  v = (v & 0x33333333u) + ((v >> 2u) & 0x33333333u);
  v = (v + (v >> 4u)) & 0x0F0F0F0Fu;
  return (v * 0x01010101u) >> 24u;`;
}

export function reverseBits(U: string): string {
  return `${U} v = ((x >> 1u) & 0x55555555u) | ((x & 0x55555555u) << 1u);
  v = ((v >> 2u) & 0x33333333u) | ((v & 0x33333333u) << 2u);
  v = ((v >> 4u) & 0x0F0F0F0Fu) | ((v & 0x0F0F0F0Fu) << 4u);
  v = ((v >> 8u) & 0x00FF00FFu) | ((v & 0x00FF00FFu) << 8u);
  return (v >> 16u) | (v << 16u);`;
}

/** Leading zeros: every bit below the highest set one gets set, and the rest are counted */
export function countLeadingZeros(U: string, popcount: string): string {
  return `${U} v = x | (x >> 1u);
  v = v | (v >> 2u);
  v = v | (v >> 4u);
  v = v | (v >> 8u);
  v = v | (v >> 16u);
  return 32u - ${popcount}(v);`;
}

/** Trailing zeros: the bits below the lowest set one are the ones that `(x & -x) - 1` keeps */
export function countTrailingZeros(popcount: string): string {
  return `return ${popcount}((x & (~x + 1u)) - 1u);`;
}

/**
 * `extractBits(e, offset, count)`, with `offset` and `count` clamped like WGSL does. Shifting the
 * field to the top and back down sign-extends it for signed types, and zero-extends otherwise.
 * A count of 0 is the only case where a shift would be by 32 or more, which GLSL leaves undefined.
 */
export function extractBits(T: string): string {
  return `uint o = min(offset, 32u);
  uint c = min(count, 32u - o);
  if (c == 0u) {
    return ${T}(0);
  }
  return (e << (32u - o - c)) >> (32u - c);`;
}

export function insertBits(T: string): string {
  return `uint o = min(offset, 32u);
  uint c = min(count, 32u - o);
  if (c == 0u) {
    return e;
  }
  ${T} mask = ${T}((0xFFFFFFFFu >> (32u - c)) << o);
  return (e & ~mask) | ((newbits << o) & mask);`;
}

const INT_MIN = '(-2147483647 - 1)';

/** The magnitude of an int as a uint, which is exact for the smallest int too */
const magnitude = (x: string) => `((${x} < 0) ? (uint(-(${x} + 1)) + 1u) : uint(${x}))`;

/**
 * WGSL's integer `/` and `%`, which GLSL ES 3.00 leaves undefined for a zero divisor, and (for
 * `%`) for negative operands. WGSL divides by zero into the dividend (and a remainder of 0), the
 * smallest int divided by -1 is itself, and remainders take the sign of the dividend.
 */
export function integerDivision(op: '/' | '%', T: 'int' | 'uint'): string {
  if (T === 'uint') {
    return op === '/' ? 'return ((b == 0u) ? a : (a / b));' : 'return ((b == 0u) ? 0u : (a % b));';
  }
  const special = op === '/' ? 'a' : '0';
  const result = op === '/' ? '((a < 0) != (b < 0))' : '(a < 0)';
  return `if (((b == 0) || ((a == ${INT_MIN}) && (b == -1)))) {
    return ${special};
  }
  uint m = (${magnitude('a')} ${op} ${magnitude('b')});
  return (${result} ? -int(m) : int(m));`;
}
