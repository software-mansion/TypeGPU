import type { TgpuBuffer } from './core/buffer/buffer.ts';
import type { TgpuSlot } from './core/slot/slotTypes.ts';
import type { TgpuVertexLayout } from './core/vertexLayout/vertexLayout.ts';
import { UnknownData } from './data/dataTypes.ts';
import type { BaseData } from './data/wgslTypes.ts';
import { getName, hasTinyestMetadata } from './shared/meta.ts';
import { DEV, ERROR_SOURCE_PREFERENCE } from './shared/env.ts';
import type { TgpuBindGroupLayout } from './tgpuBindGroupLayout.ts';
import type * as tinyest from 'tinyest';
import { stringifyNode } from './shared/tseynit.ts';
import type { ErrorSource } from './types.ts';

const prefix = 'Invariant failed';

/**
 * Inspired by: https://github.com/alexreardon/tiny-invariant/blob/master/src/tiny-invariant.ts
 */
export function invariant(
  condition: unknown,
  message?: string | (() => string),
): asserts condition {
  if (condition) {
    // Condition passed
    return;
  }

  // In production we strip the message but still throw
  if (!DEV) {
    throw new Error(prefix);
  }

  // When not in production we allow the message to pass through
  // *This block will be removed in production builds*

  const provided = typeof message === 'function' ? message() : message;

  // Options:
  // 1. message provided: `${prefix}: ${provided}`
  // 2. message not provided: prefix
  const value = provided ? `${prefix}: ${provided}` : prefix;
  throw new Error(value);
}

function sourceToMessage(source: ErrorSource | undefined): string {
  if (!source) {
    return '';
  }

  const filename = source.file.split(/[/\\]/).at(-1) as string;
  const location = `${source.location[0]}:${source.location[1]}`;

  switch (ERROR_SOURCE_PREFERENCE) {
    case 'none':
      return '';
    case 'filename':
      return `at ${filename}`;
    case 'filepath':
      return `at ${source.file}`;
    case 'filename-and-location':
      return `at ${filename}:${location}`;
    case 'filepath-and-location':
      return `at ${source.file}:${location}`;
  }
}

/**
 * An error that happens during resolution of WGSL code.
 * Contains a trace of all ancestor resolvables in
 * which this error originated.
 *
 * @category Errors
 */
export class ResolutionError extends Error {
  readonly cause: unknown;
  readonly trace: unknown[];
  readonly source: ErrorSource | undefined;

  constructor(cause: unknown, trace: unknown[], source?: ErrorSource) {
    let entries = trace.map(
      (ancestor) => `- ${hasTinyestMetadata(ancestor) ? `fn*:${getName(ancestor)}` : ancestor}`,
    );

    // Showing only the root and leaf nodes.
    if (entries.length > 20) {
      entries = [...entries.slice(0, 11), '...', ...entries.slice(-10)];
    }

    const lastSource = sourceToMessage(source);
    const sourceString = `${entries.join('\n')}${lastSource ? ` (${lastSource}):\n` : ': '}`;
    const causeString =
      cause && typeof cause === 'object' && 'message' in cause ? cause.message : cause;

    super(`Resolution of the following tree failed:\n${sourceString}${causeString}`);

    this.cause = cause;
    this.trace = trace;
    this.source = source;

    // Set the prototype explicitly.
    Object.setPrototypeOf(this, ResolutionError.prototype);
  }

  appendToTrace(ancestor: unknown): ResolutionError {
    const newTrace = [ancestor, ...this.trace];

    return new ResolutionError(this.cause, newTrace, this.source);
  }
}

/**
 * An error that happens during execution of TypeGPU functions.
 * Contains a trace of all TypeGPU functions called along the way.
 *
 * @category Errors
 */
export class ExecutionError extends Error {
  readonly cause: unknown;
  readonly trace: unknown[];

