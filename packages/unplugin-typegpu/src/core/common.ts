import * as t from '@babel/types';
import type { NodePath, TraverseOptions } from '@babel/traverse';
import type { FilterPattern } from 'unplugin';
import MagicString from 'magic-string';
import type { NodePositionProvider, TranspilationResult } from 'tinyest-for-wgsl';
import { transpileBabelFn } from 'tinyest-for-wgsl';
import { embedSourceMap, stripSourceMap, type Block, type SourceMappedNode } from 'tinyest';
import { originalPositionFor, TraceMap, type EncodedSourceMap } from '@jridgewell/trace-mapping';
import type { SourceMap } from 'rollup';
import type {
  EmbeddedTypegpuMetadata,
  FunctionAst,
  FunctionExternals,
} from './embeddedMetadata.ts';
import { getEmbeddedTypegpuMetadata } from './embeddedMetadata.ts';
import { obfuscate, obfuscateAst } from './obfuscate.ts';
import { METADATA_FORMAT_VERSION } from './version.ts';

export interface Options {
  /**
   * The Node.js and Deno hooks (`unplugin-typegpu/node`) default to `/\.[cm]?[jt]sx?$/` instead.
   *
   * @default /\.m?[jt]sx?(?:\?.*)?$/
   */
  include?: FilterPattern | undefined;

  /** @default undefined */
  exclude?: FilterPattern | undefined;

  /** @default undefined */
  enforce?: 'post' | 'pre' | undefined;

  /** @default undefined */
  forceTgpuAlias?: string | undefined;

  /** @default true */
  autoNamingEnabled?: boolean | undefined;

  /**
   * Obfuscate the generated AST.
   * This results in obfuscation of the generated WGSL, and in smaller bundle sizes.
   * Requires `autoNamingEnabled: false`.
   *
   * @default false
   */
  unstable_obfuscate?: boolean | undefined;

  /**
   * Keep the source map info so that resolve errors link to an appropriate source.
   *
   * @default false
   */
  unstable_sourceMaps?: boolean | undefined;

  /**
   * Skipping files that don't contain "typegpu", "tgpu" or "use gpu".
   * When `unstable_obfuscate` is enabled, files containing `__TYPEGPU_META__` are also processed.
   * In case this early pruning hinders transformation, you can disable it.
   *
   * @default true
   */
  earlyPruning?: boolean | undefined;
}

export function checkOpts<T extends Options>(opts: T): T {
  if (opts.unstable_obfuscate && opts.autoNamingEnabled) {
    throw new Error(
      `Options 'unstable_obfuscate' and 'autoNamingEnabled' cannot be enabled at the same time.`,
    );
  }
  if (opts.unstable_obfuscate && opts.unstable_sourceMaps) {
    throw new Error(
      `Options 'unstable_obfuscate' and 'unstable_sourceMaps' cannot be enabled at the same time.`,
    );
  }
  return opts;
}

export type MetadatableFunction =
  | t.FunctionDeclaration
  | t.FunctionExpression
  | t.ArrowFunctionExpression;

export type PluginTranspilationResult = Omit<TranspilationResult, 'body'> & {
  body: Block | SourceMappedNode;
};

export interface TransformMethods {
  warn(message: string): void;

  /**
   * Associates `ast` with the function at `path` in `globalThis.__TYPEGPU_META__`.
   *
   * Function expressions are wrapped in an expression that registers them as they're created.
   *
   * Function declarations stay where they are, since their binding is initialized as soon as
   * the enclosing block is entered. They're registered at the top of that block instead, so
   * they have metadata even when called before they're declared.
   *
   * The registration is a pure initializer of a variable that the function refers back to.
   * A bare statement would be a side effect that keeps unused functions from being tree-shaken,
   * while a variable and a function that only refer to each other get dropped together.
   * The reference is a guard that never throws, but bundlers and minifiers cannot tell,
   * so they don't remove it (a bare `_mod_meta;` would get removed, and the registration with it).
   *
   * The variable is a `var` compared against `null`, so that the function can still be called
   * before the registration runs (e.g. through a circular import), when it's still `undefined`.
   *
   * @example
   * ```ts
   * const value = mod(13, 10);
   * function mod(a: number, b: number): number {
   *   'use gpu';
   *   return a % b;
   * }
   * ```
   *
   * Should be transformed to:
   *
   * ```ts
   * var _mod_meta = /*#__PURE__*\/(() => (globalThis.__TYPEGPU_META__ ??= new WeakMap()).set(mod, { ... }))();
   * const value = mod(13, 10);
   * function mod(a: number, b: number): number {
   *   'use gpu';
   *   if (_mod_meta === null) throw 0;
   *   return a % b;
   * }
   * ```
   */
  assignMetadata(
    this: PluginState,
    path: NodePath<MetadatableFunction>,
    name: string | undefined,
    ast: PluginTranspilationResult,
  ): void;

