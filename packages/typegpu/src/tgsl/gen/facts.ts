import * as ir from '../../wgsir/index.ts';
import { forEachChild } from '../../wgsir/meta.ts';
import type { Origin } from '../../data/snippet.ts';
import type { Value } from './value.ts';

/**
 * Facts that a node can't carry (decision 3). They live on the binding of a declaration in the
 * function being generated, keyed by the declaration node (a reference is its declaration node,
 * so `scope.flags(expr)` works on a reference directly). Nothing is stored per expression.
 */

/** A pointer parameter used as its pointee: `p.x` for `p: ptr<function, S>`. Typing gets it as an argument. */
export const IMPLICIT_PTR = 1;
/** A local that aliases a reference instead of holding a copy: `const p = particles[i]` of a struct. */
export const ALIAS = 2;
/** A local that holds a copy it owns, even though its initializer was a reference (`std.copy`, a constructor). */
export const OWNS_COPY = 4;
/** A parameter whose argument is passed by reference (a pointer the callee may write through). */
export const BORROWED = 8;
/** A local written after its declaration. A `let` that gets this fact is patched into a `var`. */
export const MUTATED = 16;

/** The function being generated: its bindings, their facts, and what `return` statements found. */
export class FnScope {
  /** Bindings visible in each block, innermost last */
  readonly blocks: Map<string, Value>[] = [new Map()];
  readonly #flags = new Map<ir.ValueDecl, number>();
  readonly #origins = new Map<ir.ValueDecl, Origin>();
  /** Types of `return` values, used to infer the return type when the shell doesn't give one */
  readonly returnTypes: ir.TypeNode[] = [];

  constructor(
    /** The declared return type, `undefined` while it is being inferred */
    readonly returnType: ir.TypeNode | undefined,
    /** What identifiers that aren't locals or parameters refer to */
    readonly externals: Readonly<Record<string, unknown>>,
  ) {}

  lookup(id: string): Value | undefined {
    for (let i = this.blocks.length - 1; i >= 0; i--) {
      const found = (this.blocks[i] as Map<string, Value>).get(id);
      if (found !== undefined) {
        return found;
      }
    }
    return undefined;
  }

  define(id: string, value: Value): void {
    (this.blocks[this.blocks.length - 1] as Map<string, Value>).set(id, value);
  }

  pushBlock(): void {
    this.blocks.push(new Map());
  }

  popBlock(): void {
    this.blocks.pop();
  }

  flags(decl: ir.ExprNode): number {
    return ir.isValueDecl(decl) ? (this.#flags.get(decl) ?? 0) : 0;
  }

  setFlags(decl: ir.ValueDecl, flags: number): void {
    this.#flags.set(decl, (this.#flags.get(decl) ?? 0) | flags);
  }

  /** Records where a local's value comes from. Only locals need it, everything else is derived. */
  setOrigin(decl: ir.LocalDecl | ir.ParamDecl, origin: Origin): void {
    this.#origins.set(decl, origin);
  }

  recordedOrigin(decl: ir.ValueDecl): Origin | undefined {
    return this.#origins.get(decl);
  }
}

const addressSpaceOrigins: Record<string, Origin> = {
  uniform: 'uniform',
  workgroup: 'workgroup',
  private: 'private',
  handle: 'handle',
  immediate: 'immediate',
};

/**
 * Where a value comes from, derived from its node: globals by address space, parameters,
 * members, indexing and single-component swizzles from what they access. Locals answer what was
 * recorded on their binding.
 */
export function originOf(scope: FnScope | undefined, node: ir.ExprNode): Origin {
  switch (node[0]) {
    case ir.literalKind:
    case ir.globalConstKind:
    case ir.constKind:
    case ir.overrideKind:
      return 'constant';
    case ir.globalVarKind: {
      const space = node[5];
      if (space === 'storage') {
        return node[6] === 'read' ? 'readonly' : 'mutable';
      }
      return addressSpaceOrigins[space] ?? 'runtime';
    }
    case ir.paramKind:
      return (
        scope?.recordedOrigin(node) ??
        ((node[1] as ir.IRNode as readonly number[])[0] === ir.ptrKind ? 'function' : 'argument')
      );
    case ir.letKind:
    case ir.varKind:
      return scope?.recordedOrigin(node) ?? (node[0] === ir.varKind ? 'function' : 'runtime');
    case ir.memberKind:
    case ir.indexKind:
      return originOf(scope, node[2]);
    case ir.swizzleKind:
      return node[3].length === 1 ? originOf(scope, node[2]) : 'runtime';
    default:
      return 'runtime';
  }
}

/**
 * Builtins whose call is an effect in itself (`atomicAdd`, `workgroupBarrier`, `discard`-like
 * lowerings). Filled by the typed-call choke point from the `sideEffects` bit of std descriptors.
 */
export const effectfulBuiltins = new Set<string>();

/**
 * Whether evaluating `node` may have side effects. Asked only where an expression is omitted,
 * duplicated or reordered. Calls to user functions and raw code count as effectful, references
 * stop the walk.
 */
export function mayHaveSideEffects(node: ir.ExprNode): boolean {
  const kind = node[0];
  if (kind === ir.callKind || kind === ir.rawExprKind) {
    return true;
  }
  if (kind === ir.builtinCallKind && effectfulBuiltins.has(node[2])) {
    return true;
  }
  if (ir.isValueDecl(node)) {
    return false;
  }
  let found = false;
  forEachChild(node, (child) => {
    if (!found && ir.isExpr(child) && mayHaveSideEffects(child)) {
      found = true;
    }
  });
  return found;
}
