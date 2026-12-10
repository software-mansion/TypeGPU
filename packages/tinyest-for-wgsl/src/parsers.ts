import type * as babel from '@babel/types';
import type * as acorn from 'acorn';
import * as tinyest from 'tinyest';
import type {
  Context,
  JsNode,
  Scope,
  TranspilationOptions,
  TranspilationResult,
  Transpile,
  Transpilers,
} from './types.ts';
import { tryFindExternalChain } from './externals.ts';
import {
  acornTranspilers,
  babelTranspilers,
  transpileAcornProperty,
  transpileBabelObjectProperty,
} from './transpilers.ts';
import { extractFunctionParts } from './functionParts.ts';
import { extractBindingNames, parseObjectPattern } from './patterns.ts';

const { NodeTypeCatalog: NODE } = tinyest;

function createContext(opts: TranspilationOptions): Context {
  return {
    externalNames: new Map(),
    ignoreExternalDepth: 0,
    visitedNodes: new Set(),
    // Params get declared one by one, as their default values are transpiled
    stack: [{ declaredNames: [] }],
    generatedSourceMap: new Map(),
    opts,
  };
}

function createLegacyTraspilers() {
  return {
    ...babelTranspilers,
    ...acornTranspilers,

    ObjectExpression(ctx, node, transpile) {
      const objectProperties = node.properties.map((prop) => {
        if (prop.type === 'SpreadElement') {
          throw new Error('Spread elements are not supported in TGSL.');
        }

        if (prop.type === 'ObjectMethod' || (prop.type === 'Property' && prop.method)) {
          throw new Error('Object method elements are not supported in TGSL.');
        }

        return prop.type === 'Property'
          ? transpileAcornProperty(ctx, prop, transpile)
          : transpileBabelObjectProperty(ctx, prop, transpile);
      });

      if (objectProperties.some((prop) => /* computed */ prop[2])) {
        return [NODE.objectExpr, objectProperties] as tinyest.ObjectExpression;
      }

      const obj: Record<string, tinyest.Expression> = {};
      const seenKeys = new Set<string>();

      for (const prop of objectProperties) {
        const key = prop[0] as string;
        if (seenKeys.has(key)) {
          throw new Error(`Duplicate object property key: '${key}'.`);
        }
        seenKeys.add(key);
        obj[key] = /* value */ prop[1];
      }

      return [NODE.objectExpr, obj] as tinyest.ObjectExpression;
    },
  } as Transpilers<JsNode>;
}

function createParser(kind: 'acorn' | 'babel' | 'legacy') {
  const transpilers = (
    kind === 'acorn'
      ? acornTranspilers
      : kind === 'babel'
        ? babelTranspilers
        : createLegacyTraspilers()
  ) as Transpilers<JsNode>;

  const transpile: Transpile<JsNode> = (ctx, node) => {
    const transpiler = transpilers[node.type];

    if (!transpiler) {
      throw new Error(`Unsupported JS functionality: ${node.type}`);
    }

    let result: tinyest.AnyNode;
    if (ctx.ignoreExternalDepth === 0) {
      // Check if the node is an external prop access chain, and if so,
      // add it to externals and swap the AST node for an identifier.
      const externalChain = tryFindExternalChain(ctx, node);
      if (externalChain) {
        ctx.externalNames.set(externalChain, externalChain);
        result = ctx.opts.verboseNodes ? [NODE.identifier, externalChain] : externalChain;
      }
    }
    // @ts-ignore <too much for typescript, it seems :/ >
    result ??= transpiler(ctx, node, transpile);

    if (Array.isArray(result) && !ctx.generatedSourceMap.has(result)) {
      const maybeSource = ctx.opts.sourceMap?.(node);
      if (maybeSource) {
        ctx.generatedSourceMap.set(result, maybeSource);
      }
    }

    return result;
  };

  return {
    transpileFn(rootNode: JsNode, options: TranspilationOptions): TranspilationResult {
      const { params: rawParams, body } = extractFunctionParts(rootNode);
      const ctx = createContext(options);
      const paramScope = ctx.stack[0] as Scope;

      // Just like in JS, a default value can only reference params declared before it,
      // so a param is declared only after its own default value has been transpiled.
      const params = rawParams.map((param): tinyest.FuncParameter => {
        let transpiled: tinyest.FuncParameter;

        if (param.type === 'Identifier') {
          transpiled = param.name;
        } else if (param.type === 'ObjectPattern') {
          transpiled = parseObjectPattern(param);
        } else {
          // AssignmentPattern - validateFunction guarantees `param.left` is an Identifier
          const binding = (param.left as babel.Identifier | acorn.Identifier).name;
          const defaultValue = transpile(ctx, param.right) as tinyest.Expression;
          transpiled = [NODE.assignmentPattern, binding, defaultValue];
        }

        paramScope.declaredNames.push(...extractBindingNames(transpiled));
        return transpiled;
      });

      const tinyestBody = transpile(ctx, body);

      if (body.type === 'BlockStatement') {
        return {
          params,
          body: tinyestBody as tinyest.Block,
          externalNames: ctx.externalNames,
          sourceMap: ctx.generatedSourceMap,
        };
      }

      return {
        params,
        body: [NODE.block, [[NODE.return, tinyestBody as tinyest.Expression]]],
        externalNames: ctx.externalNames,
        sourceMap: ctx.generatedSourceMap,
      };
    },

    transpileNode(node: JsNode, options: TranspilationOptions): tinyest.AnyNode {
      return transpile(createContext(options), node);
    },
  };
}

const parsers = {
  acorn: createParser('acorn'),
  babel: createParser('babel'),
};

let legacyParser: ReturnType<typeof createParser> | undefined = undefined;

export function transpileAcornFn(
  rootNode: acorn.AnyNode,
  options: TranspilationOptions<acorn.AnyNode> = {},
): TranspilationResult {
  return parsers.acorn.transpileFn(rootNode, options as TranspilationOptions);
}

export function transpileAcornNode(
  rootNode: acorn.AnyNode,
  options: Omit<TranspilationOptions, 'sourceMap'> = {},
): tinyest.AnyNode {
  return parsers.acorn.transpileNode(rootNode, options);
}

export function transpileBabelFn(
  rootNode: babel.Node,
  options: TranspilationOptions<babel.Node> = {},
): TranspilationResult {
  return parsers.babel.transpileFn(rootNode, options as TranspilationOptions);
}

export function transpileBabelNode(
  rootNode: babel.Node,
  options: Omit<TranspilationOptions, 'sourceMap'> = {},
): tinyest.AnyNode {
  return parsers.babel.transpileNode(rootNode, options);
}

/**
 * @deprecated Use {@link transpileAcornFn} or {@link transpileBabelFn} instead.
 */
export function transpileFn(rootNode: JsNode): TranspilationResult {
  if (legacyParser === undefined) {
    legacyParser = createParser('legacy');
  }
  return legacyParser.transpileFn(rootNode, {});
}

/**
 * @deprecated Use {@link transpileAcornNode} or {@link transpileBabelNode} instead.
 */
export function transpileNode(rootNode: JsNode): tinyest.AnyNode {
  if (legacyParser === undefined) {
    legacyParser = createParser('legacy');
  }
  return legacyParser.transpileNode(rootNode, {});
}