  /**
   * Replaces the embedded AST and the keys of the externals object of an
   * already transformed function with their obfuscated versions.
   * Externals' values (getters) are left untouched.
   */
  replaceWithObfuscated(
    this: PluginState,
    astPath: NodePath<t.ObjectExpression>,
    obfuscatedAst: FunctionAst,
    embeddedExternals: FunctionExternals,
    externalKeyToObfuscatedMap: Map<string, string>,
  ): void;

  wrapInAutoName(this: PluginState, path: NodePath<t.Expression>, name: string): void;

  replaceWithAssignmentOverload(path: NodePath<t.AssignmentExpression>, runtimeFn: string): void;

  replaceWithBinaryOverload(path: NodePath<t.BinaryExpression>, runtimeFn: string): void;
}

export interface PluginState extends TransformMethods {
  /**
   * How the `tgpu` object is used in code. Since it can be aliased, we
   * need to catch that and act accordingly.
   */
  tgpuAliases: Set<string>;
  autoNamingEnabled: boolean;

  /**
   * Populated by Babel
   */
  filename?: string | undefined;

  /**
   * In Babel, options are assigned to the property `opts` on the plugin state.
   * We use this pattern everywhere for consistency.
   */
  opts: Required<Options>;

  inUseGpuScope: boolean;

  sourceTracker?: SourceTracker | undefined;

  /** Used to warn about unsupported metadata versions at most once per file. */
  warnedAboutMetadataVersion: boolean;

  /** Used to warn about skipping source-mapped functions at most once per file. */
  warnedAboutSourceMaps: boolean;
}

export type SourceTracker = {
  position: NodePositionProvider<t.Node>;
  filename(this: void, node: t.Node): string | undefined;
};

export interface NodeLocation {
  start?: number | null;
  end?: number | null;
}

export interface UnpluginPluginState extends PluginState {
  magicString: MagicString;
  slice(node: NodeLocation): string;
  overwrite(node: NodeLocation, content: string): void;
}

export function initPluginState(state: PluginState, methods: TransformMethods): void {
  state.tgpuAliases = new Set<string>(state.opts.forceTgpuAlias ? [state.opts.forceTgpuAlias] : []);
  state.autoNamingEnabled = state.opts.autoNamingEnabled ?? true;
  state.inUseGpuScope = false;
  state.warnedAboutMetadataVersion = false;
  state.warnedAboutSourceMaps = false;
  Object.assign(state, methods);
}

