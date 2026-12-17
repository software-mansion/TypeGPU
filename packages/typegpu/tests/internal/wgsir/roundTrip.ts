import * as ir from '../../../src/wgsir/index.ts';
import { LAYOUT, assertValidModule } from '../../../src/wgsir/meta.ts';
import { parseWgsl } from '../../../src/wgsir/parse.ts';
import { createFlattenState } from '../../../src/wgsir/flatten/shared.ts';
import { wgslTarget } from '../../../src/wgsir/flatten/wgsl.ts';

/**
 * Compare in emitted declaration order, modulo name hints. Two identical-looking
 * declarations must still have distinct uses. Other tuples may be interned or copied.
 */
export function assertSameGraph(before: ir.Module, after: ir.Module) {
  const forward = new Map<ir.Node, ir.Node>();
  const reverse = new Map<ir.Node, ir.Node>();
  function check(ok: boolean, path: string) {
    if (!ok) throw new Error('IR mismatch at ' + path);
  }
  function visit(a: ir.Node, b: ir.Node, path: string) {
    if (typeof a === 'number' || typeof b === 'number') {
      check(a === b, path);
      return;
    }
    check(a[0] === b[0] && a.length === b.length, path);
    if (ir.isDecl(a) || a[0] === ir.structKind) {
      if (forward.has(a) || reverse.has(b)) {
        check(forward.get(a) === b && reverse.get(b) === a, path + ' (reference)');
        return;
      }
      forward.set(a, b);
      reverse.set(b, a);
    }
    const layout = LAYOUT[a[0]] as string;
    for (let i = 1; i < a.length; i++) {
      if (i === (a[0] === ir.structKind ? 1 : ir.isDecl(a) ? 2 : -1)) continue;
      const code = layout[i - 1] as string;
      const x = a[i],
        y = b[i],
        at = path + '[' + i + ']';
      if (
        code === '_' ||
        x === undefined ||
        y === undefined ||
        (code === 'v' && (typeof x === 'number' || typeof y === 'number'))
      ) {
        check(Object.is(x, y), at);
      } else if (code === 'M') {
        const members = y as ir.StructMemberNode[];
        check((x as ir.StructMemberNode[]).length === members.length, at);
        (x as ir.StructMemberNode[]).forEach(([name, type, attrs], j) => {
          const rhs = members[j] as ir.StructMemberNode;
          check(name === rhs[0], at);
          visit(type, rhs[1], at + '.' + name);
          list(attrs, rhs[2], at + '.' + name + '.attributes');
        });
      } else if (code === code.toUpperCase()) {
        list(x as ir.Node[], y as ir.Node[], at);
      } else visit(x as ir.Node, y as ir.Node, at);
    }
  }
  function list(a: readonly ir.Node[], b: readonly ir.Node[], path: string) {
    check(a.length === b.length, path + '.length');
    a.forEach((v, i) => visit(v, b[i] as ir.Node, path + '[' + i + ']'));
  }
  const directives = (m: ir.Module) =>
    m.directives
      .map((d) => d.join(' '))
      .toSorted()
      .join('\n');
  check(directives(before) === directives(after), 'directives');
  list(before.roots, after.roots, 'roots');
}

export function roundTrip(source: string) {
  const parsed = parseWgsl(source);
  assertValidModule(parsed);
  const { code, declarations } = wgslTarget.flatten(parsed, createFlattenState());
  const emitted = new Set(declarations.map((d) => d.node));
  if (
    declarations.length !== parsed.roots.length ||
    parsed.roots.some((root) => !emitted.has(root))
  ) {
    throw new Error('IR mismatch in emitted declarations');
  }
  const again = parseWgsl(code);
  assertValidModule(again);
  assertSameGraph({ ...parsed, roots: declarations.map((d) => d.node) }, again);
  return code;
}
