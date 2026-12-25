import type { Codec } from '../artifact.ts';

const COMPONENTS = ['x', 'y', 'z', 'w'];

/** The part of TypeGPU's vectors that CPU code of modules needs: components, and being an array */
class PrunedVector extends Array<number> {
  // Array methods such as `map` give plain arrays
  static get [Symbol.species]() {
    return Array;
  }
}
for (const [idx, name] of COMPONENTS.entries()) {
  Object.defineProperty(PrunedVector.prototype, name, {
    get(this: number[]) {
      return this[idx];
    },
    set(this: number[], value: number) {
      this[idx] = value;
    },
  });
}

function cast(type: string, value: number): number {
  switch (type) {
    case 'u':
    case 'u32':
      return value >>> 0;
    case 'i':
    case 'i32':
      return value | 0;
    case 'f':
    case 'f32':
      return Math.fround(value);
    default:
      return value;
  }
}

export function vector(type: string, values: number[]): number[] {
  const result = new PrunedVector();
  const size = Number(type[3]);
  for (let i = 0; i < size; i++) {
    // No values make zeros, and a single one fills the vector
    const value = values.length === 1 ? values[0] : values[i];
    result.push(cast(type[4] as string, value ?? 0));
  }
  return result;
}

/** A codec callable the way its schema is: vectors and scalars convert, others return what they're given */
export function callableSchema(codec: Codec, key: string): Codec {
  const call = /^vec\d/.test(key)
    ? (...args: (number | number[])[]) => vector(key, args.flat())
    : /^[fiu]\d+$/.test(key)
      ? (value = 0) => cast(key, Number(value))
      : (value: unknown) => value;
  return Object.assign(call, codec);
}
