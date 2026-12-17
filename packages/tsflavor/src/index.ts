import type {
  ArrowFunctionExpression,
  CallExpression,
  Function as FunctionNode,
  Program,
  Span,
} from 'oxc-parser';
import { expand } from './expand.ts';
import { compose } from './mapping.ts';
import type { Flavors } from './registry.ts';

export { loadFlavors, type Flavors, type Options } from './registry.ts';
export type Mapping = [generated: number, size: number, original: number, length: number, kind: 0];
export type Output = { text: string; mappings: Mapping[] };
export type Diagnostic = { start: number; length: number; code: number; messageText: string };
export type Edit = Span & { text: string };
export type Context = { fileName: string; lang: 'ts' | 'tsx'; mode: 'check' | 'emit' };
type SourceContext = Context & { source: string };

export interface Flavor {
  /** Function prologues only. Throw to diagnose the directive or return edits inside the function. */
  directives?: Record<
    string,
    (fn: FunctionNode | ArrowFunctionExpression, context: SourceContext) => readonly Edit[] | void
  >;
  /** Named imports from <package>/$macro. The original signature checks the call. */
  macros?: Record<string, (call: CallExpression, context: SourceContext) => string>;
  /** Optional check-only projection. Runs once per active flavor. */
  project?(source: string, context: Context, program?: Program): Output;
}

export function typecheck(source: string, fileName: string, flavors: Flavors) {
  const lang = fileName.endsWith('.tsfx') ? 'tsx' : 'ts';
  const context = { fileName, lang, mode: 'check' } as const;
  const { text, mappings, diagnostics, active, program } = expand(source, context, flavors);
  let output: Output = { text, mappings };
  for (const flavor of active) {
    if (!flavor.project) continue;
    const projected = flavor.project(
      output.text,
      context,
      output.text === source ? program : undefined,
    );
    if (projected.text !== output.text) {
      output = { text: projected.text, mappings: compose(output.mappings, projected.mappings) };
    }
  }
  return {
    ...output,
    diagnostics,
    extension: lang === 'tsx' ? ('.tsx' as const) : ('.ts' as const),
  };
}

export function emit(source: string, fileName: string, flavors: Flavors) {
  const lang = fileName.endsWith('.tsfx') ? 'tsx' : 'ts';
  const { text, mappings, diagnostics, edits } = expand(
    source,
    { fileName, lang, mode: 'emit' },
    flavors,
  );
  return { text, mappings, diagnostics, edits };
}
