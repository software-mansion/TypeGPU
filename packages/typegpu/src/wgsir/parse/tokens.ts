import * as ir from '../index.ts';
import { tokenize } from '../tokenize.ts';

export interface Token {
  text: string;
  pos: number;
  ident?: boolean;
  node?: ir.Node;
}

export function fail(source: string, pos: number, expected: string): never {
  const lines = source.slice(0, pos).split(/\r\n|[\n\r\v\f\u0085\u2028\u2029]/);
  const column = Array.from(lines.at(-1) as string).length + 1;
  throw new SyntaxError(
    `WGSL ${lines.length}:${column}: expected ${expected}, found ${source[pos] ? JSON.stringify(source[pos]) : 'end of input'}`,
  );
}

// Round once to the target precision, including at the normal/subnormal boundary.
// A decimal just above an f32 midpoint can round to the midpoint when read as f64.
function binaryFloat(digits: string, power: number, hex: boolean, type: ir.TypeNode) {
  const significant = digits.replace(/^0+/, '');
  if (!significant) return 0;
  const magnitude = power + significant.length * (hex ? 4 : 1);
  if (magnitude > 1030) return Infinity;
  if (magnitude < -1080) return 0;
  const precision = type === ir.f32 ? 24 : type === ir.f16 ? 11 : 53;
  const min = type === ir.f32 ? -149 : type === ir.f16 ? -24 : -1074;
  const base = hex ? 2n : 10n;
  let numerator = BigInt(hex ? '0x' + significant : significant);
  let denominator = 1n;
  if (power < 0) denominator = base ** BigInt(-power);
  else numerator *= base ** BigInt(power);
  let exponent = numerator.toString(2).length - denominator.toString(2).length;
  if (numerator >> BigInt(exponent) < denominator) exponent--;
  const shift = Math.max(min, exponent - precision + 1);
  if (shift < 0) numerator <<= BigInt(-shift);
  else denominator <<= BigInt(shift);
  let n = numerator / denominator;
  const remainder = (numerator % denominator) * 2n;
  if (remainder > denominator || (remainder === denominator && n % 2n)) n++;
  return Number(n) * 2 ** shift;
}

function literal(text: string, source: string, start: number): ir.LiteralNode {
  const hex = /^0x/i.test(text);
  const suffix = text.at(-1);
  const floatSuffix = (!hex || /p/i.test(text)) && (suffix === 'h' || suffix === 'f');
  const body = floatSuffix || suffix === 'i' || suffix === 'u' ? text.slice(0, -1) : text;
  if (!floatSuffix && !(hex ? /[.p]/i : /[.e]/i).test(body)) {
    const t = suffix === 'u' ? ir.u32 : suffix === 'i' ? ir.i32 : ir.abstractInt;
    const value = Number(body);
    if (!Number.isSafeInteger(value)) {
      if (t !== ir.abstractInt || BigInt(body) >= 1n << 63n)
        fail(source, start, 'an in-range integer');
      return [ir.literalKind, t, BigInt(body)];
    }
    if ((t === ir.i32 && value > 0x7fffffff) || (t === ir.u32 && value > 0xffffffff))
      fail(source, start, 'an in-range integer');
    return [ir.literalKind, t, value];
  }
  const t = floatSuffix ? (suffix === 'h' ? ir.f16 : ir.f32) : ir.abstractFloat;
  let value = Number(body);
  if (hex || (floatSuffix && (body.length > 14 || t === ir.f16))) {
    const [digits = '', exponent = '0'] = hex ? body.slice(2).split(/p/i) : body.split(/e/i);
    const point = digits.indexOf('.');
    const places = point === -1 ? 0 : digits.length - point - 1;
    value = binaryFloat(digits.replace('.', ''), Number(exponent) - places * (hex ? 4 : 1), hex, t);
  } else if (t === ir.f32) value = Math.fround(value);
  if (
    !Number.isFinite(value) ||
    (t === ir.f16 && value > 65504) ||
    (t === ir.f32 && value > 3.4028234663852886e38)
  ) {
    fail(source, start, 'a finite, in-range float');
  }
  return [ir.literalKind, t, value];
}

export function tokensOf(input: string | ir.RawParts) {
  const tokens: Token[] = [];
  const holes = new Map<number, ir.Node>();
  let source = '';
  if (typeof input === 'string') source = input;
  else
    for (const part of input) {
      if (typeof part === 'string') source += part;
      else {
        holes.set(source.length, part);
        source += '\0';
      }
    }

  // Delay committing to template lists until a matching '>' at the same
  // parenthesis/bracket depth. Consume one '>' at a time even in '>>='.
  const pending: { depth: number; token: Token }[] = [];
  let depth = 0;
  for (const token of tokenize(source, (start) => fail(source, start, '*/'))) {
    let { text, start } = token;
    if (token.kind === 'number') {
      tokens.push({ text: '#', pos: start, node: literal(text, source, start) });
      continue;
    }
    if (token.kind === 'ident') {
      tokens.push({ text, pos: start, ident: true });
      continue;
    }
    const hole = holes.get(start);
    if (hole !== undefined) {
      tokens.push({ text: '<hole>', pos: start, node: hole });
      continue;
    }
    while (text.startsWith('>') && pending.at(-1)?.depth === depth) {
      const pair = pending.pop();
      if (pair) pair.token.text = '<T';
      tokens.push({ text: 'T>', pos: start++ });
      text = text.slice(1);
    }
    if (!text) continue;
    const next = { text, pos: start };
    if (text === '<' && tokens.at(-1)?.ident) pending.push({ depth, token: next });
    if (text === '(' || text === '[') depth++;
    if (text === ')' || text === ']' || text === '&&' || text === '||') {
      while ((pending.at(-1)?.depth ?? -1) >= depth) pending.pop();
      if (text === ')' || text === ']') depth = Math.max(0, depth - 1);
    }
    if (text === ';' || text === '{' || text === ':' || text === '=') pending.length = depth = 0;
    tokens.push(next);
  }
  tokens.push({ text: '', pos: source.length });
  return { source, tokens };
}
