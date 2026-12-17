import type { NodePath, TraverseOptions } from '@babel/traverse';
import defu from 'defu';
import type { Externals } from 'tinyest-for-wgsl';
import * as t from '@babel/types';
import type { EncodedSourceMap } from '@jridgewell/trace-mapping';
import { METADATA_FORMAT_VERSION } from './core/version.ts';
import {
  type MetadatableFunction,
  type PluginState,
  type PluginTranspilationResult,
  checkOpts,
  defaultOptions,
  fallbackSourceTracker,
  functionVisitor,
  getHoistingBlock,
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

// (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set(fn, metadata)
function setMetadata(fn: t.Expression, metadata: t.Expression): t.CallExpression {
  const metadataMap = t.assignmentExpression(
    '??=',
    t.memberExpression(i('globalThis'), i('__TYPEGPU_META__')),
    t.newExpression(i('WeakMap'), []),
  );
  return t.callExpression(t.memberExpression(metadataMap, i('set')), [fn, metadata]);
}

// /*#__PURE__*/($ => <setMetadata($.f = fn, metadata)> && $.f)({})
function wrapWithMetadata(fn: t.Expression, metadata: t.Expression): t.CallExpression {
  const $f = () => t.memberExpression(i('$'), i('f'));
  const callExpr = t.callExpression(
    t.arrowFunctionExpression(
      [i('$')],
      t.logicalExpression('&&', setMetadata(t.assignmentExpression('=', $f(), fn), metadata), $f()),
    ),
    [t.objectExpression([])],
  );
  t.addComment(callExpr, 'leading', '#__PURE__');
  return callExpr;
}

function assignMetadata(
  this: PluginState,
  path: NodePath<MetadatableFunction>,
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

  const node = path.node;
  if (!t.isFunctionDeclaration(node)) {
    path.replaceWith(wrapWithMetadata(node, metadata));
    return;
  }

  const block = getHoistingBlock(path as NodePath<t.FunctionDeclaration>);
  if (!node.id) {
    node.id = path.parentPath.scope.generateUidIdentifier('default');
    path.parentPath.scope.registerDeclaration(path);
  }

  if (!block) {
    // Lexical declarations aren't allowed in single-statement positions, but `var` is
    const kind = path.parentPath.isSwitchCase() ? 'let' : 'var';
    path.replaceWith(
      t.variableDeclaration(kind, [
        t.variableDeclarator(
          t.cloneNode(node.id),
          wrapWithMetadata(t.toExpression(node), metadata),
        ),
      ]),
    );
    return;
  }

  // var <meta> = /*#__PURE__*/(() => <setMetadata(fn, metadata)>)();
  const metaId = path.parentPath.scope.generateUidIdentifier(`${node.id.name}_meta`);
  const fnReference = t.cloneNode(node.id);
  const registration = t.callExpression(
    t.arrowFunctionExpression([], setMetadata(fnReference, metadata)),
    [],
  );
  t.addComment(registration, 'leading', '#__PURE__');

  const declaration = t.variableDeclaration('var', [t.variableDeclarator(metaId, registration)]);
  // Staying below the comments above the first statement, as they could be file-level pragmas
  const firstStatement = block.node.body[0] as t.Statement;
  declaration.leadingComments = firstStatement.leadingComments ?? null;
  firstStatement.leadingComments = null;
  const [declarationPath] = block.unshiftContainer('body', declaration);

  // if (<meta> === null) throw 0;
  node.body.body.unshift(
    t.ifStatement(
      t.binaryExpression('===', t.cloneNode(metaId), t.nullLiteral()),
      t.throwStatement(t.numericLiteral(0)),
    ),
  );

  // Keeping the scope up to date, so that the function can be recognized as already transformed
  block.scope.registerDeclaration(declarationPath);
  declarationPath.traverse({
    Identifier(idPath) {
      if (idPath.node === fnReference) {
        path.parentPath.scope.getBinding(fnReference.name)?.reference(idPath);
        idPath.stop();
      }
    },
  });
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
