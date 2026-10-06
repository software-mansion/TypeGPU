import defu from 'defu';
import MagicString from 'magic-string';
import { getBabelParserOptions, getLang } from 'ast-kit';
import type { UnpluginBuildContext, UnpluginContext, UnpluginFactory } from 'unplugin';
import _traverse, { type NodePath } from '@babel/traverse';
import type { Externals } from 'tinyest-for-wgsl';
import * as parser from '@babel/parser';
import * as t from '@babel/types';
import { METADATA_FORMAT_VERSION } from './version.ts';
import type { SourceMap } from 'rollup';
import {
  defaultOptions,
  getEarlyPruneRegex,
  initPluginState,
  functionVisitor,
  getBlockScope,
  checkOpts,
  originalMappingFor,
  fallbackSourceTracker,
  pureComments,
} from './common.ts';
import type {
  Options,
  UnpluginPluginState,
  MetadatableFunction,
  NodeLocation,
  PluginTranspilationResult,
  SourceTracker,
} from './common.ts';
import type { FunctionAst, FunctionExternals } from './embeddedMetadata.ts';

// I love CommonJS 💔
let traverse = _traverse;
if (typeof (traverse as unknown as { default: typeof traverse }).default === 'function') {
  traverse = (traverse as unknown as { default: typeof traverse }).default;
}

const fnWrapperTemplate = (fnCode: string, metadata: string) =>
  `(/*#__PURE__*/($ => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set($.f = (${fnCode}), ${metadata}) && $.f)({}))`;

