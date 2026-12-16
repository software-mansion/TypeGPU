import { parseSync, rawTransferSupported, visitorKeys, type Node, type Span } from 'oxc-parser';
import type { Context, Diagnostic, Edit, Flavors } from './index.ts';
import { applyEdits } from './mapping.ts';

const experimentalRawTransfer = rawTransferSupported();
const trivia = /(?:\s+|\/\*[^]*?\*\/|\/\/[^\r\n\u2028\u2029]*)*/y;

function visit(node: Node, callback: (node: Node) => void) {
  callback(node);
  for (const key of visitorKeys[node.type] ?? []) {
    const value = node[key as keyof Node] as Node | (Node | null)[] | null;
    if (Array.isArray(value)) {
      for (const child of value) if (child) visit(child, callback);
    } else if (value) visit(value, callback);
  }
}

function parseMarkers(source: string, context: Context) {
  // Mask candidates at the same UTF-16 offsets. Let the TS/TSX parser
  // distinguish real markers from strings, comments, regexes and JSX text.
  const candidates: (Span & { name: string })[] = [];
  const masked = source.replace(/@@([\w-]*)/g, (token, name, start) => {
    candidates.push({ start, end: start + token.length, name });
    return ' '.repeat(token.length);
  });
  const options = { lang: context.lang, experimentalRawTransfer };
  const parsed = parseSync(context.fileName, masked, options);
  const ignored: Span[] = [...parsed.comments];
  // Preorder chooses the outermost node beginning at the next token, so
  // @@a export function ... owns the export and @@a x + y owns the sum.
  const nodes = new Map<number, Node>();
  function index(node: Node) {
    if (node.type !== 'Program' && !nodes.has(node.start)) nodes.set(node.start, node);
  }
  visit(parsed.program, (node) => {
    index(node);
    if (
      node.type === 'Literal' ||
      node.type === 'TemplateElement' ||
      node.type === 'JSXText' ||
      node.type === 'Hashbang'
    )
      ignored.push(node);
  });
  const markers = candidates.filter(
    ({ start, end }) => !ignored.some((span) => span.start <= start && end <= span.end),
  );
  if (markers.length && markers.length !== candidates.length) {
    // A flavor inspecting e.g. node.value must see the real literal contents.
    const restored = applyEdits(
      source,
      markers.map((m) => ({ ...m, text: ' '.repeat(m.end - m.start) })),
    ).text;
    nodes.clear();
    visit(parseSync(context.fileName, restored, options).program, index);
  }
  return { markers, nodes, error: nodes.size ? undefined : parsed.errors[0] };
}

function within(edit: Edit, node: Span) {
  return (
    Number.isInteger(edit.start) &&
    Number.isInteger(edit.end) &&
    node.start <= edit.start &&
    edit.start <= edit.end &&
    edit.end <= node.end &&
    typeof edit.text === 'string'
  );
}

export function expand(source: string, context: Context, flavors: Flavors) {
  const edits: Edit[] = [];
  const diagnostics: Diagnostic[] = [];
  const output = () => ({ ...applyEdits(source, edits), diagnostics, edits });
  if (!source.includes('@@')) return output();
  const { markers, nodes, error } = parseMarkers(source, context);
  if (error) {
    // On a fatal parse error don't guess where macros start in a half-written
    // file. Let TypeScript recover, and make sure builds fail closed.
    if (context.mode === 'emit') {
      const label = error.labels[0];
      diagnostics.push({
        start: label?.start ?? 0,
        length: label ? label.end - label.start : 0,
        code: 3,
        messageText: error.message,
      });
    }
    return output();
  }
  for (const { start, end, name } of markers) {
    const report = (messageText: string) =>
      diagnostics.push({ start, length: end - start, code: 1, messageText });
    edits.push({ start, end, text: '' });
    const flavor = flavors.get(name);
    if (!flavor) {
      report('Unknown flavor @@' + name);
      continue;
    }
    trivia.lastIndex = end;
    trivia.test(source);
    const node = nodes.get(trivia.lastIndex);
    if (!node) {
      report('Expected a statement or expression after @@' + name);
      continue;
    }
    try {
      const change = flavor.expand(node, { ...context, source });
      const local =
        typeof change === 'string' ? [{ start: node.start, end: node.end, text: change }] : change;
      if (!local.every((edit) => within(edit, node)))
        throw new Error('Edits must stay inside the annotated node');
      edits.push(...local);
    } catch (error) {
      report('@@' + name + ': ' + (error instanceof Error ? error.message : String(error)));
    }
  }
  edits.sort((a, b) => a.start - b.start || a.end - b.end);
  let lastEnd = 0;
  for (const edit of edits) {
    if (edit.start < lastEnd) {
      diagnostics.push({
        start: edit.start,
        length: edit.end - edit.start,
        code: 2,
        messageText: 'Overlapping macro edits are unsupported',
      });
      edits.length = 0;
      break;
    }
    lastEnd = edit.end;
  }
  return output();
}