/** Regular expressions used for early pruning (to avoid unnecessary parsing, which is expensive) */
export const getEarlyPruneRegex = (obfuscate: boolean) => {
  const baseRegex = [/["']use gpu["']/, /t(ype)?gpu/];
  if (obfuscate) {
    baseRegex.push(/__TYPEGPU_META__/);
  }
  return baseRegex;
};

export const defaultOptions = {
  include: /\.m?[jt]sx?(?:\?.*)?$/,
  autoNamingEnabled: true,
  earlyPruning: true,
  unstable_obfuscate: false,
  unstable_sourceMaps: false,
} satisfies Partial<Options>;

/**
 * Returns the block whose statement list contains the function declaration (possibly through
 * an `export` or labels). Its binding is initialized as soon as this block is entered, so it's
 * where the declaration's metadata has to be assigned.
 *
 * Returns `undefined` for declarations that can't be preceded by a statement this way:
 * - within `switch` cases, since there's no single place that's guaranteed to run before them,
 * - in sloppy-mode single-statement positions (e.g. `if (x) function f() {}`), which can't be
 *   referenced before they're evaluated anyway.
 */
export function getHoistingBlock(
  path: NodePath<t.FunctionDeclaration>,
): NodePath<t.Block | t.StaticBlock> | undefined {
  let statement: NodePath = path;
  while (
    statement.parentPath?.isExportDeclaration() ||
    statement.parentPath?.isLabeledStatement()
  ) {
    statement = statement.parentPath;
  }
  const block = statement.parentPath;
  return block?.isBlock() || block?.isStaticBlock() ? block : undefined;
}

/**
 * Checks if `node` is an alias for the 'tgpu' object, traditionally
 * available via `import { tgpu } from 'typegpu'`.
 */
function isTgpu(state: PluginState, node: t.Node): boolean {
  let path = '';

  let tail = node;
  while (true) {
    if (tail.type === 'MemberExpression') {
      if (tail.property.type === 'StringLiteral' && tail.property.value === '~unstable') {
        // Bypassing the '~unstable' property.
        tail = tail.object;
        continue;
      }

      if (tail.property.type !== 'Identifier') {
        // Not handling computed expressions.
        break;
      }

      path = path ? `${tail.property.name}.${path}` : tail.property.name;
      tail = tail.object;
    } else if (tail.type === 'Identifier') {
      path = path ? `${tail.name}.${path}` : tail.name;
      break;
    } else {
      break;
    }
  }

  return state.tgpuAliases.has(path);
}

function gatherTgpuAliases(state: PluginState, node: t.ImportDeclaration) {
  if (node.source.value !== 'typegpu') {
    return;
  }

  for (const spec of node.specifiers) {
    if (
      // The default export of 'typegpu' is the `tgpu` object.
      spec.type === 'ImportDefaultSpecifier' ||
      // Aliasing 'tgpu' while importing, e.g. import { tgpu as t } from 'typegpu';
      (spec.type === 'ImportSpecifier' &&
        spec.imported.type === 'Identifier' &&
        spec.imported.name === 'tgpu')
    ) {
      state.tgpuAliases.add(spec.local.name);
    } else if (spec.type === 'ImportNamespaceSpecifier') {
      // Importing everything, e.g. import * as t from 'typegpu';
      state.tgpuAliases.add(`${spec.local.name}.tgpu`);
    }
  }
}

const fnShellFunctionNames = ['fn', 'vertexFn', 'fragmentFn', 'computeFn'];

function isShellImplementationCall(node: t.CallExpression, state: PluginState) {
  return (
    node.callee.type === 'CallExpression' &&
    node.callee.callee.type === 'MemberExpression' &&
    node.callee.callee.property.type === 'Identifier' &&
    fnShellFunctionNames.includes(node.callee.callee.property.name) &&
    node.arguments.length === 1 &&
    isTgpu(state, node.callee.callee.object)
  );
}

/**
 * Extracts a name and expression from nodes that contain a label and an expression,
 * such as VariableDeclarator or PropertyDefinition.
 * Returns a tuple of [name, expression] if found, otherwise undefined.
 *
 * @example
 * extractLabelledExpression(node`let name = tgpu.bindGroupLayout({});`)
 * // ["name", node`tgpu.bindGroupLayout({})`]
 */
function extractLabelledExpression(path: NodePath): [string, NodePath<t.Expression>] | undefined {
  if (
    path.node.type === 'VariableDeclarator' &&
    path.node.id.type === 'Identifier' &&
    path.node.init
  ) {
    // let id = init;
    return [path.node.id.name, path.get('init') as NodePath<t.Expression>];
  } else if (path.node.type === 'AssignmentExpression') {
    // left = right;
    const maybeName = tryFindIdentifier(path.node.left);
    if (maybeName) {
      return [maybeName, path.get('right') as NodePath<t.Expression>];
    }
  } else if (path.node.type === 'ObjectProperty' && path.node.key.type === 'Identifier') {
    // const a = { key: value }
    return [path.node.key.name, path.get('value') as NodePath<t.Expression>];
  } else if (
    path.node.type === 'ClassProperty' &&
    path.node.value &&
    path.node.key.type === 'Identifier'
  ) {
    // class Class {
    //	 key = value;
    // }
    return [path.node.key.name, path.get('value') as NodePath<t.Expression>];
  } else if (
    path.node.type === 'ClassPrivateProperty' &&
    path.node.value &&
    path.node.key.type === 'PrivateName'
  ) {
    // class Class {
    //   #key = value;
    // }
    return [path.node.key.id.name, path.get('value') as NodePath<t.Expression>];
  }
}

function getFunctionName(path: NodePath): string | undefined {
  const maybeName = path.parentPath ? extractLabelledExpression(path.parentPath)?.[0] : undefined;
  return (
    maybeName ??
    (path.node.type === 'FunctionDeclaration' || path.node.type === 'FunctionExpression'
      ? path.node.id?.name
      : undefined)
  );
}

const resourceConstructors: string[] = [
  // tgpu
  'bindGroupLayout',
  'vertexLayout',
  'privateVar',
  'workgroupVar',
  'immediateVar',
  'const',
  'slot',
  'accessor',
  'mutableAccessor',
  'comptime',
  ...fnShellFunctionNames,
  // root
  'createBuffer',
  'createMutable',
  'createReadonly',
  'createUniform',
  'createQuerySet',
  'createPipeline',
  'createComputePipeline',
  'createGuardedComputePipeline',
  'createRenderPipeline',
  'createTexture',
  'createSampler',
  'createComparisonSampler',
  'createCommandEncoder',
  'createRenderBundleEncoder',
  // d
  'struct',
  'unstruct',
  // encoder
  'beginRenderPass',
  'beginComputePass',
  // other
  'createView',
];

/**
 * Checks if `node` should be wrapped in an autoname function.
 * Since it is mostly for debugging and clean WGSL generation,
 * some false positives and false negatives are admissible.
 */
function containsResourceConstructorCall(node: t.Node, state: PluginState) {
  if (node.type === 'CallExpression') {
    if (isShellImplementationCall(node, state)) {
      return true;
    }
    // struct({...})
    if (node.callee.type === 'Identifier' && resourceConstructors.includes(node.callee.name)) {
      return true;
    }
    if (node.callee.type === 'MemberExpression') {
      if (node.callee.property.type === 'Identifier') {
        // root.createBuffer({...})
        if (resourceConstructors.includes(node.callee.property.name)) {
          return true;
        }
        if (node.callee.property.name === '$name') {
          return false;
        }
      }
      // root.createBuffer(d.f32).$usage('storage')
      return containsResourceConstructorCall(node.callee.object, state);
    }
  }
  if (node.type === 'TaggedTemplateExpression') {
    return containsResourceConstructorCall(node.tag, state);
  }
  return false;
}

/**
 * Tries to find an identifier in a node.
 *
 * @example
 * // syntax is simplified, imagine the arguments are appropriate nodes instead
 * tryFindIdentifier('myBuffer'); // 'myBuffer'
 * tryFindIdentifier('buffers.myBuffer'); // 'myBuffer'
 * tryFindIdentifier('this.myBuffer'); // 'myBuffer'
 * tryFindIdentifier('[a, b]'); // undefined
 */
function tryFindIdentifier(node: t.Node): string | undefined {
  if (node.type === 'Identifier') {
    return node.name;
  }
  if (node.type === 'PrivateName') {
    return tryFindIdentifier(node.id);
  }
  if (node.type === 'MemberExpression') {
    return tryFindIdentifier(node.property);
  }
}

/**
 * Checks if `node` contains a label and a tgpu expression that could be named.
 * If so, it calls the provided callback. Nodes selected for naming include (but are not limited to):
 *
 * `let name = tgpu.bindGroupLayout({});` (VariableDeclarator)
 *
 * `name = tgpu.bindGroupLayout({});` (AssignmentExpression)
 *
 * `property: tgpu.bindGroupLayout({})` (Property/ObjectProperty)
 *
 * Since it is mostly for debugging and clean WGSL generation,
 * some false positives and false negatives are admissible.
 *
 * This function is NOT used for auto-naming shell-less functions.
 * Those are handled separately.
 *
 * @privateRemarks
 * When adding new checks, you need to call this method in the corresponding node in Babel.
 */
function performExpressionNaming(
  state: PluginState,
  path: NodePath,
  namingCallback: (node: NodePath<t.Expression>, name: string) => void,
) {
  if (!state.autoNamingEnabled) {
    return;
  }

  const labelledExpression = extractLabelledExpression(path);
  if (labelledExpression) {
    const [label, expressionPath] = labelledExpression;
    if (containsResourceConstructorCall(expressionPath.node, state)) {
      namingCallback(expressionPath, label);
    }
  }
}

const operators = {
  '+': '__tsover_add',
  '-': '__tsover_sub',
  '*': '__tsover_mul',
  '/': '__tsover_div',
  '%': '__tsover_mod',
  '+=': '__tsover_add',
  '-=': '__tsover_sub',
  '*=': '__tsover_mul',
  '/=': '__tsover_div',
  '%=': '__tsover_mod',
};

export const pureComments = (node: t.Node): t.Comment[] =>
  node.leadingComments?.filter((comment) => /^\s*[#@]__PURE__\s*$/.test(comment.value)) ?? [];

export const fallbackSourceTracker = (fallbackFilename: string | undefined): SourceTracker => ({
  position: (node) => {
    if (!node.loc) {
      return undefined;
    }
    return [node.loc.start.line, node.loc.start.column];
  },
  filename: () => fallbackFilename,
});

function containsUseGpuDirective(
  node: t.FunctionDeclaration | t.FunctionExpression | t.ArrowFunctionExpression,
): boolean {
  return ('directives' in node.body ? (node.body?.directives ?? []) : [])
    .map((directive) => directive.value.value)
    .includes('use gpu');
}

const fnNodeToTranspiledMap = new WeakMap<
  t.FunctionDeclaration | t.FunctionExpression | t.ArrowFunctionExpression,
  PluginTranspilationResult
>();

function isSourceMapped(ast: FunctionAst): boolean {
  const [, sourceMap] = stripSourceMap(ast.body);
  return sourceMap.size > 0;
}

function warnOnce(
  state: PluginState,
  flag: 'warnedAboutMetadataVersion' | 'warnedAboutSourceMaps',
  message: string,
): void {
  if (!state[flag]) {
    state[flag] = true;
    state.warn(message);
  }
}

function reobfuscateEmbedded(state: PluginState, metadata: EmbeddedTypegpuMetadata) {
  if (metadata.v !== METADATA_FORMAT_VERSION || metadata.function === undefined) {
    warnOnce(
      state,
      'warnedAboutMetadataVersion',
      `Cannot obfuscate already transformed functions in ${state.filename ?? '<unknown>'}: unsupported metadata version ${metadata.v} (expected ${METADATA_FORMAT_VERSION}).`,
    );
    return;
  }

  const { ast, astPath, externals } = metadata.function;

  if (isSourceMapped(ast)) {
    warnOnce(
      state,
      'warnedAboutSourceMaps',
      `Skipped obfuscation of already transformed functions in ${state.filename ?? '<unknown>'}: functions built with source maps are not supported yet.`,
    );
    return;
  }

  const obfuscated = obfuscateAst(ast, externals.keys());
  state.replaceWithObfuscated(astPath, obfuscated.ast, externals, obfuscated.externalKeyMap);
}

function functionOnExit(path: NodePath<MetadatableFunction>, state: PluginState) {
  const node = path.node;
  const hasDirective = containsUseGpuDirective(node);
  const obfuscate = state.opts.unstable_obfuscate;

  if (!hasDirective && !obfuscate) {
    return;
  }

  const metadata = getEmbeddedTypegpuMetadata(path);
  if (metadata !== undefined && obfuscate) {
    reobfuscateEmbedded(state, metadata);
  }

  if (!hasDirective || metadata !== undefined) {
    return;
  }

  state.inUseGpuScope = false;

  const ast = fnNodeToTranspiledMap.get(path.node);
  const maybeName = getFunctionName(path);
  if (!ast) {
    throw new Error(`No metadata found for function ${maybeName ?? '<unnamed>'}`);
  }
  state.assignMetadata(path, maybeName, ast);
  path.skip();
}

function transpile(
  ctx: PluginState,
  rootNode: Parameters<typeof transpileBabelFn>[0],
): PluginTranspilationResult {
  if (ctx.opts.unstable_sourceMaps) {
    const result = transpileBabelFn(rootNode, {
      verboseNodes: true,
      sourceMap: ctx.sourceTracker?.position,
    });
    return { ...result, body: embedSourceMap(result.body, result.sourceMap) };
  }
  const result = transpileBabelFn(rootNode);
  if (ctx.opts.unstable_obfuscate) {
    return obfuscate(result);
  }
  return result;
}

export const functionVisitor: TraverseOptions<PluginState> = {
  ImportDeclaration(path, state) {
    gatherTgpuAliases(state, path.node);
  },

  VariableDeclarator(path, state) {
    performExpressionNaming(state, path, (pathToName, name) => {
      state.wrapInAutoName(pathToName, name);
    });
  },

  ObjectProperty(path, state) {
    performExpressionNaming(state, path, (pathToName, name) =>
      state.wrapInAutoName(pathToName, name),
    );
  },

  ClassProperty(path, state) {
    performExpressionNaming(state, path, (pathToName, name) =>
      state.wrapInAutoName(pathToName, name),
    );
  },

  ClassPrivateProperty(path, state) {
    performExpressionNaming(state, path, (pathToName, name) =>
      state.wrapInAutoName(pathToName, name),
    );
  },

  AssignmentExpression: {
    exit(path, state) {
      const runtimeFn = operators[path.node.operator as keyof typeof operators];
      if (state.inUseGpuScope && runtimeFn) {
        state.replaceWithAssignmentOverload(path, runtimeFn);
      }

      performExpressionNaming(state, path, (pathToName, name) =>
        state.wrapInAutoName(pathToName, name),
      );

      path.skip();
    },
  },

  BinaryExpression: {
    exit(path, state) {
      const runtimeFn = operators[path.node.operator as keyof typeof operators];
      if (state.inUseGpuScope && runtimeFn) {
        state.replaceWithBinaryOverload(path, runtimeFn);
      }

      path.skip();
    },
  },

  ArrowFunctionExpression: {
    enter(path, state) {
      if (containsUseGpuDirective(path.node) && getEmbeddedTypegpuMetadata(path) === undefined) {
        fnNodeToTranspiledMap.set(path.node, transpile(this, path.node));
        if (state.inUseGpuScope) {
          throw new Error(`Nesting 'use gpu' functions is not allowed`);
        }
        state.inUseGpuScope = true;
      }
    },
    exit: functionOnExit,
  },

  FunctionExpression: {
    enter(path, state) {
      if (containsUseGpuDirective(path.node) && getEmbeddedTypegpuMetadata(path) === undefined) {
        fnNodeToTranspiledMap.set(path.node, transpile(this, path.node));
        if (state.inUseGpuScope) {
          throw new Error(`Nesting 'use gpu' functions is not allowed`);
        }
        state.inUseGpuScope = true;
      }
    },
    exit: functionOnExit,
  },

  FunctionDeclaration: {
    enter(path, state) {
      if (containsUseGpuDirective(path.node) && getEmbeddedTypegpuMetadata(path) === undefined) {
        fnNodeToTranspiledMap.set(path.node, transpile(this, path.node));
        if (state.inUseGpuScope) {
          throw new Error(`Nesting 'use gpu' functions is not allowed`);
        }
        state.inUseGpuScope = true;
      }
    },
    exit: functionOnExit,
  },

  CallExpression: {
    exit(path, state) {
      const node = path.node;

      if (isShellImplementationCall(node, state)) {
        const implementation = node.arguments[0];

        if (
          implementation &&
          // If it contains a 'use gpu' directive, it has already been transpiled
          (implementation.type === 'FunctionExpression' ||
            implementation.type === 'ArrowFunctionExpression') &&
          !containsUseGpuDirective(implementation)
        ) {
          state.assignMetadata(
            path.get('arguments.0') as NodePath<
              t.ArrowFunctionExpression | t.FunctionDeclaration | t.FunctionExpression
            >,
            getFunctionName(path.get('arguments.0')),
            transpile(this, implementation),
          );
        }
      }
    },
  },
};

export function originalMappingFor(combinedMap: SourceMap | EncodedSourceMap): SourceTracker {
  const tracker = new TraceMap({
    ...combinedMap,
    version: 3,
    file: combinedMap.file ?? null,
    sourcesContent: combinedMap.sourcesContent ?? [],
  });

  const sourceFor = (node: t.Node) => {
    if (!node.loc) {
      return undefined;
    }
    const {
      line,
      column,
      source: filename,
    } = originalPositionFor(tracker, {
      line: node.loc.start.line,
      column: node.loc.start.column,
    });
    if (line === null || column === null || filename === null) {
      return undefined;
    }
    return { line, column, filename };
  };

  return {
    position: (node) => {
      const source = sourceFor(node);
      if (source) {
        return [source.line, source.column];
      }
    },
    filename: (node) => {
      const source = sourceFor(node);
      return source?.filename;
    },
  };
}
