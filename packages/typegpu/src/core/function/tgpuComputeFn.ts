import { entryShell } from './entryFn.ts';
import type { TgpuNamable } from '../../shared/meta.ts';
import type { $internal } from '../../shared/symbols.ts';
import type { AnyComputeBuiltin } from '../../builtin.ts';
import { Void } from '../../data/wgslTypes.ts';
import type { Implementation, InferIO, IORecord, SeparatedEntryArgs } from './fnTypes.ts';
import { separateBuiltins } from './ioSchema.ts';

// ----------
// Public API
// ----------

/**
 * Describes a compute entry function signature (its arguments, return type and workgroup size)
 */
type TgpuComputeFnShellHeader<ComputeIn extends IORecord<AnyComputeBuiltin>> = {
  readonly argTypes: ComputeIn[keyof ComputeIn][];
  readonly returnType: Void;
  readonly workgroupSize: number[];
  readonly entryPoint: 'compute';
};

/**
 * Describes a compute entry function signature (its arguments, return type and workgroup size).
 * Allows creating tgpu compute functions by calling this shell
 * and passing the implementation (as WGSL string or JS function) as the argument.
 */
export type TgpuComputeFnShell<ComputeIn extends IORecord<AnyComputeBuiltin>> =
  TgpuComputeFnShellHeader<ComputeIn> &
    /**
     * Creates a type-safe implementation of this signature
     */
    ((implementation: (input: InferIO<ComputeIn>) => undefined) => TgpuComputeFn<ComputeIn>) &
    /**
     * @param implementation
     *   Raw WGSL function implementation with header and body
     *   without `fn` keyword and function name
     *   e.g. `"(x: f32) -> f32 { return x; }"`;
     */ ((implementation: string) => TgpuComputeFn<ComputeIn>) &
    ((strings: TemplateStringsArray, ...values: unknown[]) => TgpuComputeFn<ComputeIn>);

export interface TgpuComputeFn<
  // oxlint-disable-next-line typescript/no-explicit-any -- to allow assigning any compute fn to TgpuComputeFn (non-generic) type
  ComputeIn extends IORecord<AnyComputeBuiltin> = any,
> extends TgpuNamable {
  readonly [$internal]: true;
  readonly shell: TgpuComputeFnShellHeader<ComputeIn>;

  $uses(dependencyMap: Record<string, unknown>): this;
}

export function computeFn(options: { workgroupSize: number[] }): TgpuComputeFnShell<{}>;

export function computeFn<ComputeIn extends IORecord<AnyComputeBuiltin>>(options: {
  in: ComputeIn;
  workgroupSize: number[];
}): TgpuComputeFnShell<ComputeIn>;

/**
 * Creates a shell of a typed entry function for the compute shader stage. Any function
 * that implements this shell can perform general-purpose computation.
 *
 * @param options.in
 *   Record with builtins used by the compute shader.
 * @param options.workgroupSize
 *   Size of blocks that the thread grid will be divided into (up to 3 dimensions).
 */
export function computeFn<ComputeIn extends IORecord<AnyComputeBuiltin>>(options: {
  in?: ComputeIn;
  workgroupSize: number[];
}): TgpuComputeFnShell<ComputeIn> {
  const shell: TgpuComputeFnShellHeader<ComputeIn> = {
    argTypes: Object.values(options.in ?? {}) as ComputeIn[keyof ComputeIn][],
    returnType: Void,
    workgroupSize: options.workgroupSize,
    entryPoint: 'compute',
  };
  const entryInput = separateBuiltins(options.in ?? {});

  return entryShell(shell, () => [Void, entryInput]) as unknown as TgpuComputeFnShell<ComputeIn>;
}

export function isTgpuComputeFn<ComputeIn extends IORecord<AnyComputeBuiltin>>(
  value: unknown,
): value is TgpuComputeFn<ComputeIn> {
  return (value as TgpuComputeFn<ComputeIn>)?.shell?.entryPoint === 'compute';
}
