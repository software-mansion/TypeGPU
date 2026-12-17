import { createRequire } from 'node:module';
import {
  parseSync,
  rawTransferSupported,
  visitorKeys,
  type Node,
  type Program,
  type Span,
} from 'oxc-parser';
import type { Context, Diagnostic, Edit, Flavor, Flavors } from './index.ts';
import { applyEdits } from './mapping.ts';

const experimentalRawTransfer = rawTransferSupported();
const require = createRequire(import.meta.url);

function visit(node: Node, callback: (node: Node, parent?: Node) => void, parent?: Node) {
  callback(node, parent);
  for (const key of visitorKeys[node.type] ?? []) {
    const value = node[key as keyof Node] as Node | (Node | null)[] | null;
    if (Array.isArray(value)) {
      for (const child of value) if (child) visit(child, callback, node);
    } else if (value) visit(value, callback, node);
  }
}

// Oxc's TypeScript ESTree output supplies the ranges and child keys needed
// by the scope manager. Only load it for files with actual macro imports.
function bindings(program: Program) {
  const {
    analyze,
  }: typeof import('@typescript-eslint/scope-manager') = require('@typescript-eslint/scope-manager');
  const tree = program as unknown as Parameters<typeof analyze>[0];
  return analyze(tree, {
    sourceType: 'module',
    childVisitorKeys: visitorKeys,
    lib: [],
    jsxPragma: null,
  }).acquire(tree, true)?.set;
}

function within(edit: Edit, node: Span) {
  return (
    Number.isInteger(edit.start) &&
    Number.isInteger(edit.end) &&
    node.start <= edit.start &&
    edit.start <= edit.end &&
    edit.end <= node.end &&
    typeof edit.text === 'string'
  );
}

type Macro = NonNullable<Flavor['macros']>[string];

function macroReferences(
  program: Program,
  flavors: Flavors,
  active: Set<Flavor>,
  report: (span: Span, message: string) => void,
  emitEdits?: Edit[],
) {
  const references = new Map<number, { end: number; macro: Macro }>();
  let scope: ReturnType<typeof bindings>;
  for (const declaration of program.body) {
    if (declaration.type !== 'ImportDeclaration' || !declaration.source.value.endsWith('/$macro'))
      continue;
    const pkg = declaration.source.value.slice(0, -'/$macro'.length);
    const flavor = flavors.enabled.get(pkg);
    if (!flavor) {
      report(declaration.source, flavors.missingMacro(pkg));
      continue;
    }
    active.add(flavor);
    if (!declaration.specifiers.length || declaration.importKind === 'type') {
      report(declaration.source, 'Use named value imports from a macro module.');
      continue;
    }
    for (const spec of declaration.specifiers) {
      if (spec.type !== 'ImportSpecifier' || spec.importKind === 'type') {
        report(spec, 'Use named value imports from a macro module.');
        continue;
      }
      const name = spec.imported.type === 'Identifier' ? spec.imported.name : spec.imported.value;
      const macro = flavor.macros && Object.hasOwn(flavor.macros, name) && flavor.macros[name];
      if (!macro) {
        report(spec.imported, `Unknown macro "${name}" in "${pkg}".`);
        continue;
      }
      scope ??= bindings(program);
      const binding = scope?.get(spec.local.name);
      if (!binding) {
        report(spec.local, 'Could not resolve macro binding.');
        continue;
      }
      for (const { identifier } of binding.references) {
        const [start, end] = identifier.range;
        references.set(start, { end, macro });
      }
    }
    // Preserve the statement boundary if the import came after other code.
    emitEdits?.push({
      start: declaration.start,
      end: declaration.end,
      text: declaration === program.body[0] ? '' : ';',
    });
  }
  return references;
}

