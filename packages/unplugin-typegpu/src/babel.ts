import type { NodePath, TraverseOptions } from '@babel/traverse';
import defu from 'defu';
import type { Externals } from 'tinyest-for-wgsl';
import * as t from '@babel/types';
import type { EncodedSourceMap } from '@jridgewell/trace-mapping';
import { METADATA_FORMAT_VERSION } from './core/version.ts';
import {
  type PluginState,
  type PluginTranspilationResult,
  checkOpts,
  defaultOptions,
  fallbackSourceTracker,
  functionVisitor,
  getBlockScope,
  getOverloadSignatures,
  isTrailingCommentOf,
  initPluginState,
  pureComments,
  originalMappingFor,
} from './core/common.ts';
import type { FunctionAst, FunctionExternals } from './core/embeddedMetadata.ts';
import { createFilterForId } from './core/filter.ts';

function i(identifier: string): t.Identifier {
  return t.identifier(identifier);
}

function externalsToNode(externals: Externals): t.Expression {
  return t.objectExpression(
    Array.from(externals, ([key, value]) => {
      const chain = value.split('.');
      if (!chain[0]) {
        throw new Error('Internal error, expected chain to not be empty');
      }
      const base = chain[0] === 'this' ? t.thisExpression() : i(chain[0]);
      const propAccess = chain
        .slice(1)
        .reduce<t.Expression>((obj, prop) => t.memberExpression(obj, t.identifier(prop)), base);

      return t.objectProperty(
        t.stringLiteral(key),
        t.arrowFunctionExpression([], propAccess),
        false,
      );
    }),
  );
}

/**
 * The comments that a declaration hoisted by `assignMetadata` took over from the statement that was
 * first in its scope, as opposed to its own docs.
 */
const takenOverComments = new WeakMap<t.Node, t.Comment[]>();

function assignMetadata(
  this: PluginState,
  path: NodePath<t.FunctionDeclaration | t.ArrowFunctionExpression | t.FunctionExpression>,
  name: string | undefined,
  ast: PluginTranspilationResult,
): void {
  const filename = this.opts.unstable_sourceMaps && this.sourceTracker?.filename(path.node);

  const metadata = t.objectExpression([
    t.objectProperty(i('v'), t.numericLiteral(METADATA_FORMAT_VERSION)),
    t.objectProperty(i('name'), t.valueToNode(name)),
    t.objectProperty(i('ast'), t.valueToNode({ params: ast.params, body: ast.body })),
    t.objectProperty(i('externals'), externalsToNode(ast.externalNames)),
    ...(filename ? [t.objectProperty(i('filename'), t.stringLiteral(filename))] : []),
  ]);

  let expression: t.Expression;
  const visibility = t.isFunctionDeclaration(path.node)
    ? getBlockScope(path as NodePath<t.FunctionDeclaration>)
    : undefined;

  if (t.isFunctionDeclaration(path.node)) {
    expression = t.functionExpression(path.node.id, path.node.params, path.node.body);
  } else {
    expression = path.node as t.Expression;
  }

  const callExpr = t.callExpression(
    t.arrowFunctionExpression(
      [i('$')],
      t.logicalExpression(
        '&&',
        t.callExpression(
          t.memberExpression(
            t.assignmentExpression(
              '??=',
              t.memberExpression(i('globalThis'), i('__TYPEGPU_META__')),
              t.newExpression(i('WeakMap'), []),
            ),
            i('set'),
          ),
          [t.assignmentExpression('=', t.memberExpression(i('$'), i('f')), expression), metadata],
        ),
        t.memberExpression(i('$'), i('f')),
      ),
    ),
    [t.objectExpression([])],
  );

  t.addComment(callExpr, 'leading', '#__PURE__');

  let replacement: t.Node = callExpr;

  if (t.isFunctionDeclaration(path.node) && path.node.id) {
    const declaration = t.variableDeclaration('let', [
      t.variableDeclarator(path.node.id, callExpr),
    ]);

    const statement =
      path.parentPath.isExportNamedDeclaration() || path.parentPath.isExportDefaultDeclaration()
        ? path.parentPath
        : path;
    // The signatures would redeclare the `let`, which breaks anything that parses the output as TS
    const overloads = getOverloadSignatures(
      path as NodePath<t.FunctionDeclaration>,
      path.node.id.name,
    );
    const statementBefore = (overloads[0] ?? statement).getPrevSibling().node;

    // Carrying the docs of the overloads and the implementation over to the declaration, skipping
    // a comment that trails the statement before them on the same line
    const nodes = [...overloads.map((overload) => overload.node), statement.node];
    if (statement !== path) {
      nodes.push(path.node);
    }
    t.addComments(
      declaration,
      'leading',
      nodes
        .flatMap((node) => node.leadingComments ?? [])
        .filter((comment) => !isTrailingCommentOf(comment, statementBefore)),
    );

    for (const overload of overloads) {
      overload.node.leadingComments = null;
      overload.remove();
    }
    if (statement !== path) {
      statement.node.leadingComments = null;
    }
    replacement = declaration;
  }

  if (visibility) {
    // Hoisting the declaration to the top of the scope. It goes below the comments of the statement
    // that was first, as they may be a header that tools only read before code (e.g. a pragma).
    const firstStatement = visibility.node.body[0];
    visibility.unshiftContainer('body', replacement as t.Statement);
    if (firstStatement === path.node || firstStatement === path.parent) {
      // It was already first, so it carries the comments that were first
      takenOverComments.set(replacement, replacement.leadingComments ?? []);
    } else if (firstStatement) {
      // An earlier hoisted declaration only hands over what it took over itself, not its own docs
      const comments =
        takenOverComments.get(firstStatement) ?? firstStatement.leadingComments ?? [];
      replacement.leadingComments = [...comments, ...(replacement.leadingComments ?? [])];
      firstStatement.leadingComments =
        firstStatement.leadingComments?.filter((comment) => !comments.includes(comment)) ?? null;
      takenOverComments.set(replacement, comments);
    }

    const id = t.isFunctionDeclaration(path.node) ? path.node.id : undefined;
    if (id && path.parentPath.isExportNamedDeclaration()) {
      path.parentPath.replaceWith(
        t.exportNamedDeclaration(null, [t.exportSpecifier(t.cloneNode(id), t.cloneNode(id))]),
      );
    } else if (id && path.parentPath.isExportDefaultDeclaration()) {
      path.parentPath.replaceWith(
        t.exportNamedDeclaration(null, [t.exportSpecifier(t.cloneNode(id), i('default'))]),
      );
    } else {
      path.remove();
    }
  } else {
    path.replaceWith(replacement);
  }
  path.skip();
}

