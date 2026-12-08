import { useEffect, useState } from 'react';
import type { HighlighterCore } from 'shiki/core';
import type { Target } from './trace.ts';

export interface Token {
  /** Where it starts in the code. */
  offset: number;
  content: string;
  /** A CSS colour, as a variable that `explorer.css` sets for light and dark pages. */
  color?: string;
  fontStyle?: number;
}

let loading: Promise<HighlighterCore> | undefined;

/**
 * Shiki, with just the two shader languages, loaded the first time a function is finished.
 * Its colours are CSS variables, so the explorer's own palette decides how they look.
 */
export function loadHighlighter() {
  loading ??= (async () => {
    const [{ createHighlighterCore, createCssVariablesTheme }, { createJavaScriptRegexEngine }] =
      await Promise.all([import('shiki/core'), import('shiki/engine/javascript')]);
    const [wgsl, glsl] = await Promise.all([
      import('@shikijs/langs/wgsl'),
      import('@shikijs/langs/glsl'),
    ]);
    return createHighlighterCore({
      themes: [createCssVariablesTheme({ name: 'explorer', variablePrefix: '--code-' })],
      langs: [wgsl.default, glsl.default],
      engine: createJavaScriptRegexEngine(),
    });
  })();
  return loading;
}

/** The highlighter, once it has loaded. */
export function useHighlighter() {
  const [highlighter, setHighlighter] = useState<HighlighterCore>();
  useEffect(() => {
    let current = true;
    loadHighlighter().then(
      (loaded) => current && setHighlighter(loaded),
      // Without it, code simply stays unhighlighted.
      () => {},
    );
    return () => {
      current = false;
    };
  }, []);
  return highlighter;
}

/** The code's tokens, a line at a time. */
export function tokenize(highlighter: HighlighterCore, code: string, target: Target): Token[][] {
  return highlighter
    .codeToTokensBase(code, { lang: target, theme: 'explorer' })
    .map((line) =>
      line.map(({ offset, content, color, fontStyle }) => ({ offset, content, color, fontStyle })),
    );
}
