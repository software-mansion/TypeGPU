import * as ir from '../index.ts';
import { at, format, lanes, layout, type Scalar } from './layout.ts';

export interface Context {
  exact: boolean;
  temp(expr: string): string;
  helpers: Set<string>;
}

export function cast(type: Scalar, value: string, exact: boolean, from?: Scalar): string {
  const float = from === ir.f32 || from === ir.f16 || from === ir.abstractFloat;
  switch (type) {
    case ir.i32:
      return float
        ? `(Math.max(-2147483648, Math.min(2147483647, ${value})) | 0)`
        : `(${value} | 0)`;
    case ir.u32:
      return float ? `(Math.max(0, Math.min(4294967295, ${value})) >>> 0)` : `(${value} >>> 0)`;
    case ir.bool:
      return float ? `(${value} !== 0)` : `!!(${value})`;
    case ir.f16:
      return `Math.f16round(${value})`;
    case ir.f32:
      if (exact) return `Math.fround(${value})`;
  }
  return from === ir.bool ? `+(${value})` : value;
}

function arithmetic(type: Scalar, exact: boolean) {
  const round = (x: string) => cast(type, x, exact);
  const integer = type === ir.i32 || type === ir.u32;
  function op(operator: string, x: string, y: string): string {
    if (operator === '*' && integer) return round(`Math.imul(${x}, ${y})`);
    // Integer coercion also handles INT_MIN / -1 and a zero remainder divisor.
    if (operator === '/' && integer) return round(`(${y} === 0 ? ${x} : ${x} / ${y})`);
    if (operator === '/' && type === ir.abstractInt) return `Math.trunc(${x} / ${y})`;
    if (operator === '%' && !integer && type !== ir.abstractInt) {
      return sub(x, mul(y, `Math.trunc(${op('/', x, y)})`));
    }
    const token = operator === '>>' && type === ir.u32 ? '>>>' : operator;
    return round(`(${x} ${token} ${y})`);
  }
  const add = (a: string, b: string) => op('+', a, b);
  const sub = (a: string, b: string) => op('-', a, b);
  const mul = (a: string, b: string) => op('*', a, b);
  const dot = (a: string[], b: string[]) => a.map((v, i) => mul(v, at(b, i))).reduce(add);
  return { op, add, sub, mul, dot, round };
}

function lane(values: string[], i: number) {
  return at(values, values.length === 1 ? 0 : i);
}

// A concrete operand can force an abstract literal to round before an
// operation. Rounding just the result would get comparisons wrong.
function materialize(values: string[], type: ir.TypeNode, basis: Scalar, exact: boolean) {
  if (ir.getScalarBasis(type) || (basis !== ir.f32 && basis !== ir.f16)) return values;
  return values.map((value) => cast(basis, value, exact));
}

export function binary(
  exact: boolean,
  result: ir.TypeNode,
  operator: string,
  left: ir.TypeNode,
  a: string[],
  right: ir.TypeNode,
  b: string[],
): string[] {
  const type = layout(result);
  const scalar = at(lanes(type));
  const basis = ir.getScalarBasis(left) ?? ir.getScalarBasis(right) ?? scalar;
  a = materialize(a, left, basis, exact);
  b = materialize(b, right, basis, exact);
  const { op, dot } = arithmetic(scalar, exact);
  if (
    operator === '*' &&
    a.length > 1 &&
    b.length > 1 &&
    (ir.isMatrixType(left) || ir.isMatrixType(right))
  ) {
    // Treat a vector on the left as one row, a vector on the right as one column.
    const rows = ir.isMatrixType(left) ? 2 + ((left[0] - ir.mat2x2Kind) % 3) : 1;
    const inner = a.length / rows;
    return Array.from({ length: type.width }, (_, i) => {
      const row = a.filter((_, n) => n % rows === i % rows);
      const start = Math.floor(i / rows) * inner;
      return dot(row, b.slice(start, start + inner));
    });
  }
  return Array.from({ length: type.width }, (_, i) => op(operator, lane(a, i), lane(b, i)));
}

function determinant(a: string[], n: number, math: ReturnType<typeof arithmetic>): string {
  if (n === 1) return at(a);
  // Expand along the first column. At most 4x4.
  return a
    .slice(0, n)
    .map((x, i) => {
      const minor = a.slice(n).filter((_, j) => j % n !== i);
      return math.mul(x, determinant(minor, n - 1, math));
    })
    .reduce((sum, term, i) => (i % 2 ? math.sub : math.add)(sum, term));
}