function replaceWithObfuscated(
  this: PluginState,
  astPath: NodePath<t.ObjectExpression>,
  obfuscatedAst: FunctionAst,
  embeddedExternals: FunctionExternals,
  externalKeyToObfuscatedMap: Map<string, string>,
): void {
  astPath.replaceWith(t.valueToNode(obfuscatedAst));

  for (const [key, propertyPath] of embeddedExternals) {
    propertyPath
      .get('key')
      .replaceWith(t.stringLiteral(externalKeyToObfuscatedMap.get(key) as string));
  }
}

function wrapInAutoName(path: NodePath<t.Expression>, name: string): void {
  const node = path.node;
  const pure = pureComments(node);
  if (pure.length > 0) {
    node.leadingComments =
      node.leadingComments?.filter((comment) => !pure.includes(comment)) ?? null;
  }
  // /*#__PURE__*/(globalThis.__TYPEGPU_AUTONAME__ ?? (a => a))(<node>, '<name>')
  const callExpr = t.callExpression(
    t.logicalExpression(
      '??',
      // globalThis.__TYPEGPU_AUTONAME__
      t.memberExpression(i('globalThis'), i('__TYPEGPU_AUTONAME__')),
      // (a => a)
      t.arrowFunctionExpression([i('a')], i('a')),
    ),
    [node, t.stringLiteral(name)],
  );
  t.addComment(callExpr, 'leading', '#__PURE__');
  path.replaceWith(callExpr);
  if (pure.length > 0) {
    t.addComment(node, 'leading', '#__PURE__');
  }
}

function replaceWithAssignmentOverload(
  path: NodePath<t.AssignmentExpression>,
  runtimeFn: string,
): void {
  path.replaceWith(
    t.assignmentExpression(
      '=',
      path.node.left,
      t.callExpression(i(runtimeFn), [path.node.left as t.Expression, path.node.right]),
    ),
  );
}

function replaceWithBinaryOverload(path: NodePath<t.BinaryExpression>, runtimeFn: string): void {
  path.replaceWith(
    t.callExpression(i(runtimeFn), [path.node.left as t.Expression, path.node.right]),
  );
}

interface BabelFile {
  inputMap: { toObject(): EncodedSourceMap } | null;
}

export default function TypeGPUPlugin() {
  return {
    name: 'typegpu',
    pre(this: PluginState, file: BabelFile) {
      this.opts = checkOpts(defu(this.opts, defaultOptions));
      if (this.opts.unstable_sourceMaps) {
        const inputMap = file.inputMap?.toObject();
        this.sourceTracker = inputMap
          ? originalMappingFor(inputMap)
          : fallbackSourceTracker(this.filename);
      }
      initPluginState(this, {
        warn: (message) => console.warn(message),
        assignMetadata,
        replaceWithObfuscated,
        wrapInAutoName,
        replaceWithAssignmentOverload,
        replaceWithBinaryOverload,
      });
    },
    visitor: {
      Program(path, state) {
        const filter = createFilterForId(state.opts);
        if (state.filename && filter && !filter?.(state.filename)) {
          return;
        }

        path.traverse(functionVisitor, state);
      },
    } satisfies TraverseOptions<PluginState>,
  };
}
