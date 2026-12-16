import { type ResolvedSnippet, rsnip } from '../../data/snippet.ts';
import { Void } from '../../data/wgslTypes.ts';
import * as wgsir from '../../wgsir/index.ts';
import { Probe } from './probe.ts';

/**
 * Declarations that become part of the module as soon as generation reaches them, even if
 * nothing ends up referencing them (`tgpu['~unstable'].declare` is documented as included
 * whenever something that uses it is resolved, and the use can be folded away, e.g. in
 * `fnUsingDeclare().length`). A probe, so that it's replayed when a cached item is reused.
 */
export const explicitRootProbe = new Probe<wgsir.GlobalDecl>();

/**
 * The explicit roots reported while a declaration was generated. No node of the declaration
 * references them, so whoever takes the declaration without the module it was generated for
 * (a record of a link) has to take them along.
 */
export const includedWith = new WeakMap<object, readonly wgsir.GlobalDecl[]>();

/**
 * Resources that stand for several declarations at once (the array passed to `tgpu.resolve`,
 * pipelines) resolve to a block of `use` statements, one per declaration, optionally followed by
 * the raw `tgpu.resolve` template. It's cached like any other resolved snippet, and never reaches
 * a flattener: the top-level resolution unpacks it into a module with {@link moduleOf}.
 */
export function rootsSnippet(
  nodes: readonly wgsir.Node[],
  template?: wgsir.RawParts,
): ResolvedSnippet {
  const statements: wgsir.Stmt[] = [];
  for (const node of nodes) {
    collectDeclarations(node, (decl) => statements.push([wgsir.useKind, decl]));
  }
  if (template !== undefined) {
    statements.push([wgsir.rawStmtKind, template]);
  }
  return rsnip([wgsir.blockKind, statements], Void, /* origin */ 'runtime');
}

/**
 * Builds the module out of whatever the top-level item resolved to. `explicitRoots` come
 * after the roots that `node` stands for, so that the ones that are referenced anyway keep
 * their place in the output. They also come after the declarations of a template (named in
 * the order they occur in it, like resolution used to), which then have to be roots too.
 */
export function moduleOf(
  node: wgsir.Node,
  enables: readonly string[],
  explicitRoots: Iterable<wgsir.GlobalDecl> = [],
): wgsir.Module {
  const roots: wgsir.GlobalDecl[] = [];
  let template: wgsir.RawParts | undefined;

  const visit = (decl: wgsir.GlobalDecl) => {
    if (!roots.includes(decl)) {
      roots.push(decl);
    }
  };

  if (typeof node === 'object' && node[0] === wgsir.blockKind) {
    for (const statement of node[1]) {
      if (typeof statement !== 'object') {
        continue;
      }
      if (statement[0] === wgsir.useKind) {
        visit(statement[1]);
      } else if (statement[0] === wgsir.rawStmtKind) {
        template = statement[1];
      }
    }
  } else {
    collectDeclarations(node, visit);
  }
  const explicit = [...explicitRoots];
  if (template && explicit.length > 0) {
    collectDeclarations(template, visit);
  }
  for (const decl of explicit) {
    visit(decl);
  }

  return template === undefined ? { roots, enables } : { roots, enables, template };
}

export function isGlobalDecl(node: wgsir.IRNode): node is wgsir.GlobalDecl {
  if (typeof node !== 'object') {
    return false;
  }
  const kind = node[0];
  return (
    kind === wgsir.fnKind ||
    kind === wgsir.rawDeclKind ||
    kind === wgsir.globalVarKind ||
    kind === wgsir.globalConstKind ||
    kind === wgsir.overrideKind ||
    kind === wgsir.structKind
  );
}

/**
 * Calls `visit` with every module-scope declaration that `node` references (or is),
 * without looking into the declarations themselves. Resolving `d.arrayOf(Boid, 4)` on its own
 * used to declare `Boid`, so types are searched for the structs they contain.
 */
export function collectDeclarations(node: unknown, visit: (decl: wgsir.GlobalDecl) => void): void {
  if (!Array.isArray(node)) {
    return;
  }
  if (typeof node[0] === 'number') {
    if (node[0] === wgsir.intrinsicTypeKind) {
      // Part of the language, never declared
      return;
    }
    const irNode = node as unknown as wgsir.IRNode;
    if (isGlobalDecl(irNode)) {
      visit(irNode);
      return;
    }
  }
  for (const operand of node) {
    collectDeclarations(operand, visit);
  }
}
