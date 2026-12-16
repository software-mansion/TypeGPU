import * as ir from '../index.ts';

// Both CPU targets can evaluate abstract arithmetic in the compiler. Applying
// the consumer's type to each operand would turn 5 / 2 into 2.5 in f32 context
// and would round AbstractFloat intermediates before materialization.
export function abstractArithmetic() {
  const cache = new Map<ir.Expr, number[] | undefined>();

  function fold(e: ir.Expr): number[] | undefined {
    const type = ir.isVectorType(e[1]) ? e[1][1] : e[1];
    if (type !== ir.abstractInt && type !== ir.abstractFloat) return;
    switch (e[0]) {
      case ir.literalKind:
        return [Number(ir.literalValue(e))];
      case ir.constKind:
      case ir.globalConstKind:
        if (!cache.has(e)) cache.set(e, fold(e[3]));
        return cache.get(e);
      case ir.constructKind: {
        if (!ir.isVectorType(e[1])) return;
        const lanes: number[] = [];
        for (const arg of e[2]) {
          const part = fold(arg);
          if (!part) return;
          lanes.push(...part);
        }
        return lanes.length === 1 ? Array(e[1][0] - ir.vec2Kind + 2).fill(lanes[0]) : lanes;
      }
      case ir.unaryKind:
        return fold(e[3])?.map((x) => (e[2] === '~' ? Number(~BigInt(x)) : -x));
      case ir.binaryKind: {
        const [, , op, left, right] = e;
        const a = fold(left);
        // The shift count is a concrete u32 even for an abstract result.
        const b = (op === '<<' || op === '>>') && right[0] === ir.literalKind
          ? [Number(ir.literalValue(right))]
          : fold(right);
        if (!a || !b) return;
        const result = [];
        for (let j = 0; j < Math.max(a.length, b.length); j++) {
          const x = a[j % a.length]!;
          const y = b[j % b.length]!;
          switch (op) {
            case '+': result.push(x + y); break;
            case '-': result.push(x - y); break;
            case '*': result.push(x * y); break;
            case '/': result.push(type === ir.abstractInt ? Math.trunc(x / y) : x / y); break;
            case '%': result.push(type === ir.abstractInt ? x % y : x - y * Math.trunc(x / y)); break;
            case '<<': result.push(x * 2 ** y); break;
            case '>>': result.push(Math.floor(x / 2 ** y)); break;
            case '&': result.push(Number(BigInt(x) & BigInt(y))); break;
            case '|': result.push(Number(BigInt(x) | BigInt(y))); break;
            case '^': result.push(Number(BigInt(x) ^ BigInt(y))); break;
            default: return;
          }
        }
        return result;
      }
    }
  }
  return fold;
}
