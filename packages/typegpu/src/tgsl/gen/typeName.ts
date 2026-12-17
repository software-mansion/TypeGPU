import * as ir from '../../wgsir/index.ts';
import { simple, textures } from '../../wgsir/typeNames.ts';

const scalarNames = ['abstractInt', 'abstractFloat', 'f32', 'i32', 'u32', 'f16', 'bool', 'void'];
const vectorSuffixes: Partial<Record<number, string>> = {
  [ir.f32]: 'f',
  [ir.f16]: 'h',
  [ir.i32]: 'i',
  [ir.u32]: 'u',
};

/**
 * A type spelled for error messages. Unlike a printer it needs no flattening state: structs
 * spell their name hint, and types WGSL can't spell (abstract ones) still get a readable name.
 */
export function typeName(t: ir.TypeNode): string {
  if (typeof t === 'number') {
    if (t >= ir.abstractInt && t <= ir.voidType) {
      return scalarNames[t - ir.abstractInt] as string;
    }
    if (t === ir.unknownType) return 'unknown';
    return Object.keys(simple).find((name) => simple[name] === t) ?? `type #${t}`;
  }
  const kind = t[0];
  if (kind >= ir.vec2Kind && kind <= ir.vec4Kind) {
    const component = t[1] as ir.TypeNode;
    const suffix = vectorSuffixes[component as number];
    const n = kind - ir.vec2Kind + 2;
    return suffix ? `vec${n}${suffix}` : `vec${n}<${typeName(component)}>`;
  }
  if (kind >= ir.mat2x2Kind && kind <= ir.mat4x4Kind) {
    const component = t[1] as ir.TypeNode;
    const index = kind - ir.mat2x2Kind;
    const size = `${Math.floor(index / 3) + 2}x${(index % 3) + 2}`;
    const suffix = vectorSuffixes[component as number];
    return suffix ? `mat${size}${suffix}` : `mat${size}<${typeName(component)}>`;
  }
  switch (kind) {
    case ir.structKind:
      return t[1] ?? '<unnamed struct>';
    case ir.arrayKind:
      return t[2] === 0
        ? `array<${typeName(t[1])}>`
        : `array<${typeName(t[1])}, ${typeof t[2] === 'number' ? t[2] : '...'}>`;
    case ir.bufferKind:
      return t[1] === 0 ? 'buffer' : `buffer<${typeof t[1] === 'number' ? t[1] : '...'}>`;
    case ir.atomicKind:
      return `atomic<${typeName(t[1] as ir.TypeNode)}>`;
    case ir.ptrKind:
      return t[1] === 'storage'
        ? `ptr<storage, ${typeName(t[2])}, ${t[3]}>`
        : `ptr<${t[1]}, ${typeName(t[2])}>`;
    case ir.externalNameKind:
      return t[1];
    case ir.intrinsicTypeKind:
      return typeName(t[1]);
  }
  const texture = Object.keys(textures).find((name) => textures[name] === kind);
  if (texture) {
    return kind >= ir.textureStorage1dKind
      ? `${texture}<${t[1]}, ${t[2]}>`
      : `${texture}<${typeName(t[1] as ir.TypeNode)}>`;
  }
  return `type #${kind}`;
}
