import type { TraceNode } from './trace.ts';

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
