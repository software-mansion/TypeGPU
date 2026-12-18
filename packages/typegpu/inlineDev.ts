// Spells out `DEV` at every place a built module reads it.
//
// `DEV` lives in `shared/env.js` and is imported where it is needed. Rolldown and Rollup fold a
// constant across modules, esbuild does not: there every `if (DEV)` branch stays in a production
// bundle. With the expression written at the use site, any bundler that replaces
// `process.env.NODE_ENV` can drop the branch.
//
// Usage: `node inlineDev.ts <dist directory>`, or `inlineDev(code)`.

import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';

/** The value of `DEV` in `src/shared/env.ts` */
const expression = `(process.env.NODE_ENV === "development" || process.env.NODE_ENV === "test")`;

/**
 * @param code a built ES module
 * @returns the module with its import of `DEV` removed and every read of it spelled out
 */
export function inlineDev(code: string): string {
  if (!code.includes('DEV')) return code;
  const file = ts.createSourceFile(
    'module.js',
    code,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  );

  // Only a module that imports nothing but `DEV` from the environment module is rewritten
  const declaration = file.statements.find(
    (statement): statement is ts.ImportDeclaration =>
      ts.isImportDeclaration(statement) &&
      ts.isStringLiteral(statement.moduleSpecifier) &&
      statement.moduleSpecifier.text.endsWith('/env.js') &&
      /^\{\s*DEV\s*\}$/.test(statement.importClause?.namedBindings?.getText(file) ?? ''),
  );
  if (!declaration) return code;

  // The import goes together with its line break
  const importEnd = declaration.end + (code[declaration.end] === '\n' ? 1 : 0);
  const edits: [from: number, to: number, text: string][] = [
    [declaration.getFullStart(), importEnd, ''],
  ];
  function visit(node: ts.Node): void {
    if (node === declaration) return;
    if (ts.isIdentifier(node) && node.text === 'DEV') {
      const parent = node.parent;
      const isName =
        (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
        (ts.isPropertyAssignment(parent) && parent.name === node);
      if (ts.isShorthandPropertyAssignment(parent)) {
        edits.push([node.getStart(file), node.end, `DEV: ${expression}`]);
      } else if (!isName) {
        edits.push([node.getStart(file), node.end, expression]);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(file);

  let out = code;
  for (const [from, to, text] of edits.toSorted((a, b) => b[0] - a[0])) {
    out = out.slice(0, from) + text + out.slice(to);
  }
  return out;
}

/** Rewrites every module under `dist` in place. Returns how many changed. */
export function inlineDevIn(dist: string): number {
  let count = 0;
  for (const name of readdirSync(dist, { recursive: true, encoding: 'utf8' })) {
    const path = join(dist, name);
    if (!path.endsWith('.js')) continue;
    const code = readFileSync(path, 'utf8');
    const inlined = inlineDev(code);
    if (inlined !== code) {
      writeFileSync(path, inlined);
      count++;
    }
  }
  return count;
}

if (process.argv[1] === import.meta.filename) {
  const dist = process.argv[2];
  if (!dist) throw new Error('Usage: node inlineDev.ts <dist directory>');
  console.log(`DEV is spelled out in ${inlineDevIn(dist)} modules`);
}