const helpers = {
  round: `function $round(x) {
  const n = Math.floor(x);
  return x - n === 0.5 && !(n & 1) ? n : Math.round(x);
}`,
  countOneBits: `function $countOneBits(x) {
  x -= (x >>> 1) & 0x55555555;
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  return Math.imul((x + (x >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24;
}`,
  reverseBits: `function $reverseBits(x) {
  let r = 0;
  for (let i = 0; i < 32; ++i, x >>>= 1) r = (r << 1) | (x & 1);
  return r;
}`,
  extractBits: `function $extractBits(x, offset, count, signed) {
  const n = Math.min(count, 32 - offset);
  if (n <= 0) return 0;
  const high = x << (32 - offset - n);
  return signed ? high >> (32 - n) : high >>> (32 - n);
}`,
  insertBits: `function $insertBits(x, bits, offset, count) {
  const n = Math.min(count, 32 - offset);
  if (n <= 0) return x;
  const mask = (0xffffffff >>> (32 - n)) << offset;
  return (x & ~mask) | ((bits << offset) & mask);
}`,
  exponent: `function $exponent(x) {
  if (x === 0 || !Number.isFinite(x)) return 0;
  const e = Math.floor(Math.log2(Math.abs(x)));
  return Math.abs(x) < 2 ** e ? e : e + 1;
}`,
};

function bitcast(ctx: Context, values: string[], from: Scalar, to: Scalar, count: number) {
  function view(type: Scalar) {
    const name = format(
      type === ir.abstractInt ? ir.i32 : type === ir.abstractFloat ? ir.f32 : type,
    );
    ctx.helpers.add('const $bits = new ArrayBuffer(16);');
    ctx.helpers.add(`const $${name} = new ${name}Array($bits);`);
    return `$${name}`;
  }
  const writes = values.map((x, i) => `${view(from)}[${i}] = ${x}`);
  // Complete all reads before the next cast can reuse the same bytes.
  return Array.from({ length: count }, (_, i) =>
    ctx.temp(`(${i === 0 ? writes.join(', ') + ', ' : ''}${view(to)}[${i}])`),
  );
}

function clamp(x: string, low: string | number, high: string | number) {
  return `Math.min(${high}, Math.max(${low}, ${x}))`;
}

function unpackByte(x: string, i: number, bits: number, signed: boolean) {
  return `((${x} << ${32 - bits * (i + 1)}) ${signed ? '>>' : '>>>'} ${32 - bits})`;
}

function packing(ctx: Context, name: string, a: string[]): string[] | undefined {
  const match = /^(un)?pack(4x8[su]norm|2x16[su]norm|2x16float|4x[IU]8(?:Clamp)?)$/.exec(name);
  if (!match) return;
  const unpack = !!match[1];
  if (name.endsWith('float')) {
    return unpack ? bitcast(ctx, a, ir.u32, ir.f16, 2) : bitcast(ctx, a, ir.f16, ir.u32, 1);
  }
  const bits = name.includes('4x') ? 8 : 16;
  const signed = name.includes('snorm') || name.includes('I8');
  const norm = name.endsWith('norm');
  const max = 2 ** (bits - Number(signed)) - 1;
  if (unpack) {
    return Array.from({ length: 32 / bits }, (_, i) => {
      const x = unpackByte(at(a), i, bits, signed);
      return norm ? cast(ir.f32, `Math.max(-1, ${x} / ${max})`, ctx.exact) : x;
    });
  }
  const parts = a.map((x, i) => {
    let v = x;
    if (norm) v = `Math.floor(0.5 + ${max} * ${clamp(x, signed ? -1 : 0, 1)})`;
    else if (name.endsWith('Clamp')) v = clamp(x, signed ? -max - 1 : 0, max);
    return `((${v} & ${2 ** bits - 1}) << ${bits * i})`;
  });
  return [`((${parts.join(' | ')}) >>> 0)`];
}

const mathNames = new Set([
  'abs',
  'acos',
  'acosh',
  'asin',
  'asinh',
  'atan',
  'atanh',
  'atan2',
  'ceil',
  'cos',
  'cosh',
  'exp',
  'floor',
  'log',
  'log2',
  'max',
  'min',
  'pow',
  'sin',
  'sinh',
  'sqrt',
  'tan',
  'tanh',
  'trunc',
]);

