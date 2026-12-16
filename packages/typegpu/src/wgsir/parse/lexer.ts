import * as ir from '../index.ts';

export interface Token {
  text: string;
  pos: number;
  node?: ir.Node;
}

export function fail(source: string, pos: number, expected: string): never {
  const lines = source.slice(0, pos).split(/\r\n|[\n\r\v\f\u0085\u2028\u2029]/);
  throw new SyntaxError(
    'WGSL ' +
      lines.length +
      ':' +
      (Array.from(lines.at(-1) as string).length + 1) +
      ': expected ' +
      expected +
      ', found ' +
      (source[pos] ? JSON.stringify(source[pos]) : 'end of input'),
  );
}

function digit(c: number) {
  return c >= 48 && c <= 57;
}

function hex(c: number) {
  return digit(c) || ((c | 32) >= 97 && (c | 32) <= 102);
}

function lineBreak(c: number) {
  return (c >= 10 && c <= 13) || c === 133 || c === 8232 || c === 8233;
}

function letter(c: number) {
  return ((c | 32) >= 97 && (c | 32) <= 122) || c === 95;
}

// Only leave the ASCII fast path for identifiers containing non-ASCII characters.
function unicode(s: string, i: number, first: boolean) {
  const point = s.codePointAt(i) as number;
  return (first ? /\p{XID_Start}/u : /\p{XID_Continue}/u).test(String.fromCodePoint(point))
    ? point > 65535
      ? 2
      : 1
    : 0;
}

export function identifier(text: string) {
  const c = text.charCodeAt(0);
  return letter(c) || c > 127;
}

// tgpu.declare has no name to insert into the text. A raw function, even
// an unnamed one, has a self hole where the flattener will write its name.
export function anonymous(part: string | ir.Node): part is ir.RawDecl {
  return (
    typeof part === 'object' &&
    part[0] === ir.rawDeclKind &&
    part[2] === undefined &&
    !part[3].includes(part)
  );
}

