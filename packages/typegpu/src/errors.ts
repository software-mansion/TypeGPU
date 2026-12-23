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
import type { CombinedSourceMap, ErrorSource } from './types.ts';
import { $internal } from './shared/symbols.ts';
import type { FnCore } from './core/function/fnCore.ts';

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

function getFnSource(item: unknown, sourceMap?: CombinedSourceMap): ErrorSource | undefined {
  const core = (item as { [$internal]?: { fnCore?: FnCore } } | undefined)?.[$internal]?.fnCore;
  return core !== undefined ? sourceMap?.get(core) : undefined;
}

function stringifySource(source: ErrorSource): string | undefined {
  const filename = source.file.split(/[/\\]/).at(-1) as string;
  // Plugin uses zero-indexed columns,
  // while editors usually interpret columns as one-indexed.
  const location = `${source.location[0]}:${source.location[1] + 1}`;

  switch (ERROR_SOURCE_PREFERENCE) {
    case 'none':
      return undefined;
    case 'filename':
      return filename;
    case 'filepath':
      return source.file;
    case 'filename-and-location':
      return `${filename}:${location}`;
    case 'filepath-and-location':
      return `${source.file}:${location}`;
  }
}

function constructMessage(
  cause: unknown,
  trace: unknown[],
  node?: tinyest.AnyNode,
  sourceMap?: CombinedSourceMap,
) {
  const causeString =
    cause && typeof cause === 'object' && 'message' in cause ? cause.message : cause;

  // Showing only the root and leaf nodes.
  const entries = trace.length > 20 ? [...trace.slice(0, 11), '...', ...trace.slice(-10)] : trace;
  const traceString = entries
    .map((ancestor, idx) => {
      const base = `- ${hasTinyestMetadata(ancestor) ? `fn*:${getName(ancestor)}` : ancestor}`;
      const last = idx === entries.length - 1;

      const exactSource = last && node !== undefined ? sourceMap?.get(node) : undefined;
      const source = exactSource ?? getFnSource(ancestor, sourceMap);
      const sourceString = source && stringifySource(source);
      if (sourceString) {
        const label = exactSource ? 'at' : 'defined at';
        return `${base} (${label} ${sourceString})${last ? ':\n' : ''}`;
      }

      return `${base}${last ? ': ' : ''}`;
    })
    .join('\n');

  return `Resolution of the following tree failed:\n${traceString}${causeString}`;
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
  readonly node: tinyest.AnyNode | undefined;
  readonly sourceMap: CombinedSourceMap | undefined;

  constructor(
    cause: unknown,
    trace: unknown[],
    node?: tinyest.AnyNode,
    sourceMap?: CombinedSourceMap,
  ) {
    super(constructMessage(cause, trace, node, sourceMap));

    this.cause = cause;
    this.trace = trace;
    this.node = node;
    this.sourceMap = sourceMap;

    // Set the prototype explicitly.
    Object.setPrototypeOf(this, ResolutionError.prototype);
  }

  /**
   * Exact error source, undefined if exact source is unknown.
   */
  get source(): ErrorSource | undefined {
    return this.node ? this.sourceMap?.get(this.node) : undefined;
  }

  appendToTrace(ancestor: unknown): ResolutionError {
    const newTrace = [ancestor, ...this.trace];

    return new ResolutionError(this.cause, newTrace, this.node, this.sourceMap);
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

export class IllegalVarAccessError extends Error {
  constructor(msg: string) {
    super(msg);

    // Set the prototype explicitly.
    Object.setPrototypeOf(this, IllegalVarAccessError.prototype);
  }
}

export class IllegalBufferAccessError extends Error {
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
