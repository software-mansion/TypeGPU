import type { TraceNode } from './trace.ts';

/** Where a trace node's code ended up within a finished function's code. */
export interface Span {
  start: number;
  end: number;
  id: number;
}

/**
 * Finds `output` in `code` between `from` and `to`. Outputs were captured mid-generation, so
 * variable declarations still carry a placeholder for the keyword the generator settled on
 * later (`let` or `var`, or a type in GLSL), and `for` headers drop the semicolon a statement
 * would end with.
 */
function find(code: string, output: string, from: number, to: number) {
  const trimmed = output.trim();
  if (!trimmed) return undefined;
  const pattern = trimmed
    .split(/(#VAR_\d+#)/)
    .map((part, index) =>
      index % 2
        ? '(?<!\\w)\\w+'
        : part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+'),
    )
    .join('')
    .replace(/;$/, ';?');
  // Whole words only, so `10` doesn't claim the start of `10f`.
  const before = /^\w/.test(trimmed) ? '(?<!\\w)' : '';
  const after = /\w$/.test(trimmed) ? '(?!\\w)' : '';
  const regex = new RegExp(`${before}${pattern}${after}`, 'g');
  regex.lastIndex = from;
  const match = regex.exec(code);
  if (!match || match.index + match[0].length > to) return undefined;
  return [match.index, match.index + match[0].length] as const;
}

/**
 * Lays the trace over a finished function's code, by finding each node's output within its
 * parent's, in the order they were generated. Code the generator folded or rewrote, e.g.
 * `1 + 2` into `3`, has no place of its own, and is left to its parent.
 */
export function locate(nodes: readonly TraceNode[], rootId: number): Span[] {
  const code = nodes[rootId].output;
  const children = new Map<number, TraceNode[]>();
  for (const node of nodes) {
    if (node.parent === null) continue;
    children.set(node.parent, [...(children.get(node.parent) ?? []), node]);
  }
  const spans: Span[] = [];
  /** Places the node's children within `start` to `end`, returning where the last one ended. */
  const visitChildren = (node: TraceNode, start: number, end: number) => {
    let cursor = start;
    for (const child of children.get(node.id) ?? []) {
      // Functions it calls are declared elsewhere in the shader.
      if (child.kind === 'function') continue;
      // Usually in order; when not, anywhere within the parent will do.
      const found = find(code, child.output, cursor, end) ?? find(code, child.output, start, end);
      if (found) {
        spans.push({ start: found[0], end: found[1], id: child.id });
        visitChildren(child, found[0], found[1]);
        cursor = Math.max(cursor, found[1]);
      } else {
        // Nodes without code of their own, like `uv.x` kept as a compile-time value until its
        // parent writes it out, still have children that may have ended up in the code.
        cursor = Math.max(cursor, visitChildren(child, cursor, end));
      }
    }
    return cursor;
  };
  spans.push({ start: 0, end: code.length, id: rootId });
  visitChildren(nodes[rootId], 0, code.length);
  return spans;
}

/** For each character of the function's code, the innermost node it belongs to. */
export function innermost(spans: readonly Span[], length: number): Int32Array {
  const owners = new Int32Array(length).fill(-1);
  // Parents come before their children, which then claim their part.
  for (const { start, end, id } of spans) owners.fill(id, start, end);
  return owners;
}

/** A name declared in a function: a parameter or a local variable, and what tells its type. */
export interface Binding {
  name: string;
  /** A node of that name's type: the parameter itself, or what a variable was set to. */
  id: number;
}

/** The name a declaration statement introduces, as generated: `let x = …`, `float x = …`. */
function declaredName(output: string) {
  const head = output
    .split('=')[0]
    .split(':')[0]
    .replace(/\[[^\]]*\]/g, '');
  return /(\w+)\s*;?\s*$/.exec(head)?.[1];
}

/**
 * The function's parameters and local variables, by their generated names, so every place one
 * is mentioned can tell its type, wherever it sits in the code.
 */
export function symbols(nodes: readonly TraceNode[], fnId: number): Map<string, Binding> {
  const result = new Map<string, Binding>();
  const own = nodes.filter((node) => node.fn === fnId && node.id !== fnId);
  const add = (name: string | undefined, id: number) => {
    if (name && /^\w+$/.test(name) && !result.has(name)) result.set(name, { name, id });
  };
  for (const node of own) {
    if (node.kind === 'parameter' && node.parent === fnId) add(node.label, node.id);
  }
  // Variables as they're used, which have their concrete type, e.g. `i32` for `let i = 0`.
  for (const node of own) {
    if (node.kind === 'expression' && node.dataType && node.output === node.label) {
      add(node.output, node.id);
    }
  }
  // Variables that are never used are known by what they were set to.
  for (const node of own) {
    if (node.kind !== 'statement' || (node.label !== 'let' && node.label !== 'const')) continue;
    const value = own.find((child) => child.parent === node.id && child.kind === 'expression');
    if (value?.dataType) add(declaredName(node.output), value.id);
  }
  return result;
}
