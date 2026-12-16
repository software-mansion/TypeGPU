import type { ResolutionCtx, ResolvedSnippet } from 'typegpu/~internal';

/**
 * The WebGL resource each global variable node was declared for. The flattener reports
 * declarations by node, and the root looks up what to bind to them here.
 */
const resources = new WeakMap<object, object>();

/** Declares a global variable for a WebGL resource, see {@link resourceOf} */
export function declareResource(
  ctx: ResolutionCtx,
  resource: object,
  options: Parameters<ResolutionCtx['gen']['declareGlobalVar']>[0],
): ResolvedSnippet {
  const snippet = ctx.gen.declareGlobalVar(options);
  resources.set(snippet.value as object, resource);
  return snippet;
}

export function resourceOf(node: object): object | undefined {
  return resources.get(node);
}
