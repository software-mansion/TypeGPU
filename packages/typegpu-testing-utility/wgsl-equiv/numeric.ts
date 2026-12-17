// WGSL §3.5, §15.7.6. Keep abstract numbers distinct from their defaults.
// A decimal may convert to either adjacent float. The portable key retains
// the exact rational, the optional nearest-even key models one rounding mode.
export interface Numeric {
  type: string;
  exact: string;
  nearest: string;
}

function floatKey(p: bigint, q: bigint, precision: number, max: number, hex: boolean) {
  if (!p) return '0';
  // Find floor(log2(p/q)), then the spacing in that binade. Subnormals
  // have the same spacing as the smallest normal binade.
  let exp = p.toString(2).length - q.toString(2).length;
  if (p << BigInt(Math.max(-exp, 0)) < q << BigInt(Math.max(exp, 0))) exp--;
  if (exp > max) return;
  let unit = Math.max(exp, 1 - max) - (precision - 1);
  p <<= BigInt(Math.max(0, -unit));
  q <<= BigInt(Math.max(0, unit));
  let n = p / q;
  const rem = p % q;
  const limit = 1n << BigInt(precision);
  if (rem && (hex || (exp === max && n === limit - 1n))) return;
  if (2n * rem > q || (2n * rem === q && n % 2n)) n++;
  if (!n) return '0';
  if (n === limit) {
    n >>= 1n;
    unit++;
  }
  return n + 'p' + unit;
}

export function numeric(text: string): Numeric | undefined {
  if (text.length > 1024) return;
  if (/^(?:0[xX][\da-fA-F]+|0|[1-9]\d*)[iu]?$/.test(text)) {
    const suffix = text.match(/[iu]$/)?.[0];
    const value = BigInt(suffix ? text.slice(0, -1) : text);
    const bits = suffix === 'i' ? 31n : suffix === 'u' ? 32n : 63n;
    if (value >= 1n << bits) return;
    const type = suffix ? suffix + '32' : 'AbstractInt';
    return { type, exact: String(value), nearest: String(value) };
  }

  const hex = /^0[xX]/.test(text);
  const match = hex
    ? /^0[xX]([\da-fA-F]+(?:\.[\da-fA-F]*)?|\.[\da-fA-F]+)(?:[pP]([+-]?\d+)([fh]?))?$/.exec(text)
    : /^((?:\d+\.\d*|\.\d+|0|[1-9]\d*))(?:[eE]([+-]?\d+))?([fh]?)$/.exec(text);
  const sig = match?.[1];
  if (!sig) return;
  const suffix = match[3];
  const digits = sig.replace('.', '');
  // Beyond these limits WGSL permits implementation-chosen truncation.
  if (digits.replace(/^0+|0+$/g, '').length > (hex ? 16 : 20)) return;
  const exponent = Number(match[2] ?? 0) - (sig.split('.')[1]?.length ?? 0) * (hex ? 4 : 1);
  if (Math.abs(exponent) > 4096) return;
  const base = hex ? 2n : 10n;
  const p = BigInt((hex ? '0x' : '') + digits) * base ** BigInt(Math.max(0, exponent));
  const q = base ** BigInt(Math.max(0, -exponent));
  const type = suffix === 'f' ? 'f32' : suffix === 'h' ? 'f16' : 'AbstractFloat';
  const nearest =
    suffix === 'f'
      ? floatKey(p, q, 24, 127, hex)
      : suffix === 'h'
        ? floatKey(p, q, 11, 15, hex)
        : floatKey(p, q, 53, 1023, hex);
  if (nearest === undefined) return;
  let a = p,
    b = q;
  while (b) [a, b] = [b, a % b];
  return { type, exact: p / a + '/' + q / a, nearest };
}
