import * as ir from '../index.ts';
import { isGlobalDecl, Rewriter } from './rewrite.ts';

function isSamplerType(type: ir.TypeNode): boolean {
  return type === ir.sampler || type === ir.samplerComparison;
}

function isTextureType(type: ir.TypeNode): boolean {
  const kind = ir.kindOf(type);
  return (
    (kind >= ir.texture1dKind && kind <= ir.textureExternal) ||
    (kind >= ir.textureStorage1dKind && kind <= ir.textureStorage3dKind)
  );
}

/**
 * A module-scope texture or sampler: a variable, or code that names one (an external name, a raw
 * expression with no holes)
 */
export type Handle = ir.GlobalVarDecl | ir.ExternalValueNode | ir.RawExprNode;

/**
 * Which sampler each texture is sampled with, by the texture's variable or by its name. Replaced,
 * never changed in place.
 */
export type SamplerPairs = ReadonlyMap<ir.GlobalVarDecl | string, Handle>;

/** Names are matched by their text, each use can be a node of its own */
function keyOf(handle: Handle): ir.GlobalVarDecl | string {
  switch (handle[0]) {
    case ir.globalVarKind:
      return handle;
    case ir.externalValueKind:
      return handle[2];
    default:
      return `${handle[2]}:${handle[3].join('')}`;
  }
}

function isHandle(node: ir.ExprNode): node is Handle {
  return (
    node[0] === ir.globalVarKind ||
    node[0] === ir.externalValueKind ||
    (node[0] === ir.rawExprKind && node[3].every((part) => typeof part === 'string'))
  );
}

export interface PairedSamplers {
  readonly module: ir.Module;
  /** Every pair so far, `previous` included */
  readonly pairs: SamplerPairs;
  /** The module-scope declarations this pass replaced, original to rewritten */
  readonly copies: ReadonlyMap<ir.RootNode, ir.RootNode>;
}

function describeVar(node: Handle): string {
  const name = node[0] === ir.rawExprKind ? node[3].join('') : node[2];
  return `'${name ?? '<unnamed>'}'`;
}

/**
 * For targets that combine a texture and its sampler into one object (GLSL's `sampler2D`, a CPU
 * texture with its filtering): drops the sampler argument from every builtin call that passes a
 * texture and then a sampler, and records which sampler each texture is sampled with. A texture
 * can be paired with one sampler, also across calls that pass the pairs of earlier modules as
 * `previous` (a linker's requests, the stages of one program).
 *
 * Textures and samplers have to be module-scope variables or names: a pair can't be followed through a
 * function parameter. Samplers that are roots of the module are dropped from the roots.
 */
export function pairTextureSamplers(
  module: ir.Module,
  previous: SamplerPairs = new Map(),
): PairedSamplers {
  let pairs: Map<ir.GlobalVarDecl | string, Handle> | undefined;
  const rewriter = new Rewriter({
    // Declarations other than functions hold no calls
    pre: (node) => (isGlobalDecl(node) && node[0] !== ir.fnKind ? node : undefined),
    post(node, mapped) {
      if (node[0] !== ir.builtinCallKind) {
        return mapped;
      }
      const [, type, name, args] = mapped as ir.BuiltinCallNode;
      const at = args.findIndex((arg) => isSamplerType(arg[1]));
      if (at < 1) {
        return mapped;
      }
      const texture = args[at - 1] as ir.ExprNode;
      const sampler = args[at] as ir.ExprNode;
      if (!isTextureType(texture[1])) {
        return mapped;
      }
      if (!isHandle(texture) || !isHandle(sampler)) {
        throw new Error(
          `'${name}' has to be called with a texture and a sampler declared at module scope, not passed as function arguments`,
        );
      }
      const paired = (pairs ?? previous).get(keyOf(texture));
      if (paired !== undefined && keyOf(paired) !== keyOf(sampler)) {
        throw new Error(
          `The texture ${describeVar(texture)} is sampled with multiple samplers (${describeVar(paired)} and ${describeVar(sampler)}), which this target doesn't support`,
        );
      }
      if (paired === undefined) {
        pairs ??= new Map(previous);
        pairs.set(keyOf(texture), sampler);
      }
      return [ir.builtinCallKind, type, name, args.filter((_, i) => i !== at)];
    },
  });
  // A sampler is part of its texture now, so it isn't a declaration of its own
  const roots = module.roots.filter(
    (root) => !(root[0] === ir.globalVarKind && isSamplerType(root[1])),
  );
  return {
    module: rewriter.module(module, roots.length === module.roots.length ? module.roots : roots),
    pairs: pairs ?? previous,
    copies: rewriter.declarations(),
  };
}