export function expand(source: string, context: Context, flavors: Flavors) {
  const edits: Edit[] = [];
  const diagnostics: Diagnostic[] = [];
  const active = new Set<Flavor>();
  const output = (program?: Program) => ({
    ...applyEdits(source, edits),
    diagnostics,
    edits,
    active,
    program,
  });
  const report = ({ start, end }: Span, messageText: string) => {
    diagnostics.push({ start, length: end - start, code: 1, messageText });
  };
  const options = { lang: context.lang, experimentalRawTransfer, range: true };
  const parsed = parseSync(context.fileName, source, options);
  const { program } = parsed;
  if (!program.body.length) {
    // Let TypeScript report syntax errors in an incomplete editor buffer.
    const error = parsed.errors[0];
    if (error && context.mode === 'emit')
      report(error.labels[0] ?? { start: 0, end: 0 }, error.message);
    return output();
  }

  const references = macroReferences(
    program,
    flavors,
    active,
    report,
    context.mode === 'emit' ? edits : undefined,
  );
  let statementStart = -1;
  let macroEnd = -1;
  visit(program, (node, parent) => {
    if (
      (node.type === 'ExportNamedDeclaration' ||
        node.type === 'ExportAllDeclaration' ||
        node.type === 'ImportExpression') &&
      node.source?.type === 'Literal' &&
      typeof node.source.value === 'string' &&
      node.source.value.endsWith('/$macro')
    ) {
      report(node.source, 'Macro modules require static named imports and cannot be re-exported.');
    } else if (
      node.type === 'ExpressionStatement' &&
      (parent?.type === 'Program' ||
        parent?.type === 'BlockStatement' ||
        parent?.type === 'SwitchCase' ||
        parent?.type === 'StaticBlock' ||
        parent?.type === 'TSModuleBlock')
    ) {
      statementStart = node.start;
    } else if (
      node.type === 'CallExpression' &&
      node.callee.type === 'Identifier' &&
      !node.optional
    ) {
      const ref = references.get(node.callee.start);
      if (!ref) return;
      references.delete(node.callee.start);
      if (node.start < macroEnd) {
        report(node, 'Nested macro calls are unsupported.');
        return;
      }
      macroEnd = node.end;
      // Preserve the import and signature for the language service. Emit
      // wraps replacements for precedence, guarding against ASI at the
      // start of a statement list item (but never in e.g. an if body).
      if (context.mode === 'emit') {
        try {
          const value = ref.macro(node, { ...context, source });
          const prefix = statementStart === node.start ? ';(' : '(';
          edits.push({ start: node.start, end: node.end, text: prefix + value + ')' });
        } catch (error) {
          report(node, error instanceof Error ? error.message : String(error));
        }
      }
    }
    if (
      (node.type !== 'FunctionDeclaration' &&
        node.type !== 'FunctionExpression' &&
        node.type !== 'ArrowFunctionExpression') ||
      node.body?.type !== 'BlockStatement'
    )
      return;
    for (const stmt of node.body.body) {
      if (stmt.type !== 'ExpressionStatement' || stmt.directive == null) break;
      const name = stmt.directive;
      const flavor = flavors.directives.get(name);
      if (!flavor) {
        const message = flavors.missingDirective(name);
        if (message) report(stmt.expression, message);
        continue;
      }
      active.add(flavor);
      try {
        const local = flavor.directives?.[name]?.(node, { ...context, source }) ?? [];
        if (!local.every((edit) => within(edit, node)))
          throw new Error('Edits must stay inside the function.');
        edits.push(...local);
      } catch (error) {
        report(stmt.expression, error instanceof Error ? error.message : String(error));
      }
    }
  });

  for (const [start, { end }] of references) {
    report(
      { start, end },
      'Macros can only be called directly. Passing or re-exporting a macro is unsupported.',
    );
  }

  edits.sort((a, b) => a.start - b.start || a.end - b.end);
  let lastEnd = 0;
  for (const edit of edits) {
    if (edit.start < lastEnd) {
      report(edit, 'Overlapping macro edits are unsupported.');
      edits.length = 0;
      break;
    }
    lastEnd = edit.end;
  }
  return output(program);
}