export function tokenize(input: string | ir.RawParts) {
  const tokens: Token[] = [];
  const holes = new Map<number, ir.Node>();
  const uses = new Set<ir.GlobalDecl>();
  let source = '';
  if (typeof input === 'string') {
    source = input;
  } else {
    for (const part of input) {
      if (typeof part === 'string') {
        source += part;
      } else if (typeof part === 'object' && part[0] === ir.useKind) {
        uses.add(part[1]);
      } else if (anonymous(part)) {
        uses.add(part);
      } else {
        holes.set(source.length, part);
        source += '\0';
      }
    }
  }

  // Pending pairs are (token index, parenthesis/bracket depth). Only commit to
  // a template when we see its end. This also splits >> and >= after a type.
  const pending: number[] = [];
  let depth = 0;
  let i = 0;
  while (i < source.length) {
    const start = i;
    const c = source.charCodeAt(i);
    const n = source.charCodeAt(i + 1);
    if (c === 32 || c === 9 || lineBreak(c) || c === 8206 || c === 8207) {
      i++;
      continue;
    }
    if (c === 47 && n === 47) {
      i += 2;
      while (i < source.length && !lineBreak(source.charCodeAt(i))) i++;
      continue;
    }
    if (c === 47 && n === 42) {
      i += 2;
      let level = 1;
      while (level && i < source.length) {
        const a = source.charCodeAt(i++);
        const b = source.charCodeAt(i);
        if (a === 47 && b === 42) {
          level++;
          i++;
        } else if (a === 42 && b === 47) {
          level--;
          i++;
        }
      }
      if (level) fail(source, i, '*/');
      continue;
    }
    if (c === 0 && holes.has(i)) {
      tokens.push({ text: '$', pos: i, node: holes.get(i) as ir.Node });
      i++;
      continue;
    }
    if (letter(c) || (c > 127 && unicode(source, i, true))) {
      i += c > 127 ? unicode(source, i, true) : 1;
      while (i < source.length) {
        const ch = source.charCodeAt(i);
        const size = letter(ch) || digit(ch) ? 1 : ch > 127 ? unicode(source, i, false) : 0;
        if (!size) break;
        i += size;
      }
    } else if (digit(c) || (c === 46 && digit(n))) {
      const isHex = c === 48 && (n | 32) === 120;
      if (isHex) i += 2;
      const digits = i;
      while (isHex ? hex(source.charCodeAt(i)) : digit(source.charCodeAt(i))) i++;
      const point = i;
      const fraction = source[i] === '.';
      if (fraction) {
        i++;
        while (isHex ? hex(source.charCodeAt(i)) : digit(source.charCodeAt(i))) i++;
      }
      if (i === digits + Number(fraction)) fail(source, i, 'digits');
      const exponent = (source.charCodeAt(i) | 32) === (isHex ? 112 : 101);
      const mantissaEnd = i;
      if (exponent) {
        i++;
        if (source[i] === '-' || source[i] === '+') i++;
        if (!digit(source.charCodeAt(i))) fail(source, i, 'exponent digits');
        while (digit(source.charCodeAt(i))) i++;
      }
      const suffix = source[i];
      let type: ir.TypeNode = fraction || exponent ? ir.abstractFloat : ir.abstractInt;
      const end = i;
      if (!isHex && !fraction && !exponent && c === 48 && point > start + 1) {
        fail(source, start + 1, 'no leading zero');
      }
      if ((!isHex || exponent) && (suffix === 'h' || suffix === 'f')) {
        type = suffix === 'f' ? ir.f32 : ir.f16;
        i++;
      } else if (!fraction && !exponent) {
        if (suffix === 'i' || suffix === 'u') {
          type = suffix === 'i' ? ir.i32 : ir.u32;
          i++;
        }
      }
      let value: number;
      if (isHex && (fraction || exponent)) {
        const mantissa = source.slice(digits, mantissaEnd).replace('.', '');
        const power = exponent ? Number(source.slice(mantissaEnd + 1, end)) : 0;
        // Trim padding before parsing and scale subnormals in two steps.
        // The power alone can underflow even for exact values like 0x8p-1077.
        let length = mantissa.length;
        while (mantissa[length - 1] === '0') length--;
        const shift = power + 4 * (point - digits - length);
        const n = length ? parseInt(mantissa.slice(0, length), 16) : 0;
        value = shift < -1022 ? n * 2 ** (shift + 1022) * 2 ** -1022 : n && n * 2 ** shift;
      } else {
        value = Number(source.slice(start, end));
      }
      if (!Number.isFinite(value)) fail(source, start, 'a finite literal');
      // Preserve wide integers even when Number happens to represent one
      // exactly: its shortest decimal spelling may be a different integer.
      // Long float tokens can also double-round when printed through JS.
      let preserve = type === ir.abstractInt && !Number.isSafeInteger(value);
      if (type !== ir.abstractInt && end - start > 15) {
        // Both decimal and exponential spellings can come from the printer.
        const text = source.slice(start, end);
        preserve = text !== String(value) && text !== value + '.' && text !== value.toExponential();
      }
      const node: ir.LiteralNode = preserve
        ? [ir.literalKind, type, value, source.slice(start, i)]
        : [ir.literalKind, type, value];
      tokens.push({ text: '#', pos: start, node });
      continue;
    } else {
      const ch = source.charAt(i++);
      if (!'(){}[];:,.@+-*/%&|^~!<>='.includes(ch)) fail(source, start, 'a token');
      if (ch === '>' && pending.at(-1) === depth) {
        pending.pop();
        (tokens[pending.pop() as number] as Token).text = '<T';
        tokens.push({ text: 'T>', pos: start });
        continue;
      }
      if (c === n && '<>+-&|'.includes(ch)) {
        i++;
        if ((ch === '<' || ch === '>') && source[i] === '=') i++;
      } else if ((n === 61 && '+-*/%&|^!<>='.includes(ch)) || (ch === '-' && n === 62)) {
        i++;
      }
      if (ch === '(' || ch === '[') depth++;
      if (ch === ')' || ch === ']' || (c === n && (c === 38 || c === 124))) {
        while (pending.length && (pending.at(-1) as number) >= depth) pending.length -= 2;
        if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1);
      }
      if (ch === '<' && i === start + 1 && tokens.length) {
        const prev = (tokens[tokens.length - 1] as Token).text;
        if (identifier(prev) || prev === '$') pending.push(tokens.length, depth);
      }
      if (ch === ';' || ch === '{' || ch === ':' || (ch === '=' && n !== 61)) {
        pending.length = depth = 0;
      }
    }
    tokens.push({ text: source.slice(start, i), pos: start });
  }
  tokens.push({ text: '', pos: i });
  return { source, tokens, uses };
}
