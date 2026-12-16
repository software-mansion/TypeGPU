import type * as tinyest from 'tinyest';
import { isResolved, type Snippet } from '../data/snippet.ts';
import { getResolutionCtx } from '../execMode.ts';
import { stringifyNode } from '../shared/tseynit.ts';
import { stringifyType } from '../wgsir/flattenWgsl.ts';
import * as wgsir from '../wgsir/index.ts';

/** Every snippet is created by `snip` or `rsnip`, which give it this field. */
type WithSourceNode = { sourceNode: tinyest.Expression | undefined };

/**
 * Remembers the JS expression that first produced a given snippet.
 * Snippets can be shared (e.g. every reference to a variable returns the same snippet),
 * so only the first, most specific node is remembered.
 */
export function setSourceNode(snippet: Snippet, node: tinyest.Expression): Snippet {
  const target = snippet as unknown as WithSourceNode;
  if (target.sourceNode === undefined) {
    target.sourceNode = node;
  }
  return snippet;
}

export function getSourceNode(snippet: Snippet): tinyest.Expression | undefined {
  return (snippet as unknown as WithSourceNode).sourceNode;
}

/**
 * Describes a snippet in a human-readable way, meant to be used in error messages.
 * Prefers the JS expression that produced the snippet, falling back to its value.
 */
export function stringifySnippet(snippet: Snippet): string {
  const node = getSourceNode(snippet);
  if (node !== undefined) {
    return stringifyNode(node);
  }
  if (!isResolved(snippet)) {
    return String(snippet.value);
  }
  // IR only exists while resolving. Going through the context keeps `describeNode` (and the
  // flattener's spelling of types) out of bundles that don't resolve.
  return getResolutionCtx()?.describe(snippet.value) ?? '<code>';
}

const literalSuffixes: Partial<Record<number, string>> = {
  [wgsir.u32]: 'u',
  [wgsir.i32]: 'i',
  [wgsir.f32]: 'f',
  [wgsir.f16]: 'h',
};

function describeArgs(args: readonly wgsir.Node[]): string {
  return args.map(describeNode).join(', ');
}

/**
 * A WGSL-like spelling of IR, for error messages (and tests) only. Names aren't known before
 * flattening, so declarations are spelled with their name hints.
 */
export function describeNode(node: wgsir.Node): string {
  if (wgsir.isType(node)) {
    try {
      return stringifyType(node);
    } catch {
      return '<type>';
    }
  }

  if (typeof node === 'number') {
    return '<code>';
  }

  switch (node[0]) {
    case wgsir.literalKind: {
      const [, type, value] = node;
      return typeof value === 'boolean'
        ? String(value)
        : `${value}${literalSuffixes[type as number] ?? ''}`;
    }
    case wgsir.constructKind: {
      const [, type, args] = node;
      return `${describeNode(type)}(${describeArgs(args)})`;
    }
    case wgsir.unaryKind: {
      const [, , op, operand] = node;
      return `${op}(${describeNode(operand)})`;
    }
    case wgsir.binaryKind: {
      const [, , op, lhs, rhs] = node;
      return `(${describeNode(lhs)} ${op} ${describeNode(rhs)})`;
    }
    case wgsir.callKind: {
      const [, , callee, args] = node;
      const name = callee[0] === wgsir.externalNameKind ? callee[1] : (callee[2] ?? '<unnamed>');
      return `${name}(${describeArgs(args)})`;
    }
    case wgsir.builtinCallKind: {
      const [, , name, args] = node;
      return `${name}(${describeArgs(args)})`;
    }
    case wgsir.memberKind:
    case wgsir.swizzleKind: {
      const [, , object, member] = node as wgsir.MemberNode;
      return `${describeNode(object)}.${member}`;
    }
    case wgsir.indexKind: {
      const [, , object, index] = node;
      return `${describeNode(object)}[${describeNode(index)}]`;
    }
    case wgsir.addressOfKind:
      return `(&${describeNode(node[2])})`;
    case wgsir.derefKind:
      return `(*${describeNode(node[2])})`;
    case wgsir.rawExprKind:
      return node[2].map((part) => (typeof part === 'string' ? part : describeNode(part))).join('');
    case wgsir.assignKind: {
      const [, op, lhs, rhs] = node;
      return `${lhs === undefined ? '_' : describeNode(lhs)} ${op} ${describeNode(rhs)}`;
    }
  }

  if (node[0] >= wgsir.TAG_DECL) {
    // References to declarations (variables, constants, functions)
    return String((node as wgsir.Decl)[2] ?? '<unnamed>');
  }

  return '<code>';
}
