import type { Binding, NodePath } from '@babel/traverse';
import * as t from '@babel/types';

/**
 * A transformed function declaration becomes a `let`, which unlike a function declaration can't be
 * accessed before it's defined. Its initializer doesn't access anything else (the function body
 * only runs when called, and externals are lazy), so it can be defined anywhere before the first
 * statement that may access it while running.
 *
 * Maps each transformed function declaration to that statement, if it comes before the declaration.
 * Function declarations without one can stay where they are.
 */
export type HoistTargets = WeakMap<t.FunctionDeclaration, t.Statement>;

type Scope = NodePath<t.BlockStatement | t.Program>;

/** A function declaration that is a statement of the scope, possibly exported */
interface ScopeInfo {
  /** The position of each statement of the scope */
  indices: Map<t.Node, number>;
  declared: Map<t.FunctionDeclaration, DeclaredFunction>;
}

interface DeclaredFunction {
  binding: Binding;
  /** The earliest statement that accesses it directly, outside of any declared function */
  directAccess: number;
  /** The declared functions it accesses, which can then run whenever it runs */
  accesses: DeclaredFunction[];
  firstAccess: number;
}

function getStatementFunction(statement: t.Statement): t.FunctionDeclaration | undefined {
  const declaration =
    t.isExportNamedDeclaration(statement) || t.isExportDefaultDeclaration(statement)
      ? statement.declaration
      : statement;
  return t.isFunctionDeclaration(declaration) && declaration.id ? declaration : undefined;
}

/**
 * Computes when each function declared in the scope may first be accessed, as the index of a
 * statement of the scope, or Infinity.
 */
function computeFirstAccesses(scope: Scope): ScopeInfo {
  const body = scope.node.body;
  const indices = new Map<t.Node, number>(body.map((statement, index) => [statement, index]));
  const declared = new Map<t.FunctionDeclaration, DeclaredFunction>();

  for (const statement of body) {
    const fn = getStatementFunction(statement);
    const binding = fn?.id && scope.scope.getBinding(fn.id.name);
    if (fn && binding?.path.node === fn) {
      declared.set(fn, { binding, directAccess: Infinity, accesses: [], firstAccess: Infinity });
    }
  }

  for (const target of declared.values()) {
    const references = [...target.binding.referencePaths, ...target.binding.constantViolations];
    for (const reference of references) {
      // `export { f }` is a live binding, it doesn't access `f`
      if (reference.parentPath?.isExportSpecifier()) {
        continue;
      }

      // Walking up to the statement of the scope that contains the reference
      let current: NodePath = reference;
      while (current.parentPath && current.parentPath.node !== scope.node) {
        current = current.parentPath;
      }
      const index = current.parentPath ? indices.get(current.node) : undefined;
      if (index === undefined) {
        // Not in the scope, should not happen. The top of the scope is always safe.
        target.directAccess = 0;
        continue;
      }

      // A reference in a declared function only runs when that function is called, which can
      // happen before its declaration. Any other function could be called while the statement
      // runs, e.g. a callback, so the statement accesses it directly.
      const callerFn = getStatementFunction(body[index] as t.Statement);
      const caller = callerFn && declared.get(callerFn);
      if (!caller) {
        target.directAccess = Math.min(target.directAccess, index);
      } else if (caller !== target) {
        caller.accesses.push(target);
      }
    }
  }

  // A function may first be accessed at the earliest direct access of any declared function that
  // leads to it. Starting from the earliest ones, each function is visited once.
  const sources = [...declared.values()]
    .filter((fn) => fn.directAccess !== Infinity)
    .toSorted((a, b) => a.directAccess - b.directAccess);
  const visited = new Set<DeclaredFunction>();
  for (const source of sources) {
    const stack = [source];
    while (stack.length > 0) {
      const fn = stack.pop() as DeclaredFunction;
      if (visited.has(fn)) {
        continue;
      }
      visited.add(fn);
      fn.firstAccess = source.directAccess;
      stack.push(...fn.accesses);
    }
  }

  return { indices, declared };
}

/**
 * Returns the statement before which a transformed function declaration has to be moved, if any.
 * It relies on the original AST and its bindings, so each scope has to be resolved before it's
 * transformed.
 */
export function createHoistTargetResolver(
  getScope: (path: NodePath<t.FunctionDeclaration>) => Scope | undefined,
  getFirstStatement: (path: NodePath<t.FunctionDeclaration>) => t.Statement,
): (path: NodePath<t.FunctionDeclaration>) => t.Statement | undefined {
  const scopes = new Map<t.Node, ScopeInfo>();

  return (path) => {
    const scope = path.node.id ? getScope(path) : undefined;
    if (!scope) {
      return undefined;
    }

    let info = scopes.get(scope.node);
    if (!info) {
      info = computeFirstAccesses(scope);
      scopes.set(scope.node, info);
    }

    // Not being a statement of the scope (e.g. in a `switch` case), it's moved to the top
    const first = info.declared.get(path.node)?.firstAccess ?? 0;
    const ownIndex = info.indices.get(getFirstStatement(path)) ?? -1;
    return first < ownIndex ? scope.node.body[first] : undefined;
  };
}

/** Resolves all transformed function declarations up front, for when the AST changes as they are */
export function computeHoistTargets(
  program: NodePath<t.Program>,
  shouldTransform: (path: NodePath<t.FunctionDeclaration>) => boolean,
  resolve: (path: NodePath<t.FunctionDeclaration>) => t.Statement | undefined,
): HoistTargets {
  const targets: HoistTargets = new WeakMap();
  program.traverse({
    FunctionDeclaration(path) {
      const target = shouldTransform(path) ? resolve(path) : undefined;
      if (target) {
        targets.set(path.node, target);
      }
    },
  });
  return targets;
}
