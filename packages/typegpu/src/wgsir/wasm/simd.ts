import * as ir from '../index.ts';
import { type Code, get, set, u, required } from './binary.ts';

export const V128 = 0x7b;

export function width(t: ir.TypeNode) {
  if (typeof t === 'number' || t[1] !== ir.f32) return 0;
  if (t[0] === ir.vec4Kind) return 1;
  if (t[0] === ir.mat4x4Kind) return 4;
  return 0;
}

export function simd(local: (t: number) => number, emit: (...parts: Code[]) => void) {
  // Keep the scalar interface for calls, swizzles and builtins. The extracts
  // are lazy. An intact vector can go straight to the next packed operation.
  const vectors = new WeakMap<Code[], Code[]>();
  function split(columns: Code[]): Code[] {
    const lanes = columns.flatMap((v) => [0, 1, 2, 3].map((j) => [...v, 0xfd, 0x1f, j]));
    vectors.set(lanes, columns);
    return lanes;
  }
  function capture(values: Code[]): Code[] {
    return split(
      values.map((v) => {
        const index = local(V128);
        emit(v, set(index));
        return get(index);
      }),
    );
  }
  function pack(lanes: Code[]): Code[] {
    const saved = vectors.get(lanes);
    if (saved) return saved;
    if (lanes.length === 1) return [[...required(lanes[0]), 0xfd, 0x13]];
    const columns = [];
    for (let j = 0; j < lanes.length; j += 4) {
      const v = [...required(lanes[j]), 0xfd, 0x13];
      for (let n = 1; n < 4; n++) v.push(...required(lanes[j + n]), 0xfd, 0x20, n);
      columns.push(v);
    }
    return columns;
  }
  function binary(op: ir.BinaryOperator, a: ir.TypeNode, b: ir.TypeNode, x: Code[], y: Code[]) {
    const wa = width(a),
      wb = width(b);
    if (!wa && !wb) return;
    if ((!wa && x.length !== 1) || (!wb && y.length !== 1)) return;
    if (op === '*' && wa === 4 && wb) {
      const matrix = pack(x);
      return capture(
        Array.from({ length: wb }, (_, j) => {
          const product: Code = [];
          for (let k = 0; k < 4; k++) {
            product.push(
              ...required(matrix[k]),
              ...required(y[j * 4 + k]),
              0xfd,
              0x13,
              0xfd,
              ...u(0xe6),
            );
            if (k) product.push(0xfd, ...u(0xe4));
          }
          return product;
        }),
      );
    }
    if (wa && wb && wa !== wb) return;
    const opcode = ({ '+': 0xe4, '-': 0xe5, '*': 0xe6, '/': 0xe7 } as Record<string, number>)[op];
    if (!opcode) return;
    const lhs = pack(x),
      rhs = pack(y);
    return capture(
      Array.from({ length: wa || wb }, (_, j) => [
        ...required(lhs[j % lhs.length]),
        ...required(rhs[j % rhs.length]),
        0xfd,
        ...u(opcode),
      ]),
    );
  }
  return { split, pack, capture, binary };
}