function embedJSON(jsValue: unknown) {
  return JSON.stringify(jsValue)
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function externalsToString(externals: Externals): string {
  const entries = Array.from(externals, ([key, value]) => `"${key}":() => ${value}`);
  return `{${entries.join(',')}}`;
}

function assignMetadata(
  this: UnpluginPluginState,
  path: NodePath<MetadatableFunction>,
  name: string | undefined,
  ast: PluginTranspilationResult,
): void {
  const filename = this.opts.unstable_sourceMaps && this.sourceTracker?.filename(path.node);

  const metadata = `{
    v: ${METADATA_FORMAT_VERSION},
    name: ${name ? `"${name}"` : 'undefined'},
    ast: ${embedJSON({ params: ast.params, body: ast.body })},
    externals: ${externalsToString(ast.externalNames)}${
      filename
        ? `,
    filename: ${embedJSON(filename)}`
        : ''
    }
  }`;

  const visibility = t.isFunctionDeclaration(path.node)
    ? getBlockScope(path as NodePath<t.FunctionDeclaration>)
    : undefined;

  const fnCode = this.slice(path.node);

  let nodeToOverride: t.Node = path.node;
  let code = fnWrapperTemplate(fnCode, metadata);
  let insertPos = path.node.start ?? 0;

  if (t.isFunctionDeclaration(path.node) && path.node.id) {
    code = `let ${path.node.id.name} = ${code};\n\n`;
  }

  if (t.isObjectMethod(path.node)) {
    // key() { ... } -> key: function () { ... }
    // Not named after the key, since methods don't bind their own name inside the body
    const keyEnd = path.node.computed
      ? this.magicString.original.indexOf(']', path.node.key.end ?? 0) + 1
      : (path.node.key.end ?? 0);
    const keyCode = this.magicString.slice(path.node.start ?? 0, keyEnd);
    const methodCode = `function${this.magicString.slice(keyEnd, path.node.end ?? 0)}`;
    code = `${keyCode}: ${fnWrapperTemplate(methodCode, metadata)}`;
  }

  if (visibility) {
    // Hoisting the declaration to the top of the scope
    insertPos = visibility.node.body[0]?.start ?? insertPos;

    if (t.isExportNamedDeclaration(path.parent)) {
      nodeToOverride = path.parent;
      code = `export ${code}`;
    } else if (t.isExportDefaultDeclaration(path.parent)) {
      nodeToOverride = path.parent;

      if (t.isFunctionDeclaration(path.node) && path.node.id) {
        code = `${code}export { ${path.node.id.name} as default };`;
      } else {
        code = `export default ${code};`;
      }
    }
  }

  if (insertPos < (path.node.start ?? 0)) {
    for (const comment of nodeToOverride.leadingComments?.toReversed() ?? []) {
      if (comment) {
        code = `${this.slice(comment)}\n${code}`;
        this.remove(comment);
      }
    }
    this.remove(nodeToOverride);
    this.magicString.prependLeft(insertPos, code);
  } else {
    this.overwrite(nodeToOverride, code);
  }
}

function replaceWithObfuscated(
  this: UnpluginPluginState,
  astPath: NodePath<t.ObjectExpression>,
  obfuscatedAst: FunctionAst,
  embeddedExternals: FunctionExternals,
  externalKeyToObfuscatedMap: Map<string, string>,
): void {
  this.overwrite(astPath.node, embedJSON(obfuscatedAst));

  for (const [key, propertyPath] of embeddedExternals) {
    this.overwrite(propertyPath.node.key, `"${externalKeyToObfuscatedMap.get(key)}"`);
  }
}

function wrapInAutoName(
  this: UnpluginPluginState,
  path: NodePath<t.Expression>,
  name: string,
): void {
  const pure = pureComments(path.node);
  for (const comment of pure) {
    let end = comment.end ?? 0;
    while (/\s/.test(this.magicString.original[end] ?? '')) {
      end++;
    }
    this.magicString.remove(comment.start ?? 0, end);
  }
  this.magicString
    .appendLeft(
      path.node.start ?? 0,
      `(/*#__PURE__*/(globalThis.__TYPEGPU_AUTONAME__ ?? (a => a))(${pure.length > 0 ? '/*#__PURE__*/' : ''}`,
    )
    .prependRight(path.node.end ?? 0, `, "${name}"))`);
}

function replaceWithAssignmentOverload(
  this: UnpluginPluginState,
  path: NodePath<t.AssignmentExpression>,
  runtimeFn: string,
): void {
  const lhs = this.slice(path.node.left);
  const rhs = this.slice(path.node.right);
  this.overwrite(path.node, `${lhs} = ${runtimeFn}(${lhs}, ${rhs})`);
}

function replaceWithBinaryOverload(
  this: UnpluginPluginState,
  path: NodePath<t.BinaryExpression>,
  runtimeFn: string,
): void {
  const lhs = this.slice(path.node.left);
  const rhs = this.slice(path.node.right);
  this.overwrite(path.node, `${runtimeFn}(${lhs}, ${rhs})`);
}

const NodeUtils = {
  slice(this: UnpluginPluginState, node: NodeLocation): string {
    return this.magicString.slice(node.start ?? 0, node.end ?? 0);
  },
  remove(this: UnpluginPluginState, node: NodeLocation): void {
    this.magicString.remove(node.start ?? 0, node.end ?? 0);
  },
  overwrite(this: UnpluginPluginState, node: NodeLocation, content: string): void {
    this.magicString.overwrite(node.start ?? 0, node.end ?? 0, content);
  },
};

interface CombinedSourcemapContext {
  getCombinedSourcemap(): SourceMap;
}

function supportsCombinedSourcemap(
  ctx: UnpluginBuildContext & UnpluginContext,
): ctx is UnpluginBuildContext & UnpluginContext & CombinedSourcemapContext {
  return typeof (ctx as Partial<CombinedSourcemapContext>).getCombinedSourcemap === 'function';
}

const warnAboutSourceMapsOnce = (() => {
  let warned = false;
  return () => {
    if (!warned) {
      console.warn(`\
[unplugin-typegpu] The current bundler does not provide combined source maps (getCombinedSourcemap).
If another plugin modifies the code, source maps may point to modified locations.`);
      warned = true;
    }
  };
})();

function tryGetSourceTracker(
  ctx: UnpluginBuildContext & UnpluginContext,
  fallbackFilename: string,
): SourceTracker {
  if (!supportsCombinedSourcemap(ctx)) {
    warnAboutSourceMapsOnce();
    return fallbackSourceTracker(fallbackFilename);
  }

  const combinedMap = ctx.getCombinedSourcemap();
  return originalMappingFor(combinedMap);
}

export const unpluginFactory = ((rawOptions, _meta) => {
  const options = checkOpts(defu(rawOptions, defaultOptions));

  return {
    name: 'unplugin-typegpu' as const,
    enforce: options.enforce,
    transform: {
      filter: options.earlyPruning
        ? {
            id: options,
            code: getEarlyPruneRegex(options.unstable_obfuscate),
          }
        : {
            id: options,
          },
      handler(this: UnpluginBuildContext & UnpluginContext, code: string, id: string) {
        let ast: parser.ParseResult;
        try {
          ast = parser.parse(
            code,
            getBabelParserOptions(getLang(id), {
              sourceType: 'module',
              allowReturnOutsideFunction: true,
            }),
          );
        } catch (cause) {
          console.warn(
            `[unplugin-typegpu] Failed to parse ${id}. Cause: ${
              typeof cause === 'object' && cause && 'message' in cause ? cause.message : cause
            }`,
          );
          return undefined;
        }

        const magicString = new MagicString(code);

        const state = {
          filename: id,
          magicString,
          opts: options,
          ...NodeUtils,
          sourceTracker: options.unstable_sourceMaps ? tryGetSourceTracker(this, id) : undefined,
        } as UnpluginPluginState;

        initPluginState(state, {
          warn: (message) => this.warn(message),
          assignMetadata,
          replaceWithObfuscated,
          wrapInAutoName,
          replaceWithAssignmentOverload,
          replaceWithBinaryOverload,
        });

        traverse(ast, functionVisitor, undefined, state);

        if (magicString.hasChanged()) {
          return {
            code: magicString.toString(),
            get map() {
              return magicString.generateMap({
                source: id,
                includeContent: true,
                hires: 'boundary',
              });
            },
          };
        }

        return undefined;
      },
    },
  };
}) satisfies UnpluginFactory<Options | undefined, false>;
