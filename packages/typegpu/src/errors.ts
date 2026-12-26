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

function entryKind(entry: TgpuBindGroupLayout['entries'][string]): string {
  if (entry === null) return 'null';
  if ('uniform' in entry) return 'uniform';
  if ('storage' in entry) return 'storage';
  if ('sampler' in entry) return 'sampler';
  if ('texture' in entry) return 'texture';
  if ('storageTexture' in entry) return 'storageTexture';
  if ('externalTexture' in entry) return 'externalTexture';
  return 'unknown';
}

function layoutsHaveSameEntries(a: TgpuBindGroupLayout, b: TgpuBindGroupLayout): boolean {
  const keysA = Object.keys(a.entries);
  const keysB = Object.keys(b.entries);
  if (keysA.length === 0 || keysA.length !== keysB.length) return false;
  return keysA.every(
    (key, i) =>
      key === keysB[i] && entryKind(a.entries[key] ?? null) === entryKind(b.entries[key] ?? null),
  );
}

export class MissingBindGroupsError extends Error {
  constructor(
    layouts: Iterable<TgpuBindGroupLayout>,
    providedLayouts?: Iterable<TgpuBindGroupLayout>,
  ) {
    const missing = [...layouts];
    const provided = providedLayouts ? [...providedLayouts] : [];
    const hasMatchingEntries = missing.some((m) =>
      provided.some((p) => p !== m && layoutsHaveSameEntries(m, p)),
    );
    const hint = hasMatchingEntries
      ? ' A bind group with matching layout entries was provided, but its layout is a different object (for example, a transferred bind group). Pass the layout explicitly: pass.setBindGroup(layout, bindGroup) or pipeline.with(layout, bindGroup).'
      : '';

    super(
      `Missing bind groups for layouts: '${missing
        .map((layout) => getName(layout) ?? '<unnamed>')
        .join(', ')}'. Please provide it using pipeline.with(bindGroup).(...)${hint}`,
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
