import type { Codec } from '../artifact.ts';

type Component = number | boolean;
type ComponentKind = 'f' | 'h' | 'i' | 'u' | 'b';

/** How TypeGPU's scalar schemas convert when called, by the letter vectors of them end with */
function cast(kind: ComponentKind, value: unknown): Component {
  if (kind === 'b') {
    return typeof value === 'number' ? finite(value) !== 0 : !!value;
  }
  const number = finite(
    typeof value === 'number' ? value : value === undefined ? 0 : Number(value),
  );
  switch (kind) {
    case 'u':
      // Integers keep their bits, and others are clamped
      return Number.isInteger(number)
        ? number >>> 0
        : Math.min(Math.max(Math.trunc(number), 0), 0xffffffff);
    case 'i':
      return number | 0;
    case 'h':
      // Not in every lib yet
      return (Math as unknown as { f16round(x: number): number }).f16round(Math.fround(number));
    default:
      return Math.fround(number);
  }
}

function finite(value: number): number {
  if (!Number.isFinite(value)) {
    throw new Error(
      `Cannot convert value '${value}' to a scalar because of the Finite Math Assumption (see: https://www.w3.org/TR/WGSL/#finite-math-assumption)`,
    );
  }
  return value;
}

/**
 * The CPU side of TypeGPU's vectors: conversion on every write, swizzles and operators.
 * As in TypeGPU, components are kept apart from the elements of the array, for writes to
 * go through the accessors of the prototype.
 */
abstract class PrunedVector extends Array<Component> {
  declare readonly kind: string;
  declare readonly components: Component[];

  // Array methods such as `map` give plain arrays
  static get [Symbol.species]() {
    return Array;
  }

  override toString(): string {
    return `${this.kind}(${this.join(', ')})`;
  }
}

type VectorClass = new (values: Component[]) => PrunedVector;
type Operand = number | PrunedVector;

const OPERATORS: Record<string, (a: number, b: number) => number> = {
  add: (a, b) => a + b,
  sub: (a, b) => a - b,
  mul: (a, b) => a * b,
  div: (a, b) => a / b,
  mod: (a, b) => a % b,
  bitShiftLeft: (a, b) => a << b,
  bitShiftRight: (a, b) => a >> b,
};

const classes = new Map<string, VectorClass>();

function classOf(type: string): VectorClass {
  const size = Number(type[3]);
  const element = (type[4] === '<' ? 'b' : type[4]) as ComponentKind;
  const kind = element === 'b' ? `vec${size}<bool>` : type;
  const existing = classes.get(kind);
  if (existing) {
    return existing;
  }

  const Vector = class extends PrunedVector {
    constructor(values: Component[]) {
      super(size);
      if (values.length > 1 && values.length !== size) {
        throw new Error(`'${kind}' constructor called with invalid number of arguments.`);
      }
      // A single value fills the vector
      const components = Array.from({ length: size }, (_, i) =>
        cast(element, values.length === 1 ? values[0] : values[i]),
      );
      Object.defineProperty(this, 'components', { value: components });
    }
  };
  classes.set(kind, Vector);
  const define = (name: string | number, descriptor: PropertyDescriptor & ThisType<PrunedVector>) =>
    Object.defineProperty(Vector.prototype, name, { configurable: true, ...descriptor });

  define('kind', { value: kind });
  for (let i = 0; i < size; i++) {
    const component = {
      get(this: PrunedVector) {
        return this.components[i];
      },
      set(this: PrunedVector, value: Component) {
        this.components[i] = cast(element, value);
      },
    };
    define(i, component);
    define('xyzw'[i] as string, component);
    define('rgba'[i] as string, component);
  }
  const swizzle = (indices: number[]) => {
    if (indices.length > 1) {
      const descriptor: PropertyDescriptor & ThisType<PrunedVector> = {
        get() {
          return vector(
            `vec${indices.length}${element}`,
            indices.map((i) => this[i] as Component),
          );
        },
        ...(new Set(indices).size === indices.length && {
          set(values: Component[]) {
            // Read ahead, as the value may be a swizzle of the same vector
            [...values].slice(0, indices.length).forEach((value, i) => {
              this[indices[i] as number] = value;
            });
          },
        }),
      };
      for (const names of ['xyzw', 'rgba']) {
        define(indices.map((i) => names[i]).join(''), descriptor);
      }
    }
    if (indices.length < 4) {
      for (let i = 0; i < size; i++) {
        swizzle([...indices, i]);
      }
    }
  };
  swizzle([]);
  for (const [name, apply] of Object.entries(OPERATORS)) {
    define(name, {
      value(this: PrunedVector, other: Operand) {
        if (typeof other !== 'number' && other?.kind !== kind) {
          throw new Error(
            `[@typegpu/prune] Only numbers and other ${kind} can be used in .${name}() of a ${kind} at runtime.`,
          );
        }
        return new Vector(
          Array.from(this, (value, i) =>
            apply(value as number, (typeof other === 'number' ? other : other[i]) as number),
          ),
        );
      },
    });
  }
  return Vector;
}

export function vector(type: string, values: Component[]): Component[] {
  return new (classOf(type))(values);
}

type Construct = (value?: never) => unknown;

/** What calling the schema of a vector or a scalar does, by the name it has in `d` */
export function construct(key: string): Construct {
  if (/^vec\d/.test(key)) {
    const Vector = classOf(key);
    return ((...args: (Component | ArrayLike<Component>)[]) =>
      new Vector(
        args
          .filter((arg) => arg !== undefined)
          .flatMap((arg) => (typeof arg === 'object' ? Array.from(arg) : [arg])),
      )) as unknown as Construct;
  }
  const element = key === 'f16' ? 'h' : (key[0] as ComponentKind);
  return (value?: unknown) => cast(element, value);
}

/** What calling the schema of an array does: makes a copy, or an array of defaults */
export function constructArray(count: number, element: Construct): Construct {
  return ((values?: unknown[]) => {
    if (values && values.length !== count) {
      throw new Error(`Array schema of ${count} elements called with ${values.length}.`);
    }
    return Array.from({ length: count }, (_, i) => element(values?.[i] as never));
  }) as Construct;
}

/** A codec that can be called as its schema can */
export function callableSchema(codec: Codec, make?: Construct): Codec {
  const call = (...args: never[]) => {
    if (!make) {
      throw new Error(
        "[@typegpu/prune] This schema can't be called at runtime. Call it by the name it has in the runtime function.",
      );
    }
    return (make as (...args: never[]) => unknown)(...args);
  };
  return Object.assign(call, codec);
}
