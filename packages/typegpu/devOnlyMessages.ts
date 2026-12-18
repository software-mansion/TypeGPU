// Makes the text of error messages development-only in the built package.
//
// `new SomeError(message)`, `super(message)` in a class that extends an error,
// `invariant(condition, message)` and calls of a module's own message helpers become
// `new SomeError(process.env.NODE_ENV !== 'production' ? message : '')`. A bundler that replaces
// `process.env.NODE_ENV` drops the text together with everything only the text used. The error
// is still thrown, with its class and its stack.
//
// The guard is narrower than `DEV`: only an explicit production build loses the text. A script
// run without `NODE_ENV` keeps it.
//
// Usage: `node devOnlyMessages.ts <dist directory>`, or `devOnlyMessages(code)`.

import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';

/** Errors whose first argument is a cause, not a message */
const wrappers = new Set(['ResolutionError', 'ExecutionError']);

function isErrorName(node: ts.Expression, file: ts.SourceFile): boolean {
  const name = node.getText(file);
  return name.endsWith('Error') && !wrappers.has(name);
}

const guardExpression = `process.env.NODE_ENV !== "production"`;

/**
 * @param code a built ES module
 * @returns the module with its message arguments kept out of production builds
 */
export function devOnlyMessages(code: string): string {
  const file = ts.createSourceFile(
    'module.js',
    code,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  );
  const spans: [from: number, to: number][] = [];

  function guard(arg: ts.Expression | undefined): void {
    if (
      !arg ||
      // A message that is passed through, a cause, an options bag
      ts.isIdentifier(arg) ||
      ts.isPropertyAccessExpression(arg) ||
      ts.isObjectLiteralExpression(arg) ||
      ts.isSpreadElement(arg) ||
      arg.kind === ts.SyntaxKind.ThisKeyword
    ) {
      return;
    }
    spans.push([arg.getStart(file), arg.end]);
  }

  // A function of this module that hands one of its parameters to an error (`fail(message)`):
  // the argument in that position is the message
  const helpers = new Map<string, number>();
  function findHelpers(node: ts.Node): void {
    if (ts.isFunctionDeclaration(node) && node.name && node.body) {
      const name = node.name.text;
      const params = node.parameters.map((param) => param.name.getText(file));
      const scan = (inner: ts.Node): void => {
        if (ts.isNewExpression(inner) && isErrorName(inner.expression, file)) {
          const arg = inner.arguments?.[0];
          const index = arg && ts.isIdentifier(arg) ? params.indexOf(arg.text) : -1;
          if (index >= 0) helpers.set(name, index);
        }
        ts.forEachChild(inner, scan);
      };
      scan(node.body);
    }
    ts.forEachChild(node, findHelpers);
  }
  findHelpers(file);

  function visit(node: ts.Node, inError: boolean): void {
    if (ts.isClassLike(node)) {
      const base = node.heritageClauses?.[0]?.types[0]?.expression;
      inError = !!base && base.getText(file).endsWith('Error');
    } else if (ts.isNewExpression(node)) {
      if (isErrorName(node.expression, file)) guard(node.arguments?.[0]);
    } else if (ts.isCallExpression(node)) {
      const callee = node.expression;
      if (callee.kind === ts.SyntaxKind.SuperKeyword) {
        if (inError) guard(node.arguments[0]);
      } else if (ts.isIdentifier(callee)) {
        const index = callee.text === 'invariant' ? 1 : helpers.get(callee.text);
        if (index !== undefined) guard(node.arguments[index]);
      }
    }
    ts.forEachChild(node, (child) => visit(child, inError));
  }
  visit(file, false);
  if (spans.length === 0) return code;

  // A message inside a message is covered by the outer guard
  spans.sort((a, b) => a[0] - b[0]);
  let out = '';
  let end = 0;
  for (const [from, to] of spans) {
    if (from < end) continue;
    out += `${code.slice(end, from)}(${guardExpression} ? (${code.slice(from, to)}) : "")`;
    end = to;
  }
  return out + code.slice(end);
}

/** Rewrites every module under `dist` in place. Returns how many changed. */
export function devOnlyMessagesIn(dist: string): number {
  let count = 0;
  for (const name of readdirSync(dist, { recursive: true, encoding: 'utf8' })) {
    const path = join(dist, name);
    if (!path.endsWith('.js')) continue;
    const code = readFileSync(path, 'utf8');
    const guarded = devOnlyMessages(code);
    if (guarded !== code) {
      writeFileSync(path, guarded);
      count++;
    }
  }
  return count;
}

if (process.argv[1] === import.meta.filename) {
  const dist = process.argv[2];
  if (!dist) throw new Error('Usage: node devOnlyMessages.ts <dist directory>');
  console.log(`Error messages are development-only in ${devOnlyMessagesIn(dist)} modules`);
}
