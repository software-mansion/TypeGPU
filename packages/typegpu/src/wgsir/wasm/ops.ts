import * as ir from '../index.ts';
import { type Code, choose, f, i, required } from './binary.ts';
import { type Scalar, columns, rows, floating } from './layout.ts';

export const constant = (type: Scalar, value: number) => (floating(type) ? f(value) : i(value));
const add = (a: Code, b: Code) => [...a, ...b, 0x92];
const sub = (a: Code, b: Code) => [...a, ...b, 0x93];
const mul = (a: Code, b: Code) => [...a, ...b, 0x94];
const div = (a: Code, b: Code) => [...a, ...b, 0x95];
const sqrt = (a: Code) => [...a, 0x91];
const not = (a: Code) => [...a, 0x45];
export const at = (lanes: Code[], n: number) => required(lanes[lanes.length === 1 ? 0 : n]);

export function convert(x: Code, from: Scalar, to: Scalar): Code {
  if (to === ir.bool) return floating(from) ? [...x, ...f(0), 0x5c] : not(not(x));
  if (floating(from) === floating(to)) return x;
  if (floating(to)) return [...x, from === ir.i32 ? 0xb2 : 0xb3];
  // Non-trapping truncation, including infinities and out-of-range values.
  return [...x, 0xfc, to === ir.u32 ? 1 : 0];
}

export function unary(op: ir.UnaryOperator, t: Scalar, x: Code): Code {
  if (op === '!') return not(x);
  if (op === '~') return [...x, ...i(-1), 0x73];
  return floating(t) ? [...x, 0x8c] : [...i(0), ...x, 0x6b];
}

export function binary(op: ir.BinaryOperator, t: Scalar, x: Code, y: Code): Code {
  if (floating(t)) {
    if (op === '%') return sub(x, mul(y, [...div(x, y), 0x8f]));
    const opcode = (
      {
        '+': 0x92,
        '-': 0x93,
        '*': 0x94,
        '/': 0x95,
        '==': 0x5b,
        '!=': 0x5c,
        '<': 0x5d,
        '>': 0x5e,
        '<=': 0x5f,
        '>=': 0x60,
      } as Record<string, number>
    )[op];
    if (opcode === undefined) throw new Error(`Invalid floating-point operator ${op}`);
    return [...x, ...y, opcode];
  }
  const unsigned = Number(t === ir.u32);
  if (op === '/' || op === '%') {
    // Dividing by 1 gives the specified dividend (or zero remainder) in
    // both exceptional cases. A select *after* the division would still trap.
    let bad = not(y);
    if (!unsigned && op === '/') {
      bad = [...bad, ...x, ...i(-2147483648), 0x46, ...y, ...i(-1), 0x46, 0x71, 0x72];
    }
    return [...x, ...choose(bad, i(1), y), (op === '/' ? 0x6d : 0x6f) + unsigned];
  }
  const opcode = {
    '+': 0x6a,
    '-': 0x6b,
    '*': 0x6c,
    '==': 0x46,
    '!=': 0x47,
    '<': 0x48 + unsigned,
    '>': 0x4a + unsigned,
    '<=': 0x4c + unsigned,
    '>=': 0x4e + unsigned,
    '&': 0x71,
    '|': 0x72,
    '^': 0x73,
    '<<': 0x74,
    '>>': 0x75 + unsigned,
    '&&': 0x71,
    '||': 0x72,
  }[op];
  return [...x, ...y, opcode];
}

export function product(a: ir.TypeNode, b: ir.TypeNode, x: Code[], y: Code[]): Code[] {
  // A vector on the left is a row, one on the right is a column.
  const r = ir.isMatrixType(a) ? rows(a) : 1;
  const c = ir.isMatrixType(b) ? columns(b) : 1;
  const k = x.length / r;
  return Array.from({ length: r * c }, (_, j) => {
    const row = j % r;
    const column = Math.floor(j / r);
    return Array.from({ length: k }, (_, n) =>
      mul(at(x, n * r + row), at(y, column * k + n)),
    ).reduce(add);
  });
}

