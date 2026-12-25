import type { Codec } from '../artifact.ts';

/** The part of TypeGPU's vectors that CPU code of modules needs: components, swizzles, and being an array */
class PrunedVector extends Array<number> {
  // Array methods such as `map` give plain arrays
  static get [Symbol.species]() {
    return Array;
  }
}
for (const components of ['xyzw', 'rgba']) {
  const define = (name: string): void => {
    if (name) {
      const picked = Array.from(name, (component) => components.indexOf(component));
      Object.defineProperty(PrunedVector.prototype, name, {
        get(this: number[] & { kind: string }) {
          return picked.some((idx) => idx >= this.length)
            ? undefined
            : name.length === 1
              ? this[picked[0] as number]
              : vector(
                  `vec${name.length}${this.kind.slice(4)}`,
                  picked.map((idx) => this[idx] as number),
                );
        },
        ...(name.length === 1 && {
          set(this: number[], value: number) {
            this[picked[0] as number] = value;
          },
        }),
      });
    }
    if (name.length < 4) {
      Array.from(components, (component) => define(name + component));
    }
  };
  define('');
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
  const result = Object.defineProperty(new PrunedVector(), 'kind', { value: type });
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
