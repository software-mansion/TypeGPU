/**
 * Instruments modules that use `runtime()` before they are evaluated at build time: functions
 * get their IR and a way to read what they capture, for `capture()` to find.
 */

import * as parser from '@babel/parser';
import _traverse, { type Binding, type NodePath, type Scope } from '@babel/traverse';
import * as t from '@babel/types';
import MagicString from 'magic-string';
import { functionToIR, UnsupportedSyntaxError } from '../ir/fromJs.ts';
import type { Func } from '../ir/nodes.ts';

let traverse = _traverse;
if (typeof (traverse as unknown as { default: typeof traverse }).default === 'function') {
  traverse = (traverse as unknown as { default: typeof traverse }).default;
}

type FunctionPath = NodePath<
  t.ArrowFunctionExpression | t.FunctionExpression | t.FunctionDeclaration | t.ObjectMethod
>;

const PRELUDE = [
  'const __tgpuMark = (fn, meta) => ((globalThis.__TYPEGPU_PRUNE_FUNCTIONS__ ??= new WeakMap()).set(fn, meta), fn);',
  // Methods and accessors can't be wrapped where they are, so they're marked once their object exists
  'const __tgpuMarkMembers = (object, members) => { for (const [key, kind, meta] of members) __tgpuMark(Object.getOwnPropertyDescriptor(object, key)[kind], meta); return object; };',
].join(' ');
/** Methods that change the object they are called on, for telling what is state of a module */
const MUTATORS =
  /^(?:set|add|delete|clear|push|pop|shift|unshift|splice|sort|reverse|fill|copyWithin)$/;
/** The namespaces of `typegpu`. Captured one member at a time, as they'd never fit in a bundle whole */
const TYPEGPU_NAMESPACES = new Set(['d', 'std', 'tgpu', 'common']);