function determinant(m: Code[]): Code {
  const size = Math.sqrt(m.length);
  if (size === 1) return at(m, 0);
  // Expand across the first column. WGSL stops at 4x4.
  return m
    .slice(0, size)
    .map((a, row) => mul(a, determinant(m.slice(size).filter((_, j) => j % size !== row))))
    .reduce((total, x, j) => (j % 2 ? sub(total, x) : add(total, x)));
}

function minMax(min: boolean, t: Scalar, a: Code, b: Code): Code {
  if (floating(t)) return [...a, ...b, min ? 0x96 : 0x97];
  return choose(binary(min ? '<' : '>', t, a, b), a, b);
}

const saturate = (x: Code) => [...x, ...f(0), 0x97, ...f(1), 0x96];
const dot = (a: Code[], b: Code[], t: Scalar = ir.f32) =>
  a.map((v, j) => binary('*', t, v, at(b, j))).reduce((x, y) => binary('+', t, x, y));

export interface Ops {
  temp(t: Scalar, value: Code): Code;
  math(name: string, args: Code[]): Code;
  half(pack: boolean, x: Code): Code;
}

function bits(ctx: Ops, name: string, t: Scalar, x: Code, args: Code[][], j: number): Code {
  if (name === 'reverseBits') {
    let v = x;
    for (const [shift, mask] of [
      [1, 0x55555555],
      [2, 0x33333333],
      [4, 0x0f0f0f0f],
      [8, 0x00ff00ff],
      [16, 65535],
    ] as const) {
      v = ctx.temp(t, [
        ...v,
        ...i(mask),
        0x71,
        ...i(shift),
        0x74,
        ...v,
        ...i(shift),
        0x76,
        ...i(mask),
        0x71,
        0x72,
      ]);
    }
    return v;
  }
  const insert = name === 'insertBits';
  const o = ctx.temp(ir.u32, minMax(true, ir.u32, required(args[insert ? 2 : 1]?.[0]), i(32)));
  const count = ctx.temp(
    ir.u32,
    minMax(true, ir.u32, required(args[insert ? 3 : 2]?.[0]), [...i(32), ...o, 0x6b]),
  );
  // Shifts wrap modulo 32. Handle the empty range explicitly.
  const right = [...i(32), ...count, 0x6b];
  if (!insert) {
    return choose(
      count,
      [...x, ...o, 0x76, ...right, 0x74, ...right, t === ir.i32 ? 0x75 : 0x76],
      i(0),
    );
  }
  const mask = ctx.temp(t, choose(count, [...i(-1), ...right, 0x76, ...o, 0x74], i(0)));
  const replacement = at(required(args[1]), j);
  return [...x, ...mask, ...i(-1), 0x73, 0x71, ...replacement, ...o, 0x74, ...mask, 0x71, 0x72];
}

function bitcast(ctx: Ops, a: Code[], from: Scalar, to: Scalar): Code[] {
  if (from === to) return a;
  const words: Code[] = [];
  if (from === ir.f16) {
    for (let j = 0; j < a.length; j += 2) {
      words.push([
        ...ctx.half(true, at(a, j)),
        ...ctx.half(true, at(a, j + 1)),
        ...i(16),
        0x74,
        0x72,
      ]);
    }
  } else {
    for (const x of a) words.push(from === ir.f32 ? [...x, 0xbc] : x);
  }
  if (to === ir.f16)
    return words.flatMap((word) => {
      const v = ctx.temp(ir.u32, word);
      return [ctx.half(false, v), ctx.half(false, [...v, ...i(16), 0x76])];
    });
  return words.map((x) => (to === ir.f32 ? [...x, 0xbe] : x));
}