  constructor(cause: unknown, trace: unknown[]) {
    let entries = trace.map((ancestor) => `- ${ancestor}`);

    // Showing only the root and leaf nodes.
    if (entries.length > 20) {
      entries = [...entries.slice(0, 11), '...', ...entries.slice(-10)];
    }

    super(
      `Execution of the following tree failed:\n${entries.join('\n')}: ${
        cause && typeof cause === 'object' && 'message' in cause ? cause.message : cause
      }`,
    );

    this.cause = cause;
    this.trace = trace;

    // Set the prototype explicitly.
    Object.setPrototypeOf(this, ExecutionError.prototype);
  }

  appendToTrace(ancestor: unknown): ExecutionError {
    const newTrace = [ancestor, ...this.trace];

    return new ExecutionError(this.cause, newTrace);
  }
}

/**
 * @category Errors
 */
export class MissingSlotValueError extends Error {
  readonly slot: TgpuSlot<unknown>;

  constructor(slot: TgpuSlot<unknown>) {
    super(`Missing value for '${slot}'`);
    this.slot = slot;

    // Set the prototype explicitly.
    Object.setPrototypeOf(this, MissingSlotValueError.prototype);
  }
}

/**
 * TypeGPU resources describe themselves (e.g. `slot:name`) when stringified.
 */
type Describable = { toString(): string };

/**
 * Thrown when JS executed as part of a resolution (e.g. a `tgpu.lazy` or `tgpu.comptime` body)
 * reads a GPU-only resource, either directly or through a slot, accessor or lazy value.
 *
 * @category Errors
 */
export class ComptimeResourceAccessError extends Error {
  /**
   * What was read with `.$`. Either the resource itself, or a slot, accessor or lazy value
   * whose value comes from it.
   */
  readonly holder: Describable;
  /**
   * The GPU-only resource.
   */
  readonly resource: Describable;

  constructor(options: {
    holder: Describable;
    resource: Describable;
    /**
     * Whether the access happened inside a TypeGPU function executed at comptime.
     */
    insideTgpuFn: boolean;
    /**
     * Writes are only ever made to the resource itself.
     */
    access?: 'read' | 'write';
    cause?: unknown;
  }) {
    const { holder, resource, insideTgpuFn, access = 'read', cause } = options;
    const reason =
      access === 'write'
        ? `Cannot write to '${String(resource)}.$' at comptime (e.g. in tgpu.lazy or tgpu.comptime), as it is only accessible on the GPU.`
        : holder === resource
          ? `Cannot read '${String(holder)}.$' at comptime (e.g. in tgpu.lazy or tgpu.comptime), as it is only accessible on the GPU.`
          : `Cannot read the value of '${String(holder)}' at comptime (e.g. in tgpu.lazy or tgpu.comptime), as it comes from '${String(resource)}', which is only accessible on the GPU.`;
    const advice = insideTgpuFn
      ? 'TypeGPU functions executed at comptime cannot access GPU resources. Call the function from shader code instead.'
      : access === 'write'
        ? 'GPU resources can only be written to in shader code.'
        : `To reference it in shader code, return '${String(holder)}' itself instead of accessing '.$'.`;

    super(`${reason} ${advice}`, { cause });
    this.holder = holder;
    this.resource = resource;

    // Set the prototype explicitly.
    Object.setPrototypeOf(this, ComptimeResourceAccessError.prototype);
  }
}

/**
 * @category Errors
 */
export class NotUniformError extends Error {
  constructor(value: TgpuBuffer<BaseData>) {
    super(
      `Buffer '${
        getName(value) ?? '<unnamed>'
      }' is not bindable as a uniform. Use .$usage('uniform') to allow it.`,
    );

    // Set the prototype explicitly.
    Object.setPrototypeOf(this, NotUniformError.prototype);
  }
}

export class MissingBindGroupsError extends Error {
  constructor(layouts: Iterable<TgpuBindGroupLayout>) {
    super(
      `Missing bind groups for layouts: '${[...layouts]
        .map((layout) => getName(layout) ?? '<unnamed>')
        .join(', ')}'. Please provide it using pipeline.with(bindGroup).(...)`,
    );

    // Set the prototype explicitly.
    Object.setPrototypeOf(this, MissingBindGroupsError.prototype);
  }
}

