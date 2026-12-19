import type { TgpuBuffer } from './core/buffer/buffer.ts';
import type { TgpuSlot } from './core/slot/slotTypes.ts';
import type { TgpuVertexLayout } from './core/vertexLayout/vertexLayout.ts';
import type { BaseData } from './data/wgslTypes.ts';
import { getName, hasTinyestMetadata } from './shared/meta.ts';
import { DEV, ERROR_SOURCE_PREFERENCE } from './shared/env.ts';
import type { TgpuBindGroupLayout } from './tgpuBindGroupLayout.ts';
import type * as tinyest from 'tinyest';
import { stringifyNode } from './shared/diagnosticSource.ts';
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
 * Where in the user's code an error was raised. A side table, so any error can be located
 * without changing how it is thrown. The first location recorded for an error is the innermost.
 */
const errorSources = new WeakMap<object, ErrorSource>();

export function locateError(error: unknown, source: ErrorSource): void {
  if (typeof error === 'object' && error !== null && !errorSources.has(error)) {
    errorSources.set(error, source);
  }
}

export function hasErrorSource(error: unknown): boolean {
  return typeof error === 'object' && error !== null && errorSources.has(error);
}

function formatTrace(
  stage: 'Resolution' | 'Execution',
  trace: unknown[],
  cause: unknown,
  source?: ErrorSource,
): string {
  let entries = trace.map(
    (ancestor) =>
      `- ${stage === 'Resolution' && hasTinyestMetadata(ancestor) ? `fn*:${getName(ancestor)}` : ancestor}`,
  );
  // Show only the root and leaf nodes of long traces.
  if (entries.length > 20) {
    entries = [...entries.slice(0, 11), '...', ...entries.slice(-10)];
  }
  const at = sourceToMessage(source);
  return `${stage} of the following tree failed:\n${entries.join('\n')}${at ? ` (${at}):\n` : ': '}${cause && typeof cause === 'object' && 'message' in cause ? cause.message : cause}`;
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

  constructor(
    cause: unknown,
    trace: unknown[],
    source: ErrorSource | undefined = typeof cause === 'object' && cause !== null
      ? errorSources.get(cause)
      : undefined,
  ) {
    super(formatTrace('Resolution', trace, cause, source));
    this.cause = cause;
    this.trace = trace;
    this.source = source;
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
    super(formatTrace('Execution', trace, cause));
    this.cause = cause;
    this.trace = trace;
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
  }
}

/**
 * @category Errors
 */
export class NotUniformError extends Error {
  constructor(value: TgpuBuffer<BaseData>) {
    super(
      DEV
        ? `Buffer '${
            getName(value) ?? '<unnamed>'
          }' is not bindable as a uniform. Use .$usage('uniform') to allow it.`
        : 'Missing uniform usage',
    );
  }
}

export class MissingBindGroupsError extends Error {
  constructor(layouts: Iterable<TgpuBindGroupLayout>) {
    super(
      DEV
        ? `Missing bind groups for layouts: '${[...layouts]
            .map((layout) => getName(layout) ?? '<unnamed>')
            .join(', ')}'. Please provide it using pipeline.with(bindGroup).(...)`
        : 'Missing bind groups',
    );
  }
}

export class MissingVertexBuffersError extends Error {
  constructor(layouts: Iterable<TgpuVertexLayout>) {
    super(
      DEV
        ? `Missing vertex buffers for layouts: '${[...layouts]
            .map((layout) => getName(layout) ?? '<unnamed>')
            .join(', ')}'. Please provide it using pipeline.with(layout, buffer).(...)`
        : 'Missing vertex buffers',
    );
  }
}

export class MissingImmediatesError extends Error {
  constructor(name: string | undefined) {
    super(
      DEV
        ? `Missing value for immediate variable '${
            name ?? '<unnamed>'
          }'. Please provide it using pipeline.with(immediate, value), pass.setImmediates(immediate, value), or give the variable a default value`
        : 'Missing immediates',
    );
  }
}

export class IllegalVarAccessError extends Error {}

export class IllegalBufferAccessError extends Error {}

export class WgslTypeError extends Error {}

export class WgslForbiddenStatementError extends Error {
  constructor(node: tinyest.AnyNode) {
    super(
      `Expression statements like '${stringifyNode(node)};' are forbidden in WGSL.${DEV ? ' Remove the statement, or use the result in code (for example, assign it to a variable).' : ''}`,
    );
  }
}

export class FiniteMathAssumptionError extends Error {
  constructor(value: number, type: BaseData) {
    super(
      `Cannot convert value '${value}' to type ${type.type} because of the Finite Math Assumption${DEV ? ' (see: https://www.w3.org/TR/WGSL/#finite-math-assumption)' : '.'}`,
    );
  }
}
