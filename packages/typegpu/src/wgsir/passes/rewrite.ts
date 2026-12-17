import * as ir from '../index.ts';
import { forEachChild, mapChildren } from '../meta.ts';

/**
 * Called before a node's children are rewritten. Returns the node's replacement (the hook is then
 * responsible for its children, see `Rewriter.node`), or `undefined` to rewrite the children.
 */
export type PreHook = (node: Exclude<ir.Node, number>, rewriter: Rewriter) => ir.Node | undefined;
/** Called after the children were rewritten, with the copy (or the node itself if none changed). */
export type PostHook = (node: Exclude<ir.Node, number>, mapped: ir.Node) => ir.Node;

/**
 * A copy-on-write rewrite of a graph of nodes. Every node is rewritten once, so a node reached
 * along several paths (a declaration referenced by many functions, a parameter referenced many
 * times) has one copy, and every reference reaches the same copy. Nodes that nothing changed
 * below are returned as they are, so a pass that changes nothing returns its input.
 *
 * The walk is an explicit post-order stack: a chain of thousands of calls or a long
 * statement list doesn't grow the JavaScript stack. Hooks recurse only where they ask for it.
 */
export class Rewriter {
  readonly #copies = new Map<ir.Node, ir.Node>();
  readonly #pre: PreHook | undefined;
  readonly #post: PostHook | undefined;

  constructor(hooks: { pre?: PreHook | undefined; post?: PostHook | undefined }) {
    this.#pre = hooks.pre;
    this.#post = hooks.post;
  }

  /** Makes every later reference to `node` reach `replacement` instead */
  set(node: ir.Node, replacement: ir.Node): void {
    this.#copies.set(node, replacement);
  }

  /** The rewritten node, if `node` was rewritten already */
  get(node: ir.Node): ir.Node | undefined {
    return this.#copies.get(node);
  }

  node<T extends ir.Node>(root: T): T {
    const copies = this.#copies;
    if (typeof root === 'number') {
      return root;
    }
    const done = copies.get(root);
    if (done !== undefined) {
      return done as T;
    }
    const pre = this.#pre;
    const post = this.#post;
    // A node is on the stack twice: first to expand, then (below a marker) to assemble
    const stack: (ir.Node | typeof ASSEMBLE)[] = [root];
    while (stack.length > 0) {
      const top = stack.pop() as ir.Node | typeof ASSEMBLE;
      if (top === ASSEMBLE) {
        const node = stack.pop() as Exclude<ir.Node, number>;
        const mapped = mapChildren(node, (child) =>
          typeof child === 'number' ? child : (copies.get(child) as ir.Node),
        );
        copies.set(node, post ? post(node, mapped) : mapped);
        continue;
      }
      if (typeof top === 'number' || copies.has(top)) {
        continue;
      }
      const replaced = pre?.(top, this);
      if (replaced !== undefined) {
        copies.set(top, replaced);
        continue;
      }
      stack.push(top, ASSEMBLE);
      forEachChild(top, (child) => {
        if (typeof child !== 'number' && !copies.has(child)) {
          stack.push(child);
        }
      });
    }
    return copies.get(root) as T;
  }

  /**
   * The module-scope declarations this rewrite replaced, original to replacement. A target that
   * reports what it printed under the nodes it was given (a linker's records) maps back with it.
   */
  declarations(): Map<ir.RootNode, ir.RootNode> {
    const result = new Map<ir.RootNode, ir.RootNode>();
    for (const [node, copy] of this.#copies) {
      if (node !== copy && isGlobalDecl(node)) {
        result.set(node, copy as ir.RootNode);
      }
    }
    return result;
  }

  /** The rewritten module: its roots, and the side tables keyed by nodes moved to the copies */
  module(module: ir.Module, roots: readonly ir.RootNode[] = module.roots): ir.Module {
    const mapped = roots.map((root) => this.node(root));
    if (roots === module.roots && mapped.every((root, i) => root === roots[i])) {
      return module;
    }
    return {
      ...module,
      roots: mapped,
      structNames: this.#carry(module.structNames),
      externalHints: this.#carry(module.externalHints),
      bindings: this.#carry(module.bindings),
    };
  }

  #carry<K extends ir.Node, V>(
    table: ReadonlyMap<K, V> | undefined,
  ): ReadonlyMap<K, V> | undefined {
    if (!table) {
      return table;
    }
    let copy: Map<K, V> | undefined;
    for (const [key, value] of table) {
      const moved = this.#copies.get(key) as K | undefined;
      if (moved !== undefined && moved !== key) {
        copy ??= new Map(table);
        copy.set(moved, value);
      }
    }
    return copy ?? table;
  }
}

const ASSEMBLE = Symbol('assemble');

/** Kinds that are module-scope declarations when reached through a reference */
export function isGlobalDecl(node: ir.IRNode): node is ir.RootNode {
  if (typeof node !== 'object') {
    return false;
  }
  const kind = node[0];
  return (
    (kind >= ir.overrideKind && kind <= ir.globalConstKind) ||
    (kind >= ir.fnKind && kind <= ir.aliasKind) ||
    kind === ir.structKind
  );
}