// Scale subnormals first so their leading one reaches the implicit bit.
// The mantissa of the result has exponent -1, with the original sign.
function frexp(ctx: Ops, values: Code[]): Code[] {
  const exponents: Code[] = [];
  const fractions = values.map((x) => {
    const tiny = ctx.temp(ir.bool, [...x, 0x8b, ...f(2 ** -126), 0x5d]);
    const word = ctx.temp(ir.u32, [...choose(tiny, mul(x, f(2 ** 24)), x), 0xbc]);
    const exponent = [
      ...word,
      ...i(23),
      0x76,
      ...i(255),
      0x71,
      ...choose(tiny, i(150), i(126)),
      0x6b,
    ];
    const fraction = [...word, ...i(0x807fffff), 0x71, ...i(0x3f000000), 0x72, 0xbe];
    // Preserve zero and non-finite inputs with exponent zero on both CPU targets.
    const split = ctx.temp(ir.bool, [...x, ...f(0), 0x5c, ...x, 0x8b, ...f(Infinity), 0x5d, 0x71]);
    exponents.push(choose(split, exponent, i(0)));
    return choose(split, fraction, x);
  });
  return [...fractions, ...exponents];
}

function ldexp(x: Code, exponent: Code) {
  // Construct a power of two in f64 so even extreme f32 inputs round once.
  const e = minMax(true, ir.i32, i(512), minMax(false, ir.i32, i(-512), exponent));
  const scale = [...e, ...i(1023), 0x6a, 0xad, 0x42, 52, 0x86, 0xbf];
  return [...x, 0xbb, ...scale, 0xa2, 0xb6];
}

function bytes(x: Code, signed: boolean) {
  return [0, 8, 16, 24].map((shift) => [
    ...x,
    ...i(24 - shift),
    0x74,
    ...i(24),
    signed ? 0x75 : 0x76,
  ]);
}