export class MissingVertexBuffersError extends Error {
  constructor(layouts: Iterable<TgpuVertexLayout>) {
    super(
      `Missing vertex buffers for layouts: '${[...layouts]
        .map((layout) => getName(layout) ?? '<unnamed>')
        .join(', ')}'. Please provide it using pipeline.with(layout, buffer).(...)`,
    );

    // Set the prototype explicitly.
    Object.setPrototypeOf(this, MissingVertexBuffersError.prototype);
  }
}

export class MissingImmediatesError extends Error {
  constructor(name: string | undefined) {
    super(
      `Missing value for immediate variable '${
        name ?? '<unnamed>'
      }'. Please provide it using pipeline.with(immediate, value), pass.setImmediates(immediate, value), or give the variable a default value`,
    );

    // Set the prototype explicitly.
    Object.setPrototypeOf(this, MissingImmediatesError.prototype);
  }
}

/**
 * Thrown when a GPU-only resource (buffer binding, variable, sampler, texture view, ...)
 * is accessed outside of shader code.
 */
export class GpuOnlyAccessError extends Error {
  constructor(msg: string) {
    super(msg);

    // Set the prototype explicitly.
    Object.setPrototypeOf(this, GpuOnlyAccessError.prototype);
  }
}

export class IllegalVarAccessError extends GpuOnlyAccessError {
  constructor(msg: string) {
    super(msg);

    // Set the prototype explicitly.
    Object.setPrototypeOf(this, IllegalVarAccessError.prototype);
  }
}

export class IllegalBufferAccessError extends GpuOnlyAccessError {
  constructor(msg: string) {
    super(msg);

    // Set the prototype explicitly.
    Object.setPrototypeOf(this, IllegalBufferAccessError.prototype);
  }
}

export class WgslTypeError extends Error {
  constructor(msg: string) {
    super(msg);

    // Set the prototype explicitly.
    Object.setPrototypeOf(this, WgslTypeError.prototype);
  }
}

export class WgslForbiddenStatementError extends Error {
  constructor(node: tinyest.AnyNode) {
    super(
      `Expression statements like '${stringifyNode(node)};' are forbidden in WGSL. Remove the statement, or use the result in code (for example, assign it to a variable).`,
    );

    // Set the prototype explicitly.
    Object.setPrototypeOf(this, WgslForbiddenStatementError.prototype);
  }
}

export function typeName(type: BaseData | UnknownData): string {
  return type === UnknownData ? 'unknown' : type.type;
}

function typeList(types: (BaseData | UnknownData)[]): string {
  return types.map(typeName).join(', ');
}

export class SignatureNotSupportedError extends Error {
  /**
   * @param actual The argument types that were passed in.
   * @param candidates The types that the function accepts.
   * @param unsupported Which of the `actual` types aren't supported on their own.
   *   When given, the message points out the culprits, or explains that the
   *   arguments can't be used together if all of them are supported on their own.
   */
  constructor(
    actual: (BaseData | UnknownData)[],
    candidates: BaseData[],
    unsupported?: (BaseData | UnknownData)[],
  ) {
    let message: string;
    if (unsupported && unsupported.length === 0 && actual.length > 1) {
      message = `Data types ${typeList(actual)} cannot be used together, because they have no common type. Use arguments of the same type.`;
    } else {
      const culprits = unsupported && unsupported.length > 0 ? unsupported : actual;
      message = `Unsupported data types: ${typeList(culprits)}.`;
    }

    super(`${message} Supported types are: ${typeList(candidates)}.`);

    // Set the prototype explicitly.
    Object.setPrototypeOf(this, SignatureNotSupportedError.prototype);
  }
}

export class FiniteMathAssumptionError extends Error {
  constructor(value: number, type: BaseData) {
    super(
      `Cannot convert value '${value}' to type ${type.type} because of the Finite Math Assumption (see: https://www.w3.org/TR/WGSL/#finite-math-assumption)`,
    );

    Object.setPrototypeOf(this, FiniteMathAssumptionError.prototype);
  }
}