export function builtin(ctx: Context, node: ir.BuiltinCallNode, args: string[][]): string[] {
  const [, result, name, operands] = node;
  const output = lanes(layout(result));
  if (!output.length) throw new Error(`${name} is not available on the CPU`);
  const scalar = at(output);
  if (name !== 'bitcast') {
    args = args.map((values, i) => materialize(values, at(operands, i)[1], scalar, ctx.exact));
  }
  const [a = [], b = [], c = []] = args;
  const math = arithmetic(scalar, ctx.exact);
  const { add, sub, mul, dot, round, op } = math;
  const length = (v: string[]) =>
    round(v.length === 1 ? `Math.abs(${v[0]})` : `Math.sqrt(${dot(v, v)})`);
  const packed = packing(ctx, name, a);
  if (packed) return packed;
  function helper(key: keyof typeof helpers, ...xs: string[]) {
    ctx.helpers.add(helpers[key]);
    return `$${key}(${xs.join(', ')})`;
  }

  switch (name) {
    case 'all':
    case 'any':
      return [`(${a.join(name === 'all' ? ' && ' : ' || ')})`];
    case 'bitcast':
      return bitcast(ctx, a, at(lanes(layout(at(operands)[1]))), scalar, output.length);
    case 'dot':
      return [dot(a, b)];
    case 'dot4U8Packed':
    case 'dot4I8Packed': {
      const bytes = (v: string[]) =>
        [0, 1, 2, 3].map((i) => unpackByte(at(v), i, 8, name === 'dot4I8Packed'));
      return [dot(bytes(a), bytes(b))];
    }
    case 'cross':
      return [0, 1, 2].map((i) => {
        const j = (i + 1) % 3,
          k = (i + 2) % 3;
        return sub(mul(at(a, j), at(b, k)), mul(at(a, k), at(b, j)));
      });
    case 'distance':
      return [length(a.map((x, i) => sub(x, at(b, i))))];
    case 'length':
      return [length(a)];
    case 'normalize': {
      const len = ctx.temp(length(a));
      return a.map((x) => op('/', x, len));
    }
    case 'reflect': {
      const scale = ctx.temp(mul('2', dot(a, b)));
      return a.map((x, i) => sub(x, mul(scale, at(b, i))));
    }
    case 'refract': {
      const eta = at(c);
      const d = ctx.temp(dot(a, b));
      const k = ctx.temp(sub('1', mul(mul(eta, eta), sub('1', mul(d, d)))));
      const scale = ctx.temp(add(mul(eta, d), round(`Math.sqrt(${k})`)));
      return a.map((x, i) => `(${k} < 0 ? 0 : ${sub(mul(eta, x), mul(scale, at(b, i)))})`);
    }
    case 'faceForward': {
      const forward = ctx.temp(`${dot(c, b)} < 0`);
      return a.map((x) => `(${forward} ? ${x} : -(${x}))`);
    }
    case 'transpose': {
      if (!ir.isMatrixType(result)) throw new Error('transpose must return a matrix');
      const rows = 2 + ((result[0] - ir.mat2x2Kind) % 3);
      return a.map((_, i) => at(a, (i % rows) * (a.length / rows) + Math.floor(i / rows)));
    }
    case 'determinant':
      return [determinant(a, Math.sqrt(a.length), math)];
    case 'modf': {
      const whole = a.map((x) => ctx.temp(`Math.trunc(${x})`));
      return [...a.map((x, i) => sub(x, at(whole, i))), ...whole];
    }
    case 'frexp': {
      const exp = a.map((x) => ctx.temp(helper('exponent', x)));
      return [...a.map((x, i) => round(`(${x} / 2 ** ${exp[i]})`)), ...exp];
    }
  }

  return output.map((_, i) => {
    const values = args.map((v) => lane(v, i));
    if (mathNames.has(name)) return round(`Math.${name}(${values.join(', ')})`);
    const [x = '', y = '', z = '', w = ''] = values;
    switch (name) {
      case 'select':
        return `(${z} ? ${y} : ${x})`;
      case 'sign':
        return `(Math.sign(${x}) || 0)`;
      case 'clamp':
        return round(clamp(x, y, z));
      case 'saturate':
        return round(clamp(x, 0, 1));
      case 'step':
        return `(${x} <= ${y} ? 1 : 0)`;
      case 'fract':
        return sub(x, `Math.floor(${x})`);
      case 'mix':
        return add(mul(x, sub('1', z)), mul(y, z));
      case 'smoothstep': {
        const t = ctx.temp(clamp(op('/', sub(z, x), sub(y, x)), 0, 1));
        return mul(mul(t, t), sub('3', mul('2', t)));
      }
      case 'fma':
        // WGSL permits an unfused multiply and add. Match scalar Wasm.
        return add(mul(x, y), z);
      case 'degrees':
        return mul(x, round('(180 / Math.PI)'));
      case 'radians':
        return mul(x, round('(Math.PI / 180)'));
      case 'inverseSqrt':
        return op('/', '1', round(`Math.sqrt(${x})`));
      case 'exp2':
        return round(`(2 ** ${x})`);
      case 'ldexp':
        // Keep the f64 scale finite and nonzero even for extreme i32 exponents.
        return round(`(${x} * 2 ** ${clamp(y, -512, 512)})`);
      case 'quantizeToF16':
        return `Math.f16round(${x})`;
      case 'countLeadingZeros':
        return `Math.clz32(${x})`;
      case 'countTrailingZeros':
        return `(${x} === 0 ? 32 : 31 - Math.clz32(${x} & -(${x})))`;
      case 'firstLeadingBit':
        return round(`(31 - Math.clz32(${scalar === ir.i32 ? `(${x} < 0 ? ~${x} : ${x})` : x}))`);
      case 'firstTrailingBit':
        return round(`(31 - Math.clz32(${x} & -(${x})))`);
      case 'insertBits':
        return round(helper(name, x, y, z, w));
      case 'extractBits':
        return round(helper(name, x, y, z, String(scalar === ir.i32)));
      case 'countOneBits':
      case 'reverseBits':
      case 'round':
        return round(helper(name, x));
      default:
        throw new Error(`${name} is not available on the CPU`);
    }
  });
}