export function builtin(
  ctx: Ops,
  node: ir.BuiltinCallNode,
  args: Code[][],
  t: Scalar,
  out: Scalar,
): Code[] {
  const [, , name, operands] = node;
  const [a, b = [], c = []] = args;
  if (!a) throw new Error(`Builtin '${name}' is not available on the CPU`);
  const ft = (x: Code) => ctx.temp(ir.f32, x);
  const length = (v: Code[]) => (v.length === 1 ? [...at(v, 0), 0x8b] : sqrt(dot(v, v)));
  switch (name) {
    case 'modf': {
      const whole = a.map((x) => ft([...x, 0x8f]));
      return [...a.map((x, j) => sub(x, at(whole, j))), ...whole];
    }
    case 'frexp':
      return frexp(ctx, a);
    case 'dot4I8Packed':
    case 'dot4U8Packed': {
      const signed = name === 'dot4I8Packed';
      return [dot(bytes(at(a, 0), signed), bytes(at(b, 0), signed), ir.i32)];
    }
    case 'bitcast':
      return bitcast(ctx, a, t, out);
    case 'all':
    case 'any':
      return [a.reduce((x, y) => [...x, ...y, name === 'all' ? 0x71 : 0x72])];
    case 'dot':
      return [dot(a, b, t)];
    case 'cross':
      return a.map((_, j) => {
        const p = (j + 1) % 3,
          q = (j + 2) % 3;
        return sub(mul(at(a, p), at(b, q)), mul(at(a, q), at(b, p)));
      });
    case 'length':
      return [length(a)];
    case 'distance': {
      const d = a.map((x, j) => ft(sub(x, at(b, j))));
      return [length(d)];
    }
    case 'normalize': {
      const length = ft(sqrt(dot(a, a)));
      return a.map((x) => div(x, length));
    }
    case 'reflect': {
      const k = ft(mul(f(2), dot(a, b)));
      return a.map((x, j) => sub(x, mul(k, at(b, j))));
    }
    case 'refract': {
      const eta = at(c, 0);
      const d = ft(dot(a, b));
      const k = ft(sub(f(1), mul(mul(eta, eta), sub(f(1), mul(d, d)))));
      const scale = ft(add(mul(eta, d), sqrt(k)));
      return a.map((x, j) =>
        choose([...k, ...f(0), 0x5d], f(0), sub(mul(eta, x), mul(scale, at(b, j)))),
      );
    }
    case 'faceForward': {
      const keep = ctx.temp(ir.bool, [...dot(b, c), ...f(0), 0x5d]);
      return a.map((x) => choose(keep, x, [...x, 0x8c]));
    }
    case 'transpose': {
      const m = required(operands[0])[1] as ir.MatrixTypeNode;
      return a.map((_, j) => at(a, (j % columns(m)) * rows(m) + Math.floor(j / columns(m))));
    }
    case 'determinant':
      return [determinant(a)];
  }
  return a.map((x, j) => {
    const y = b.length ? at(b, j) : [];
    const z = c.length ? at(c, j) : [];
    const zero = constant(t, 0);
    switch (name) {
      case 'ldexp':
        return ldexp(x, y);
      case 'abs':
        return floating(t)
          ? [...x, 0x8b]
          : t === ir.u32
            ? x
            : choose(binary('<', t, x, zero), unary('-', t, x), x);
      case 'ceil':
        return [...x, 0x8d];
      case 'floor':
        return [...x, 0x8e];
      case 'trunc':
        return [...x, 0x8f];
      case 'round':
        return [...x, 0x90];
      case 'sqrt':
        return sqrt(x);
      case 'inverseSqrt':
        return div(f(1), sqrt(x));
      case 'copysign':
        return [...x, ...y, 0x98];
      case 'countLeadingZeros':
        return [...x, 0x67];
      case 'countTrailingZeros':
        return [...x, 0x68];
      case 'countOneBits':
        return [...x, 0x69];
      case 'firstTrailingBit':
        return choose(x, [...x, 0x68], i(-1));
      case 'firstLeadingBit': {
        const v = t === ir.i32 ? [...x, ...x, ...i(31), 0x75, 0x73] : x;
        return [...i(31), ...v, 0x67, 0x6b];
      }
      case 'reverseBits':
      case 'extractBits':
      case 'insertBits':
        return bits(ctx, name, t, x, args, j);
      case 'min':
      case 'max':
        return minMax(name === 'min', t, x, y);
      case 'clamp':
        return minMax(true, t, minMax(false, t, x, y), z);
      case 'saturate':
        return saturate(x);
      case 'mix':
        return add(mul(x, sub(f(1), z)), mul(y, z));
      case 'step':
        return choose([...x, ...y, 0x5f], f(1), f(0));
      case 'smoothstep': {
        const p = ft(saturate(div(sub(z, x), sub(y, x))));
        return mul(mul(p, p), sub(f(3), mul(f(2), p)));
      }
      case 'fract':
        return sub(x, [...x, 0x8e]);
      case 'sign':
        return convert([...binary('>', t, x, zero), ...binary('<', t, x, zero), 0x6b], ir.i32, t);
      case 'select':
        return choose(z, y, x);
      case 'degrees':
        return mul(x, f(180 / Math.PI));
      case 'radians':
        return mul(x, f(Math.PI / 180));
      case 'fma':
        return add(mul(x, y), z);
      case 'quantizeToF16':
        return ctx.half(false, ctx.half(true, x));
      case 'exp2':
        return ctx.math('pow', [f(2), x]);
      case 'atan2':
      case 'pow':
        return ctx.math(name, [x, y]);
      case 'acos':
      case 'acosh':
      case 'asin':
      case 'asinh':
      case 'atan':
      case 'atanh':
      case 'cos':
      case 'cosh':
      case 'exp':
      case 'log':
      case 'log2':
      case 'sin':
      case 'sinh':
      case 'tan':
      case 'tanh':
        return ctx.math(name, [x]);
      default:
        throw new Error(`Builtin '${name}' is not available on the CPU`);
    }
  });
}
