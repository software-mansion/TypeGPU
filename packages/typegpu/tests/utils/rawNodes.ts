import * as wgsir from '../../src/wgsir/index.ts';

export interface RawNodeHit {
  /** The raw node itself (`rawExprKind`, `rawStmtKind` or `rawDeclKind`) */
  readonly node: wgsir.RawExprNode | wgsir.RawStmtNode | wgsir.RawDecl;
  /** How the node was reached from the roots, e.g. `fnKind 'main' > blockKind > rawStmtKind` */
  readonly path: string;
  /** The literal text of the node's parts, with `$` in place of the nested nodes */
  readonly text: string;
}

const kindNames = new Map<number, string>();
for (const [name, value] of Object.entries(wgsir)) {
  if (typeof value === 'number' && !name.startsWith('TAG_') && !kindNames.has(value)) {
    kindNames.set(value, name);
  }
}

function labelOf(node: readonly unknown[]): string {
  const kind = node[0] as number;
  const name = kindNames.get(kind) ?? String(kind);
  const isNamed =
    (kind >= wgsir.TAG_DECL || kind === wgsir.structKind) && typeof node[2] === 'string';
  return isNamed ? `${name} '${node[2] as string}'` : name;
}

function isRawKind(kind: unknown): boolean {
  return kind === wgsir.rawExprKind || kind === wgsir.rawStmtKind || kind === wgsir.rawDeclKind;
}

function textOf(parts: wgsir.RawParts): string {
  return parts.map((part) => (typeof part === 'string' ? part : '$')).join('');
}

/**
 * Finds every raw node reachable from the roots (and the template) of `module`.
 *
 * The walk is structural: it descends into every array it finds in a node, which covers
 * declarations, types, attributes, expressions, statements and the lists that hold them,
 * including node kinds added after this helper was written. Nodes are visited once, so
 * shared and self-referencing nodes (struct types, recursive raw declarations) are fine.
 */
export function findRawNodes(module: wgsir.Module): RawNodeHit[] {
  const hits: RawNodeHit[] = [];
  const visited = new Set<readonly unknown[]>();

  function visit(value: unknown, path: string): void {
    if (!Array.isArray(value) || visited.has(value)) {
      return;
    }
    visited.add(value);

    // Lists (of nodes, struct members, switch clauses, ...) don't start with a kind
    const isNode = typeof value[0] === 'number';
    const here = isNode ? (path === '' ? labelOf(value) : `${path} > ${labelOf(value)}`) : path;

    if (isNode && isRawKind(value[0])) {
      const parts = (value[0] === wgsir.rawStmtKind ? value[1] : value.at(-1)) as wgsir.RawParts;
      hits.push({ node: value as unknown as RawNodeHit['node'], path: here, text: textOf(parts) });
    }

    for (const element of value) {
      visit(element, here);
    }
  }

  for (const root of module.roots) {
    visit(root, '');
  }
  if (module.template) {
    visit(module.template, 'template');
  }
  return hits;
}
