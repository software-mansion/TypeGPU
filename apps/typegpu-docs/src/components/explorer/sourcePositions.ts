import { packages } from '@babel/standalone';
import type { Block } from '../../../../../packages/tinyest/src/index.ts';
import { transpileBabelFn } from '../../../../../packages/tinyest-for-wgsl/src/index.ts';

export type Range = readonly [start: number, end: number];

type BabelNode = Parameters<typeof transpileBabelFn>[0];

/**
 * A function from the user's source, transpiled a second time so that every tinyest node
 * (identifiers and external chains included) knows which characters it came from.
 */
export interface LocatedFunction {
  /** Character range of the whole function in the source. */
  range: Range;
  /** The body as the plugin emits it, serialized, used to match functions during resolution. */
  key: string;
  /** Equivalent body using verbose nodes, which the generator accepts in place of the plugin's. */
  body: Block;
  /** Source ranges of the nodes in `body`, keyed by node identity. */
  ranges: Map<unknown, Range>;
  externalNames: Set<string>;
  /** Whether the source gives the function no name of its own, as with arrow functions. */
  anonymous: boolean;
  /** Character ranges of the parameters in the source, type annotations included. */
  params: Range[];
}

const isFunction = (node: BabelNode) =>
  node.type === 'ArrowFunctionExpression' ||
  node.type === 'FunctionExpression' ||
  node.type === 'FunctionDeclaration' ||
  node.type === 'ObjectMethod';

function* walk(node: BabelNode): Generator<BabelNode> {
  yield node;
  for (const key of packages.types.VISITOR_KEYS[node.type] ?? []) {
    const child = (node as unknown as Record<string, unknown>)[key];
    for (const item of Array.isArray(child) ? child : [child]) {
      if (item && typeof item === 'object' && 'type' in item) {
        yield* walk(item as BabelNode);
      }
    }
  }
}

/** Transpiles every function in the source the same way `unplugin-typegpu` does, keeping positions. */
export function locateFunctions(source: string): LocatedFunction[] {
  let program: BabelNode;
  try {
    program = packages.parser.parse(source, {
      sourceType: 'module',
      plugins: ['typescript'],
    }).program as BabelNode;
  } catch {
    // The real compile reports syntax errors; positions are a best-effort extra.
    return [];
  }

  const located: LocatedFunction[] = [];
  for (const node of walk(program)) {
    if (!isFunction(node) || node.start == null || node.end == null) continue;
    try {
      const plain = transpileBabelFn(node);
      const verbose = transpileBabelFn(node, {
        verboseNodes: true,
        // The provider's tuple is meant for line and column; character offsets fit it just as well.
        sourceMap: (child) =>
          child.start != null && child.end != null ? [child.start, child.end] : undefined,
      });
      located.push({
        range: [node.start, node.end],
        key: JSON.stringify(plain.body),
        body: verbose.body,
        ranges: verbose.sourceMap as Map<unknown, Range>,
        externalNames: new Set(verbose.externalNames.keys()),
        anonymous:
          node.type === 'ArrowFunctionExpression' ||
          (node.type === 'FunctionExpression' && !node.id),
        params: (node as { params: BabelNode[] }).params.flatMap((param) =>
          param.start != null && param.end != null ? [[param.start, param.end] as const] : [],
        ),
      });
    } catch {
      // Plain JavaScript functions may use syntax that has no shader equivalent.
    }
  }
  return located;
}
