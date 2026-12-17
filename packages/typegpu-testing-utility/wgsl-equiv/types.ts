import { type Node } from './parser.ts';
import { required } from './required.ts';
import type { Numeric } from './numeric.ts';

export function ungroup(n: Node): Node {
  while (n.tag === 'group') n = required(n.children[0]);
  return n;
}

export function child(n: Node, tag: string) {
  return n.children.find((c) => c.tag === tag);
}

export function synthetic(n: Node, tag: string, children: Node[] = []): Node {
  return { start: n.start, end: n.end, tag, children };
}

function generic(n: Node, name: string, args: Node[]) {
  return synthetic(n, 'generic', [synthetic(n, 'free:' + name), synthetic(n, 'template', args)]);
}

export function typeOf(n: Node) {
  return child(n, 'type')?.children[0];
}

// Within one module, two structurally identical structs can be distinct types.
// Compare references by binding identity, including those in array bounds.
export function sameType(a: Node, b: Node): boolean {
  a = ungroup(a);
  b = ungroup(b);
  return (
    a.tag === b.tag &&
    a.target === b.target &&
    a.children.length === b.children.length &&
    a.children.every((c, i) => sameType(c, required(b.children[i])))
  );
}

const scalar = /^free:(?:bool|i32|u32|f32|f16)$/;
const short = /^free:(?:vec[234][fiuh]|mat[234]x[234][fh])$/;
const aggregate = /^free:(?:array|vec[234]|mat[234]x[234])$/;

// WGSL §6, §7, §8 and §17.1. Only return a type for known overloads.
// Unknown calls, unresolved references and mixed arithmetic stay significant.
export function typing(nodes: Node[], numbers: Map<Node, Numeric>) {
  const local = new Map<Node, Node>();
  for (const n of nodes) if (n.name?.tag.startsWith('local:')) local.set(n.name, n);
  const known = new Map<Node, Node | undefined>();

  function declaration(ref: Node) {
    if (!ref.target) return;
    if (ref.tag !== 'reference') return local.get(ref.target);
    return child(ref.target, ref.target.tag) ?? ref.target;
  }

  function initializer(n: Node) {
    const value = child(n, 'init')?.children[0];
    const t = value && infer(value);
    if (!t || n.tag === 'const') return t;
    // A let or variable requires a concrete type. A const can stay abstract.
    if (t.tag === 'AbstractInt') return synthetic(t, 'free:i32');
    if (t.tag === 'AbstractFloat') return synthetic(t, 'free:f32');
    return t;
  }

  function element(args: Node[]) {
    const first = args[0] && infer(args[0]);
    if (!first || first.tag.startsWith('Abstract')) return;
    if (
      args.every((a) => {
        const t = infer(a);
        return t && sameType(t, first);
      })
    )
      return first;
  }

  function infer(n: Node): Node | undefined {
    n = ungroup(n);
    if (!known.has(n)) {
      known.set(n, undefined);
      known.set(n, resolve(n));
    }
    return known.get(n);
  }

  function resolve(n: Node): Node | undefined {
    const number = numbers.get(n);
    if (number)
      return synthetic(n, number.type.startsWith('Abstract') ? number.type : 'free:' + number.type);
    if (n.tag === 'atom:true' || n.tag === 'atom:false') return synthetic(n, 'free:bool');
    const decl = declaration(n);
    if (decl) {
      if (decl.tag === 'param') return typeOf(decl);
      if (!['var', 'let', 'const', 'override'].includes(decl.tag)) return;
      const annotation = child(decl, 'annotation');
      return annotation ? typeOf(annotation) : initializer(decl);
    }
    const [x, ...args] = n.children;
    if (!x) return;
    if (n.tag === 'call') {
      if (x.target?.tag === 'fn') return typeOf(x.target);
      if (
        x.target?.tag === 'struct' ||
        x.target?.tag === 'alias' ||
        scalar.test(x.tag) ||
        short.test(x.tag)
      )
        return x;
      if (x.tag === 'generic' && aggregate.test(required(x.children[0]).tag)) return x;
      if (x.tag === 'free:array') {
        const t = element(args);
        if (t) return generic(n, 'array', [t, synthetic(n, 'literal:' + args.length)]);
      }
      if (x.tag === 'free:sin' && args.length === 1) {
        const t = infer(required(args[0]));
        if (t && /^(?:free:f(32|16)|AbstractFloat)$/.test(t.tag)) return t;
      }
      if (x.tag === 'free:min' && args.length === 2) {
        const a = infer(required(args[0])),
          b = infer(required(args[1]));
        if (a && b && a.tag === 'AbstractInt' && sameType(a, b)) return a;
      }
    }
    if (n.tag === 'field') {
      const t = infer(x);
      const suffix = t && /^free:vec[234]([iuf])$/.exec(t.tag)?.[1];
      const swizzle = args[0]?.tag.slice(5);
      if (suffix && swizzle && /^[xyzwrgba]{1,4}$/.test(swizzle)) {
        return synthetic(
          n,
          swizzle.length === 1 ? 'free:' + suffix + '32' : 'free:vec' + swizzle.length + suffix,
        );
      }
    }
    if (n.tag === 'index') {
      const t = infer(x);
      if (t?.tag === 'generic' && t.children[0]?.tag === 'free:array')
        return t.children[1]?.children[0];
    }
    if (n.tag === 'unary:&') {
      let root = ungroup(x);
      while (root.tag === 'index') root = ungroup(required(root.children[0]));
      const binding = declaration(root);
      const t = infer(x);
      if (t && binding?.tag === 'var' && binding.name?.tag.startsWith('local:'))
        return generic(n, 'ptr', [synthetic(n, 'atom:function'), t]);
      // WGSL §§7.3, 8.14: a module-scope variable in an address space with memory gives a pointer
      // with that space and the variable's access mode (storage defaults to read, §14.3)
      const params =
        binding?.tag === 'var' && binding.name?.tag === 'global'
          ? child(binding, 'template')?.children
          : undefined;
      const space = params?.[0]?.tag.slice(5);
      if (t && params && space && ['private', 'workgroup', 'uniform', 'storage'].includes(space)) {
        const args = [synthetic(n, 'atom:' + space), t];
        if (space === 'storage') args.push(synthetic(n, params[1]?.tag ?? 'atom:read'));
        return generic(n, 'ptr', args);
      }
    }
    if (n.tag === 'unary:*') {
      // WGSL §8.15: *p is a reference to the store type of the pointer type (§6.4.3)
      const t = infer(x);
      if (t?.tag === 'generic' && t.children[0]?.tag === 'free:ptr')
        return t.children[1]?.children[1];
    }
    if (n.tag === 'unary:-') return infer(x);
    if (/^binary:[+*/%-]$/.test(n.tag)) {
      const a = infer(x),
        b = infer(required(args[0]));
      if (a && b && (scalar.test(a.tag) || a.tag.startsWith('Abstract')) && sameType(a, b))
        return a;
      if (a && b) {
        for (const [v, s] of [
          [a, b],
          [b, a],
        ] as const) {
          if (
            /^free:vec[234]f$/.test(v.tag) &&
            /^(?:free:f32|AbstractFloat|AbstractInt)$/.test(s.tag)
          )
            return v;
          if (v.tag === 'free:f32' && s.tag.startsWith('Abstract')) return v;
          if (/^free:vec[234]f$/.test(v.tag) && sameType(v, s)) return v;
        }
      }
    }
  }

  return { initializer, element, infer, declaration };
}
