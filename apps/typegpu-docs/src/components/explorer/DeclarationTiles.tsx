import { X } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { HighlighterCore } from 'shiki/core';
import { tokenize } from './highlight.ts';
import type { Target, TraceDeclaration } from './trace.ts';

/** What sort of thing a WGSL declaration is, from its first keyword after any attributes. */
const kindOf = (code: string) =>
  /^\s*(?:@\w+(?:\([^)]*\))?\s*)*(struct|fn|var|const|override|alias)\b/.exec(code)?.[1];

function Highlighted({
  code,
  highlighter,
  target,
}: {
  code: string;
  highlighter: HighlighterCore | undefined;
  target: Target;
}) {
  if (!highlighter) return <>{code}</>;
  return tokenize(highlighter, code, target).flatMap((line, index) => {
    const parts: ReactNode[] = line.map((token) => (
      <span
        key={token.offset}
        style={{
          color: token.color,
          fontStyle: token.fontStyle && token.fontStyle & 1 ? 'italic' : undefined,
        }}
      >
        {token.content}
      </span>
    ));
    return index > 0 ? ['\n', ...parts] : parts;
  });
}

/**
 * The shader's declarations so far, as a stack of small tiles of code that grows as resolution
 * adds to it. Any tile can be opened to read its declaration in full.
 */
export function DeclarationTiles({
  declarations,
  step,
  highlighter,
  target,
}: {
  declarations: TraceDeclaration[];
  step: number;
  highlighter: HighlighterCore | undefined;
  target: Target;
}) {
  const row = useRef<HTMLDivElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState<TraceDeclaration>();
  const shown = declarations.filter((declaration) => declaration.step <= step);

  useEffect(() => {
    if (!open) return;
    close.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(undefined);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  // Shown over the whole explorer, but within it, so it keeps the explorer's colours.
  const host = row.current?.closest<HTMLElement>('.explorer');
  const kind = open && kindOf(open.code);

  return (
    // Always takes its space, so the code below doesn't jump when the first tile arrives.
    <div ref={row} className="declarations" aria-label="Shader declarations">
      {shown.map((declaration, index) => {
        const label = declaration.name ?? kindOf(declaration.code) ?? 'declaration';
        return (
          <button
            key={declaration.id}
            type="button"
            className={['declaration-tile', declaration.step === step && 'fresh']
              .filter(Boolean)
              .join(' ')}
            style={{ zIndex: index + 1 }}
            data-label={label}
            aria-label={`Show the declaration of ${label}`}
            onClick={() => setOpen(declaration)}
          >
            <pre aria-hidden="true">{declaration.code}</pre>
          </button>
        );
      })}
      {open &&
        host &&
        createPortal(
          // Clicks inside stay inside, rather than reaching the code behind it.
          <div
            className="declaration-backdrop"
            onClick={(event) => {
              event.stopPropagation();
              if (event.target === event.currentTarget) setOpen(undefined);
            }}
          >
            <div
              className="declaration-viewer"
              role="dialog"
              aria-modal="true"
              aria-label={`Declaration of ${open.name ?? 'declaration'}`}
            >
              <div className="declaration-viewer-header">
                {kind && <span className="resource-kind">{kind}</span>}
                <strong>{open.name ?? 'declaration'}</strong>
                <button
                  ref={close}
                  type="button"
                  className="declaration-close"
                  aria-label="Close"
                  onClick={() => setOpen(undefined)}
                >
                  <X size={14} aria-hidden="true" />
                </button>
              </div>
              <pre className="declaration-code">
                <code>
                  <Highlighted code={open.code.trim()} highlighter={highlighter} target={target} />
                </code>
              </pre>
            </div>
          </div>,
          host,
        )}
    </div>
  );
}
