import type {
  TgpuFn,
  TgpuFnShell,
  TgpuGenericFn,
  TgpuBindGroupLayout,
  TgpuBufferBinding,
  TgpuAccessor,
  TgpuMutableAccessor,
  TgpuVar,
  TgpuConst,
  VariableScope,
} from 'typegpu';
import type * as d from 'typegpu/data';
import type { Elem } from './operators.js';
export {
  argument,
  binary,
  preserving,
  unary,
  materialize,
  compound,
  store,
  choose,
} from './operators.js';

export declare const literal: {
  readonly abstractInt: d.abstractInt;
  readonly abstractFloat: d.abstractFloat;
};

type Scalars = { f32: d.f32; f16: d.f16; u32: d.u32; i32: d.i32 };
// Follow the schema into aggregates without dropping tuple shape or readonly
// modifiers on the value (notably for constants and buffer bindings).
type GPU<S, Value = d.InferGPU<S>> = S extends { type: infer K extends keyof Scalars }
  ? Scalars[K]
  : S extends d.Decorated<infer Inner>
    ? GPU<Inner, Value>
    : S extends d.WgslStruct<infer Fields>
      ? { [P in keyof Value]: P extends keyof Fields ? GPU<Fields[P], Value[P]> : Value[P] }
      : S extends d.WgslArray<infer Item>
        ? Value extends readonly unknown[]
          ? { [P in keyof Value]: GPU<Item, Value[P]> }
          : Value
        : Value;

// Shell boundaries convert incoming arguments and outgoing results to the
// declared schemas. Inside the implementation both have concrete types.
type Input<S> = GPU<S> extends number ? number : GPU<S>;
type Implementation<A extends d.BaseData[], R> = (
  ...args: { [K in keyof A]: GPU<A[K]> }
) => Input<R>;
type Signature<A extends d.BaseData[], R> = (...args: { [K in keyof A]: Input<A[K]> }) => GPU<R>;

// Resolve by schema type so aliases work and unrelated functions named f32
// are left alone. Keep the CPU signature on the function returned by a shell.
export declare function callable<T>(callee: T): T extends d.F32 | d.F16 | d.I32 | d.U32
  ? (value?: number | boolean) => GPU<T>
  : T extends d.WgslStruct
    ? (fields?: d.Infer<T>) => GPU<T>
    : T extends d.WgslArray
      ? (elements?: d.Infer<T>) => GPU<T>
      : T extends TgpuGenericFn<infer Inner>
        ? Inner
        : T extends TgpuFnShell<infer A, infer R>
          ? (implementation: Implementation<A, R>) => TgpuFn<(...args: A) => R>
          : T extends {
                resourceType: 'function';
                shell: { argTypes: infer A extends d.BaseData[]; returnType: infer R };
              }
            ? Signature<A, R>
            : T;

type Resource<S extends d.BaseData> =
  | TgpuBufferBinding<S>
  | TgpuAccessor<S>
  | TgpuMutableAccessor<S>
  | TgpuVar<VariableScope, S>
  | TgpuConst<S>;

// Runtime-sized storage arrays have a schema factory instead of a schema.
// Samplers and textures already have types that describe their shader values.
type Binding<Entry, Value> = Entry extends { uniform: infer S }
  ? GPU<S, Value>
  : Entry extends { storage: infer S }
    ? GPU<S extends (length: number) => infer ArraySchema ? ArraySchema : S, Value>
    : Value;
type Bindings<Entries, Values> = {
  [K in keyof Values]: K extends keyof Entries ? Binding<Entries[K], Values[K]> : Values[K];
};

// Project .$ access. A mapped type preserves writability, e.g.
// a uniform stays readonly while a private variable can be assigned.
export declare function resource<T>(
  value: T,
): T extends TgpuBindGroupLayout<infer Entries>
  ? { [K in keyof T]: K extends '$' ? Bindings<Entries, T[K]> : T[K] }
  : T extends Resource<infer S>
    ? { [K in keyof T]: K extends '$' ? GPU<S, T[K]> : T[K] }
    : T;

// Keep the original tuple length, swizzles and readonly modifiers.
type ComponentKey = 'x' | 'y' | 'z' | 'w' | 'r' | 'g' | 'b' | 'a' | number | `${number}`;
export declare function components<T>(
  value: T,
): T extends d.vecBase ? { [K in keyof T]: K extends ComponentKey ? Elem<T> : T[K] } : T;

export { builtin } from './builtins.js';