/** Imports `runtime`, or TypeGPU as a whole */
const IMPORTS_MARKER = /\bimport\b[^;'"]*(?:\bruntime\b|\*)[^;'"]*\bfrom\s*['"]typegpu['"]/;

/** Whether a module imports TypeGPU. Skips over imports in the comments of TypeGPU itself */
export function usesTypegpu(code: string): boolean {
  return (
    /^(?!\s*\*)[^\n]*\bfrom\s*['"]typegpu(\/|['"])/m.test(code) &&
    !code.includes('typegpu/~internal')
  );
}

/**
 * Whether functions of a module may end up at runtime. Those of modules that use TypeGPU can't
 * stay imports, as the import would bring TypeGPU along
 */
export function mayHaveRuntimeFunctions(code: string): boolean {
  return IMPORTS_MARKER.test(code) || usesTypegpu(code);
}

function isWithin(scope: Scope | undefined, ancestor: Scope): boolean {
  for (let current = scope; current; current = current.parent) {
    if (current === ancestor) {
      return true;
    }
  }
  return false;
}

function importOf(binding: Binding): { source: string; name: string } | undefined {
  const spec = binding.path.node;
  const decl = binding.path.parent;
  if (binding.kind !== 'module' || !t.isImportDeclaration(decl)) {
    return undefined;
  }
  const name = t.isImportSpecifier(spec)
    ? t.isIdentifier(spec.imported)
      ? spec.imported.name
      : spec.imported.value
    : t.isImportDefaultSpecifier(spec)
      ? 'default'
      : '*';
  return { source: decl.source.value, name };
}

function hasUseGpu({ body }: t.Function): boolean {
  return t.isBlockStatement(body) && body.directives.some((item) => item.value.value === 'use gpu');
}

/**
 * Code of a GPU function. The implementation of a shell is told by where it is, which it's taken
 * out of, so it gets the directive if it has none
 */
function withUseGpu(code: string, fn: t.Function): string {
  const { body } = fn;
  const at = (position: number | null | undefined) => (position ?? 0) - (fn.start ?? 0);
  const text = code.slice(fn.start ?? 0, fn.end ?? 0);
  if (hasUseGpu(fn)) {
    return text;
  }
  const start = at(body.start);
  return t.isBlockStatement(body)
    ? `${text.slice(0, start + 1)} 'use gpu'; ${text.slice(start + 1)}`
    : `${text.slice(0, text.indexOf('=>', at(fn.params.at(-1)?.end ?? fn.start)) + 2)} { 'use gpu'; return (${code.slice(body.start ?? 0, body.end ?? 0)}); }`;
}

/** Whether something referred to is changed there, as in `ref.a = 1` or `ref.push(1)` */
function isMutation(ref: NodePath): boolean {
  let path = ref;
  let last: string | undefined;
  while (path.parentPath?.isMemberExpression() && path.key === 'object') {
    path = path.parentPath;
    const { property, computed } = path.node as t.MemberExpression;
    last = !computed && t.isIdentifier(property) ? property.name : undefined;
  }
  const { parentPath: parent } = path;
  return (
    (path !== ref &&
      ((parent?.isAssignmentExpression() && path.key === 'left') ||
        parent?.isUpdateExpression() ||
        parent?.isUnaryExpression({ operator: 'delete' }))) ||
    (!!parent?.isCallExpression() && path.key === 'callee' && MUTATORS.test(last ?? ''))
  );
}

function isGpuFunction(path: FunctionPath): boolean {
  if (hasUseGpu(path.node)) {
    return true;
  }
  // The implementation of a shell, `tgpu.fn(...)(impl)`, which unplugin-typegpu looks for by its shape
  const { parent } = path;
  return t.isCallExpression(parent) && t.isCallExpression(parent.callee);
}

function staticKey(prop: t.ObjectProperty | t.ObjectMethod): string | undefined {
  if (prop.computed) {
    return undefined;
  }
  return t.isIdentifier(prop.key)
    ? prop.key.name
    : t.isStringLiteral(prop.key) || t.isNumericLiteral(prop.key)
      ? String(prop.key.value)
      : undefined;
}

/** The key of a method or accessor, unless what comes after it in the object may replace it */
function memberKey(path: NodePath<t.ObjectMethod>): string | undefined {
  const { properties } = path.parent as t.ObjectExpression;
  const key = staticKey(path.node);
  const isAccessor = path.node.kind !== 'method';
  const replaced = properties.slice(properties.indexOf(path.node) + 1).some((prop) => {
    if (t.isSpreadElement(prop) || staticKey(prop) === undefined) {
      return true;
    }
    const isPair = isAccessor && t.isObjectMethod(prop) && prop.kind !== 'method';
    return staticKey(prop) === key && !isPair;
  });
  return replaced ? undefined : key;
}

/** Shells come from TypeGPU, and so does `runtime`, though what it's given stays on the CPU */
const isShell = (from: ReturnType<typeof importOf>) =>
  from?.source === 'typegpu' && from.name !== 'runtime';

/** Whether a function within one with an IR is for the GPU: a directive, or a shell from TypeGPU it's given to */
function isNestedGpuFunction(path: NodePath): path is FunctionPath {
  if (
    !path.isArrowFunctionExpression() &&
    !path.isFunctionExpression() &&
    !path.isFunctionDeclaration()
  ) {
    return false;
  }
  const { body } = path.node;
  if (t.isBlockStatement(body) && body.directives.some((item) => item.value.value === 'use gpu')) {
    return true;
  }
  const { parent } = path;
  let callee: t.Node = t.isCallExpression(parent) ? parent.callee : path.node;
  if (!t.isCallExpression(callee)) {
    return false;
  }
  while (t.isCallExpression(callee) || t.isMemberExpression(callee)) {
    callee = t.isCallExpression(callee) ? callee.callee : callee.object;
  }
  const binding = t.isIdentifier(callee) ? path.scope.getBinding(callee.name) : undefined;
  return !!binding && isShell(importOf(binding));
}

const isGlobal = (node: t.Node, name: string) =>
  t.isMemberExpression(node) &&
  t.isIdentifier(node.object, { name: 'globalThis' }) &&
  t.isIdentifier(node.property, { name });

/** Whether it's a GPU function as unplugin-typegpu leaves it: `($ => (globalThis.__TYPEGPU_META__ ??= ...)...)({})` */
function isTransformedGpuFunction(path: NodePath): path is NodePath<t.CallExpression> {
  const { node } = path;
  if (!t.isCallExpression(node) || !t.isArrowFunctionExpression(node.callee)) {
    return false;
  }
  const { params, body } = node.callee;
  let first: t.Node = body;
  while (t.isLogicalExpression(first) || t.isCallExpression(first) || t.isMemberExpression(first)) {
    first = t.isLogicalExpression(first)
      ? first.left
      : t.isCallExpression(first)
        ? first.callee
        : first.object;
  }
  return (
    t.isIdentifier(params[0], { name: '$' }) &&
    t.isAssignmentExpression(first) &&
    isGlobal(first.left, '__TYPEGPU_META__')
  );
}

/** What unplugin-typegpu gives a name in `(globalThis.__TYPEGPU_AUTONAME__ ?? (a => a))(value, name)` */
function unwrapNamed({ callee, arguments: args }: t.CallExpression): t.Expression | undefined {
  return t.isLogicalExpression(callee) && isGlobal(callee.left, '__TYPEGPU_AUTONAME__')
    ? (args[0] as t.Expression)
    : undefined;
}

export interface MarkOptions {
  /** Resolves an import of this module to a path, for imports runtime functions keep */
  resolve?: ((source: string) => Promise<string | undefined>) | undefined;
  /** Gives functions their IR even if the module uses neither TypeGPU nor `runtime()` */
  always?: boolean | undefined;
  /** Whether the module belongs to a library made for TypeGPU */
  library?: boolean | undefined;
  /** Whether a module, by its resolved path, uses TypeGPU */
  usesTypegpu?: ((path: string) => Promise<boolean>) | undefined;
}

export async function markRuntimeFunctions(
  code: string,
  filename: string,
  options: MarkOptions = {},
): Promise<{ code: string; map: ReturnType<MagicString['generateMap']> } | undefined> {
  if (!options.always && !mayHaveRuntimeFunctions(code)) {
    return undefined;
  }
  const ast = parser.parse(code, {
    sourceType: 'module',
    sourceFilename: filename,
    plugins: /\.[cm]?tsx?$/.test(filename)
      ? filename.endsWith('x')
        ? ['typescript', 'jsx']
        : ['typescript']
      : ['jsx'],
  });

  const s = new MagicString(code);
  const locate = (node: t.Node) =>
    `${filename}:${node.loc?.start.line ?? 0}:${(node.loc?.start.column ?? 0) + 1}`;
  const importedFromTypegpu = (scope: Scope, node: t.Node): string | undefined => {
    const binding = t.isIdentifier(node) ? scope.getBinding(node.name) : undefined;
    const from = binding && importOf(binding);
    return from?.source === 'typegpu' ? from.name : undefined;
  };
  const isMarker = (scope: Scope, node: t.Node | null | undefined): boolean =>
    // Either `runtime`, or `typegpu.runtime` of the module as a whole
    t.isMemberExpression(node) && t.isIdentifier(node.property, { name: 'runtime' })
      ? importedFromTypegpu(scope, node.object) === '*'
      : !!node && importedFromTypegpu(scope, node) === 'runtime';
  const isMarkerCall = (scope: Scope, node: t.Node | null | undefined): boolean =>
    t.isCallExpression(node) &&
    (isMarker(scope, node.callee) ||
      (t.isMemberExpression(node.callee) && isMarker(scope, node.callee.object)));

  const sources = new Map<string, string>();
  const gpuSources = new Set<string>();
  const functions: { path: FunctionPath; explicit: boolean }[] = [];
  /** Outer ones first */
  const objects: NodePath<t.ObjectExpression>[] = [];
  /** Functions marked with `runtime()`, and everything within them */
  const explicits = new Set<t.Node>();
  const notes: string[] = [];
  /** Values that differ each time, made while the module loads */
  const note = (path: NodePath<t.CallExpression | t.NewExpression>) => {
    const { callee, arguments: args } = path.node;
    const text = code.slice(callee.start ?? 0, callee.end ?? 0);
    const varies = t.isNewExpression(path.node)
      ? text === 'Date' && args.length === 0
      : /^(?:Math\.random|(?:Date|performance)\.now|crypto\.(?:getRandomValues|randomUUID))$/.test(
          text,
        );
    if (
      varies &&
      !path.getFunctionParent() &&
      !path.scope.getBinding(text.split('.')[0] as string)
    ) {
      notes.push(
        `${locate(path.node)}: ${text} is called when the module loads, which is at build time for what precompile() uses of it. Everyone gets the value from then.`,
      );
    }
  };
  /** Functions marked by name, as in `runtime(run)` */
  const markedByName = new Set<t.Node>();
  traverse(ast, {
    CallExpression(path) {
      const [arg] = path.node.arguments;
      if (isMarkerCall(path.scope, path.node) && t.isIdentifier(arg)) {
        const node = path.scope.getBinding(arg.name)?.path.node;
        markedByName.add((t.isVariableDeclarator(node) ? node.init : node) as t.Node);
      }
    },
  });
  traverse(ast, {
    // Scopes know nothing of these, though they are variables
    'TSEnumDeclaration|TSModuleDeclaration'(path: NodePath) {
      const { id } = path.node as t.TSEnumDeclaration | t.TSModuleDeclaration;
      const { scope } = path;
      if (t.isIdentifier(id) && !scope.hasOwnBinding(id.name)) {
        scope.bindings[id.name] = {
          identifier: id,
          scope,
          path,
          kind: 'const',
          constantViolations: [] as NodePath[],
          referencePaths: [] as NodePath[],
        } as Binding;
      }
    },
  } as Parameters<typeof traverse>[1]);
  traverse(ast, {
    CallExpression: note,
    NewExpression: note,
    ImportDeclaration(path) {
      sources.set(path.node.source.value, path.node.source.value);
    },
    Function(path) {
      if (
        hasUseGpu(path.node) ||
        // What unplugin-typegpu put around one
        (path.parentPath && path.key === 'callee' && isTransformedGpuFunction(path.parentPath))
      ) {
        path.skip();
        return;
      }
      if (
        !path.isArrowFunctionExpression() &&
        !path.isFunctionExpression() &&
        !path.isFunctionDeclaration() &&
        !path.isObjectMethod()
      ) {
        return;
      }
      if (isGpuFunction(path) || (path.isFunctionDeclaration() && !path.node.id)) {
        return;
      }
      // What a runtime function has inside is a part of its own IR. It can be called at build time
      // too, though, and then the functions it makes are ones to leave for runtime
      const explicit =
        isMarkerCall(path.scope, path.parent) ||
        markedByName.has(path.node) ||
        !!path.findParent((parent) => explicits.has(parent.node));
      if (explicit) {
        explicits.add(path.node);
      }
      functions.push({ path, explicit });
    },
    ObjectExpression(path) {
      objects.push(path);
    },
  });
  await Promise.all(
    [...sources.keys()].map(async (source) => {
      const resolved = await options.resolve?.(source);
      if (resolved !== undefined) {
        sources.set(source, resolved);
        if (await options.usesTypegpu?.(resolved)) {
          gpuSources.add(source);
        }
      }
    }),
  );

  /** The variables that tell apart what changing bindings hold, by binding */
  const cells = new Map<Binding, string | { error: string }>();
  const cellOf = (binding: Binding): string | { error: string } => {
    const existing = cells.get(binding);
    if (existing) {
      return existing;
    }
    const name = `__tgpuCell${cells.size}_${binding.identifier.name}`;
    const { path } = binding;
    let result: string | { error: string } = name;
    const owner = binding.scope.path;
    if (binding.kind === 'var' && owner.isProgram()) {
      s.appendLeft(owner.node.body[0]?.start ?? 0, `const ${name} = {};`);
    } else if (path.isVariableDeclarator() && binding.kind !== 'var') {
      const statement = path.parentPath;
      const container = statement?.parentPath;
      if (statement && (container?.isBlockStatement() || container?.isProgram())) {
        // Goes after what marks a function that ends there too
        s.appendRight(statement.node.end ?? 0, `;const ${name} = {};`);
      } else if (statement && container?.isExportNamedDeclaration()) {
        s.appendRight(container.node.end ?? 0, `;const ${name} = {};`);
      } else {
        result = { error: `'${binding.identifier.name}' changes, and is declared in a loop` };
      }
    } else if (binding.kind === 'param' || binding.kind === 'var') {
      const fn = owner as FunctionPath;
      if (t.isBlockStatement(fn.node.body)) {
        s.appendLeft((fn.node.body.start ?? 0) + 1, `const ${name} = {};`);
      } else {
        result = { error: `'${binding.identifier.name}' is a parameter that changes` };
      }
    } else {
      result = { error: `'${binding.identifier.name}' changes` };
    }
    cells.set(binding, result);
    return result;
  };

  const instrument = (path: FunctionPath, explicit: boolean): string => {
    const captures = new Map<string, string>();
    let error: string | undefined;
    const within = (ref: NodePath) => isWithin(ref.scope, path.scope);

    const outside = (scope: Scope, name: string): Binding | undefined => {
      const binding = scope.getBinding(name);
      return binding && !isWithin(binding.scope, path.scope) ? binding : undefined;
    };
    // Babel nodes know nothing of their scope, so it's worked out ahead
    const scopes = new Map<t.Node, Scope>();
    const gpuFunctions = new Map<t.Node, { path: NodePath; scope: Scope }>();
    path.traverse({
      enter(inner) {
        scopes.set(inner.node, inner.scope);
        if (isNestedGpuFunction(inner)) {
          gpuFunctions.set(inner.node, { path: inner, scope: inner.scope });
        } else if (isTransformedGpuFunction(inner)) {
          const { scope } = inner.get('callee') as NodePath;
          gpuFunctions.set(inner.node, { path: inner, scope });
        }
      },
    });
    const scopeOf = (node: t.Node) => scopes.get(node) ?? path.scope;

    const add = (key: string, access: string, binding: Binding) => {
      if (captures.has(key)) {
        return;
      }
      const parts = [`value: () => ${access}`];
      const from = importOf(binding);
      const writes = binding.constantViolations.some(within);
      if (
        !from &&
        binding.scope.path.isProgram() &&
        (writes || binding.referencePaths.some((ref) => within(ref) && isMutation(ref)))
      ) {
        parts.push('moduleState: true');
      }
      if (from) {
        const source = sources.get(from.source) ?? from.source;
        const gpu = gpuSources.has(from.source);
        parts.push(`import: ${JSON.stringify({ source, name: from.name, ...(gpu && { gpu }) })}`);
      } else if (binding.constantViolations.length > 0) {
        const cell = cellOf(binding);
        if (typeof cell === 'object') {
          error ??= cell.error;
        } else {
          parts.push(`cell: () => ${cell}`, `writes: ${writes}`);
        }
      }
      captures.set(key, `{ ${parts.join(', ')} }`);
    };

    /**
     * Whether an expression has the same value each time, known at build time: literals, and
     * variables from outside of the function that never change
     */
    const isStatic = (node: t.Node): boolean => {
      if (t.isTSAsExpression(node) || t.isTSNonNullExpression(node)) {
        return isStatic(node.expression);
      }
      if (t.isIdentifier(node)) {
        const binding = outside(scopeOf(node), node.name);
        return !!binding && binding.constantViolations.length === 0;
      }
      if (t.isMemberExpression(node)) {
        return typegpuData(node) !== undefined;
      }
      if (t.isObjectExpression(node)) {
        return node.properties.every(
          (prop) => t.isObjectProperty(prop) && !prop.computed && isStatic(prop.value),
        );
      }
      if (t.isArrayExpression(node)) {
        return node.elements.every((item) => item !== null && isStatic(item));
      }
      return t.isCallExpression(node)
        ? isFoldable(node)
        : t.isLiteral(node) && !t.isTemplateLiteral(node);
    };
    /** The name of a member of the `d` namespace of TypeGPU */
    const typegpuData = (node: t.Node): string | undefined => {
      if (
        !t.isMemberExpression(node) ||
        node.computed ||
        !t.isIdentifier(node.object) ||
        !t.isIdentifier(node.property)
      ) {
        return undefined;
      }
      const binding = outside(scopeOf(node.object), node.object.name);
      const from = binding && importOf(binding);
      const isData =
        (from?.source === 'typegpu' && from.name === 'd') ||
        (from?.source === 'typegpu/data' && from.name === '*');
      return isData ? node.property.name : undefined;
    };
    /** Schemas of vectors, matrices and scalars make values, which can be changed, so they are called at runtime */
    const isFoldable = (node: t.CallExpression): boolean => {
      const name = typegpuData(node.callee);
      return (
        name !== undefined &&
        !/^(vec|mat|bool|[fiu]\d)/.test(name) &&
        node.arguments.every((arg) => isStatic(arg))
      );
    };
    const folds: string[] = [];

    let ir: Func | undefined;
    try {
      ir = functionToIR(path.node, {
        captured(node) {
          const scope = scopeOf(node);
          if (!scope.getBinding(node.name) && node.name !== 'undefined') {
            captures.set(node.name, '{ global: true, value: () => undefined }');
            return node.name;
          }
          const binding = outside(scope, node.name);
          if (!binding) {
            return undefined;
          }
          add(node.name, node.name, binding);
          return node.name;
        },
        capturedMember(node) {
          if (node.computed || !t.isIdentifier(node.object) || !t.isIdentifier(node.property)) {
            return undefined;
          }
          const binding = outside(scopeOf(node.object), node.object.name);
          const from = binding && importOf(binding);
          const isNamespace =
            from?.name === '*' || (from?.source === 'typegpu' && TYPEGPU_NAMESPACES.has(from.name));
          if (!binding || !isNamespace) {
            return undefined;
          }
          const chain = `${node.object.name}.${node.property.name}`;
          add(chain, chain, binding);
          return chain;
        },
        fold(node) {
          const [first, count] = node.arguments;
          const whole = isFoldable(node);
          // `d.arrayOf(T, n)` is `d.arrayOf(T)(n)`, so a length known only at runtime can wait
          const partial =
            !whole &&
            /^(dis)?arrayOf$/.test(typegpuData(node.callee) ?? '') &&
            node.arguments.length === 2 &&
            isStatic(first as t.Node) &&
            t.isExpression(count);
          if (!whole && !partial) {
            return undefined;
          }
          const slice = (from: t.Node, to: t.Node) => code.slice(from.start ?? 0, to.end ?? 0);
          const text = whole ? slice(node, node) : `${slice(node.callee, first as t.Node)})`;
          const name = `#${folds.length}`;
          folds.push(text);
          captures.set(name, `{ value: () => ${text} }`);
          return { captured: name, ...(partial && { rest: count as t.Expression }) };
        },
        unwrapCall(node) {
          const { callee } = node;
          const named = unwrapNamed(node);
          if (named) {
            return named;
          }
          const [fn] = node.arguments as t.Expression[];
          if (isMarker(scopeOf(node), callee)) {
            return fn;
          }
          if (!fn || !t.isMemberExpression(callee) || !isMarker(scopeOf(callee), callee.object)) {
            return undefined;
          }
          if (t.isIdentifier(callee.property, { name: 'staged' })) {
            return fn;
          }
          // Everything exists by the time a runtime function runs, so there's nothing to wait for
          return t.isIdentifier(callee.property, { name: 'init' })
            ? t.callExpression(fn, [])
            : undefined;
        },
        gpuFunction(node) {
          const inner = gpuFunctions.get(node);
          if (!inner) {
            return undefined;
          }
          // Variables from around the runtime function are in scope of its captures, the rest are given
          const uses = new Set<string>();
          inner.path.traverse({
            Identifier(id) {
              const binding = id.isReferencedIdentifier() && id.scope.getBinding(id.node.name);
              if (
                binding &&
                isWithin(binding.scope, path.scope) &&
                !isWithin(binding.scope, inner.scope)
              ) {
                uses.add(id.node.name);
              }
            },
          });
          // Named as it would be in place, as that ends up in the WGSL
          const { parent } = inner.path;
          const label =
            t.isVariableDeclarator(parent) && t.isIdentifier(parent.id)
              ? parent.id.name
              : t.isObjectProperty(parent) && !parent.computed && t.isIdentifier(parent.key)
                ? parent.key.name
                : t.isFunctionDeclaration(node)
                  ? node.id?.name
                  : undefined;
          const name = `#${folds.length}`;
          const text = inner.path.isFunction()
            ? withUseGpu(code, inner.path.node)
            : code.slice(node.start ?? 0, node.end ?? 0);
          folds.push(text);
          captures.set(
            name,
            `{ value: () => (${[...uses].join(', ')}) => ${
              label === undefined ? `[${text}][0]` : `({ ${label}: ${text} }).${label}`
            } }`,
          );
          return { captured: name, uses: [...uses] };
        },
      });
    } catch (cause) {
      if (!(cause instanceof UnsupportedSyntaxError)) {
        throw cause;
      }
      error = `${cause.message} can't be used in runtime functions (${locate(cause.node)})`;
    }

    const parts = [
      `location: ${JSON.stringify(locate(path.node))}`,
      `explicit: ${explicit}`,
      ...(options.library ? ['library: true'] : []),
      ...(notes.length > 0 ? ['notes: __tgpuNotes'] : []),
      error !== undefined
        ? `error: ${JSON.stringify(error)}, captures: {}`
        : `ir: ${JSON.stringify(ir)}, captures: { ${Array.from(
            captures,
            ([key, item]) => `${JSON.stringify(key)}: ${item}`,
          ).join(', ')} }`,
    ];
    return `{ ${parts.join(', ')} }`;
  };

  const members = new Map<t.Node, string[]>();
  for (const { path, explicit } of functions) {
    const { node } = path;
    if (path.isObjectMethod()) {
      const key = memberKey(path);
      if (key !== undefined) {
        const kind = path.node.kind === 'method' ? 'value' : path.node.kind;
        const list = members.get(path.parent) ?? [];
        members.set(path.parent, list);
        list.push(
          `[${JSON.stringify(key)}, ${JSON.stringify(kind)}, ${instrument(path, explicit)}]`,
        );
      }
      continue;
    }
    const meta = instrument(path, explicit);
    if (path.isFunctionDeclaration()) {
      // Hoisted, so it can be marked before anything in its scope runs
      const parent = path.parentPath?.isExportDeclaration() ? path.parentPath : path;
      const container = parent.parentPath;
      if (container?.isBlockStatement()) {
        s.appendLeft(
          (container.node.start ?? 0) + 1,
          `__tgpuMark(${path.node.id?.name}, ${meta});`,
        );
      } else if (container?.isProgram()) {
        s.append(`\n;__tgpuMark(${path.node.id?.name}, ${meta});`);
      }
      continue;
    }
    s.appendLeft(node.start ?? 0, '__tgpuMark(');
    s.prependRight(node.end ?? 0, `, ${meta})`);
  }
  // After functions, so that the ones ending where an object they return does are closed after it
  for (const { node } of objects) {
    const marked = members.get(node);
    if (marked) {
      s.appendLeft(node.start ?? 0, '__tgpuMarkMembers(');
      s.prependRight(node.end ?? 0, `, [${marked.join(', ')}])`);
    }
  }
  s.prepend(
    `${PRELUDE}${notes.length > 0 ? ` const __tgpuNotes = ${JSON.stringify(notes)};` : ''}\n`,
  );

  return { code: s.toString(), map: s.generateMap({ source: filename, hires: true }) };
}
