// An oracle for the records of a flattening, independent of the shared pass: each declaration's
// direct dependencies and its f16 need come from a fresh walk of that declaration alone, and no
// local of a function may be named like a global the function references.
import * as ir from '../../../src/wgsir/index.ts';
import { forEachChild } from '../../../src/wgsir/meta.ts';
import type { FlattenResult } from '../../../src/wgsir/flatten/shared.ts';
import { tokenize } from '../../../src/wgsir/tokenize.ts';

function isGlobal(node: ir.IRNode): node is ir.RootNode {
  if (typeof node !== 'object') return false;
  const kind = node[0];
  return (
    kind === ir.overrideKind ||
    kind === ir.globalVarKind ||
    kind === ir.globalConstKind ||
    kind === ir.fnKind ||
    kind === ir.rawDeclKind ||
    kind === ir.aliasKind ||
    kind === ir.structKind
  );
}

function references(decl: ir.RootNode): { deps: ir.RootNode[]; f16: boolean } {
  const deps: ir.RootNode[] = [];
  const seen = new Set<object>();
  let f16 = false;
  const visit = (node: ir.Node) => {
    if (typeof node !== 'object') {
      if (node === ir.f16) f16 = true;
      return;
    }
    if (isGlobal(node)) {
      if (!deps.includes(node)) deps.push(node);
      return;
    }
    if (seen.has(node)) return;
    seen.add(node);
    const kind = node[0];
    if (kind === ir.intrinsicTypeKind) return;
    if (kind === ir.useKind) {
      visit(node[1]);
      return;
    }
    forEachChild(node, visit);
  };
  forEachChild(decl, visit);
  return { deps, f16 };
}

/** Names a function's code declares: parameters and `let`, `var` and `const` locals */
function localNames(code: string): Set<string> {
  const tokens = [...tokenize(code)];
  const names = new Set<string>();
  let depth = 0;
  let inParams = false;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i] as (typeof tokens)[number];
    const next = tokens[i + 1];
    if (token.text === 'fn' && depth === 0) inParams = true;
    if (token.text === '(') depth++;
    if (token.text === ')' && --depth === 0) inParams = false;
    if (inParams && depth === 1 && token.kind === 'ident' && next?.text === ':') {
      names.add(token.text);
    }
    if ((token.text === 'let' || token.text === 'var' || token.text === 'const') && depth === 0) {
      // `var<function> x` doesn't occur, locals are printed `var x`
      if (next?.kind === 'ident') names.add(next.text);
    }
  }
  return names;
}

/** Problems with the records of a flattening into a fresh state, `[]` when there are none */
export function recordProblems(result: FlattenResult): string[] {
  const problems: string[] = [];
  const names = new Map(result.declarations.map((d) => [d.node, d.name]));
  for (const { node, name, code, deps, enables } of result.declarations) {
    const expected = references(node);
    const label = name ?? code.slice(0, 40);
    const got = deps.map((d) => names.get(d) ?? '?');
    const want = expected.deps.map((d) => names.get(d) ?? '?');
    if (deps.length !== expected.deps.length || deps.some((d, i) => d !== expected.deps[i])) {
      problems.push(`${label}: deps [${got.join(', ')}], expected [${want.join(', ')}]`);
    }
    if (expected.f16 !== enables.includes('f16')) {
      problems.push(`${label}: f16 ${expected.f16 ? 'missing from' : 'wrongly in'} enables`);
    }
    if (node[0] === ir.fnKind) {
      const locals = localNames(code.slice(code.indexOf('fn ')));
      for (const dep of deps) {
        const depName = names.get(dep);
        if (depName && locals.has(depName)) {
          problems.push(`${label}: a local is named like the global '${depName}' it references`);
        }
      }
    }
  }
  return problems;
}
