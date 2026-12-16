import { isSnippet, type Snippet } from '../../data/snippet.ts';
import { getResolutionCtx } from '../../execMode.ts';
import type { ResolutionCtx } from '../../types.ts';
import * as wgsir from '../../wgsir/index.ts';

type ValueOrArray<T> = T | readonly T[];

function pushPart(
  ctx: ResolutionCtx,
  parts: (string | wgsir.Node)[],
  part: Snippet | string | number,
) {
  if (isSnippet(part)) {
    parts.push(ctx.resolveSnippet(part).value);
  } else {
    // Numbers are stringified, because bare numbers in `parts` are IR nodes
    parts.push(String(part));
  }
}

/**
 * "The reverse of snipping"
 * Builds a raw expression out of a WGSL template, with resolved snippets in place of the holes.
 *
 * The result has no type yet, `rsnip` fills it in.
 *
 * Raw expressions can only be flattened to WGSL. Prefer building proper IR nodes wherever
 * the shape of the code is known, so that other targets can consume it.
 */
export function stitch(
  strings: TemplateStringsArray,
  ...snippets: ValueOrArray<Snippet | string | number | undefined>[]
): wgsir.RawExprNode {
  const ctx = getResolutionCtx() as ResolutionCtx;

  const parts: (string | wgsir.Node)[] = [];
  for (let i = 0; i < strings.length; ++i) {
    if (strings[i] !== '') {
      parts.push(strings[i] as string);
    }
    const snippet = snippets[i];
    if (Array.isArray(snippet)) {
      // Joining the defined elements with ', '
      let first = true;
      for (const element of snippet) {
        if (element === undefined) {
          continue;
        }
        if (!first) {
          parts.push(', ');
        }
        pushPart(ctx, parts, element);
        first = false;
      }
    } else if (snippet !== undefined && snippet !== '') {
      pushPart(ctx, parts, snippet as Snippet | string | number);
    }
  }
  return [wgsir.rawExprKind, undefined as unknown as wgsir.TypeNode, parts];
}
