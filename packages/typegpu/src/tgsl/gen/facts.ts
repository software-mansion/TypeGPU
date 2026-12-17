import * as ir from '../../wgsir/index.ts';
import type { Origin } from '../../data/snippet.ts';
import type * as tinyest from 'tinyest';
import type { Generator } from './generator.ts';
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
  readonly #origins = new Map<ir.ValueDecl | ir.RawExprNode, Origin>();
  /** Types of `return` values, used to infer the return type when the shell doesn't give one */
  readonly returnTypes: ir.TypeNode[] = [];
  /** Builtin names with effectful descriptors used in this function. */
  readonly effectfulBuiltins = new Set<string>();
  /**
   * `return` statements of a function whose return type is inferred. Their values are converted
   * to the return type once it is known, while the function is still being generated.
   */
  readonly returns: ir.ReturnNode[] = [];
  /**
   * Unrolled loops around the statement being generated, where `break` and `continue` can't be
   * written. A loop that isn't unrolled resets it for its body.
   */
  unrolling = 0;
  /** Unroll depth at the closest switch. Its breaks belong to that switch. */
  switchDepth = 0;

  /** The declared return type, `undefined` while it is being inferred */
  readonly returnType: ir.TypeNode | undefined;
  /** What identifiers that aren't locals or parameters refer to */
  readonly externals: Readonly<Record<string, unknown>>;

  /** Whether the function is an entry point, whose parameters are its own to return */
  readonly isEntry: boolean;

  constructor(
    returnType: ir.TypeNode | undefined,
    externals: Readonly<Record<string, unknown>>,
    isEntry = false,
  ) {
    this.returnType = returnType;
    this.externals = externals;
    this.isEntry = isEntry;
  }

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
    const all = (this.#flags.get(decl) ?? 0) | flags;
    this.#flags.set(decl, all);
    if (
      flags & MUTATED &&
      decl[0] === ir.letKind &&
      !(all & ALIAS) &&
      this.#origins.get(decl) === 'local-def'
    ) {
      // A `let` holding a value of its own (a JavaScript `let`, or a `const` of a struct, array
      // or vector) becomes a `var`. The local belongs to the function still being generated and
      // nothing else holds it yet, the one exception to "nodes are never patched" (decision 7).
      (decl as unknown as unknown[])[0] = ir.varKind;
    }
  }

  /**
   * Records that the memory `target` reads is written or has its address taken: the local it
   * belongs to gets `MUTATED`. Writing through a pointer leaves the pointer alone.
   */
  markWritten(target: ir.ExprNode): void {
    let root = target;
    while (root[0] === ir.memberKind || root[0] === ir.indexKind || root[0] === ir.swizzleKind) {
      root = root[2];
    }
    if (ir.isLocalDecl(root)) {
      this.setFlags(root, MUTATED);
    }
  }

  /** Records where a local's value comes from. Raw expressions can also supply an explicit origin. */
  setOrigin(decl: ir.LocalDecl | ir.ParamDecl | ir.RawExprNode, origin: Origin): void {
    this.#origins.set(decl, origin);
  }

  recordedOrigin(decl: ir.ValueDecl | ir.RawExprNode): Origin | undefined {
    return this.#origins.get(decl);
  }

  /** The value of `return <node>` when the function builds it itself (an entry's automatic output) */
  autoReturn(_g: Generator, _node: tinyest.Expression): ir.ExprNode | undefined {
    return undefined;
  }
}

const addressSpaceOrigins: Record<string, Origin> = {
  uniform: 'uniform',
  workgroup: 'workgroup',
  private: 'private',
  handle: 'handle',
  immediate: 'immediate',
};

/** Origins that are values, not references to memory */
export function isValueOrigin(origin: Origin): boolean {
  return origin === 'runtime' || origin === 'constant';
}

export function isConstantOrigin(origin: Origin): boolean {
  return origin === 'constant' || origin === 'constant-immutable-def';
}

function memoryOrigin(space: ir.AddressSpace, access: ir.AccessMode | undefined): Origin {
  if (space === 'storage') return access === 'read' ? 'readonly' : 'mutable';
  return addressSpaceOrigins[space] ?? 'runtime';
}

/**
 * Where a value comes from, derived from its node: globals by address space, parameters,
 * members, indexing and single-component swizzles from what they access. Locals answer what was
 * recorded on their binding.
 */
export function originOf(scope: FnScope | undefined, node: ir.ExprNode): Origin {
  switch (node[0]) {
    case ir.literalKind:
    case ir.constKind:
    case ir.overrideKind:
      return 'constant';
    case ir.globalConstKind:
      // `tgpu.const` values are frozen in JavaScript too
      return 'constant-immutable-def';
    case ir.globalVarKind:
      return memoryOrigin(node[5], node[6]);
    case ir.builtinCallKind: {
      // A buffer view points into the original storage, including through a local alias.
      const type = node[1];
      return typeof type === 'object' && type[0] === ir.ptrKind
        ? memoryOrigin(type[1], type[3])
        : 'runtime';
    }
    case ir.rawExprKind:
      return scope?.recordedOrigin(node) ?? 'runtime';
    case ir.paramKind:
      return (
        scope?.recordedOrigin(node) ??
        ((node[1] as ir.IRNode as readonly number[])[0] === ir.ptrKind ? 'function' : 'argument')
      );
    case ir.letKind:
    case ir.varKind:
      return scope?.recordedOrigin(node) ?? (node[0] === ir.varKind ? 'function' : 'runtime');
    case ir.memberKind:
      return originOf(scope, node[2]);
    case ir.indexKind: {
      const origin = originOf(scope, node[2]);
      if (isConstantOrigin(originOf(scope, node[3]))) {
        return origin;
      }
      // WGSL doesn't treat a constant indexed with a runtime index as a constant anymore
      return origin === 'constant-immutable-def'
        ? 'runtime-immutable-def'
        : origin === 'constant'
          ? 'runtime'
          : origin;
    }
    case ir.swizzleKind: {
      const origin = originOf(scope, node[2]);
      // Several components are a new vector, constant only when the vector is
      if (node[3].length === 1) {
        return origin;
      }
      return isConstantOrigin(origin) ? 'constant' : 'runtime';
    }
    case ir.unaryKind:
      // A pointer and what it points to come from the same place
      return node[2] === '*' || node[2] === '&' ? originOf(scope, node[3]) : 'runtime';
    case ir.constructKind:
      return node[2].every((arg) => isConstantOrigin(originOf(scope, arg)))
        ? 'constant'
        : 'runtime';
    default:
      return 'runtime';
  }
}
