/**
 * Type node constructors shared by the schemas and the generator. Kept apart from `typing.ts`,
 * so a bundle that only uses schemas doesn't pull in the type rules.
 */
import {
  abstractFloat,
  abstractInt,
  f16,
  mat2x2Kind,
  structKind,
  vec2Kind,
  type MatrixTypeNode,
  type StructMemberNode,
  type StructTypeNode,
  type VectorTypeNode,
} from './index.ts';

const vectors: VectorTypeNode[] = [];
const matrices: MatrixTypeNode[] = [];

/**
 * The one node of `vec{count}<component>`. Schemas and the generator both take vector nodes from
 * here, so equal vector types are identical nodes.
 */
/*#__NO_SIDE_EFFECTS__*/
export function vecOf(count: 2 | 3 | 4, component: VectorTypeNode[1]): VectorTypeNode {
  // abstractInt..bool are 7 contiguous kinds
  const key = (count - 2) * 8 + (component - abstractInt);
  return (vectors[key] ??= [(vec2Kind + count - 2) as VectorTypeNode[0], component]);
}

/** The one node of `mat{columns}x{rows}<component>`, see `vecOf`. */
/*#__NO_SIDE_EFFECTS__*/
export function matOf(
  columns: 2 | 3 | 4,
  rows: 2 | 3 | 4,
  component: MatrixTypeNode[1],
): MatrixTypeNode {
  // mat2x2Kind..mat4x4Kind are contiguous, ordered by columns, then rows
  const kind = mat2x2Kind + (columns - 2) * 3 + (rows - 2);
  const key =
    (kind - mat2x2Kind) * 3 + (component === f16 ? 1 : component === abstractFloat ? 2 : 0);
  return (matrices[key] ??= [kind as MatrixTypeNode[0], component]);
}

const openStructs = /* @__PURE__ */ new WeakSet<StructTypeNode>();

/**
 * A struct whose members are still being found, e.g. the inputs of an entry function, which are
 * known only once its body is generated. Structs compare by identity, so expressions can hold the
 * node right away. Only its producer adds members, with `addMember`, and closes it with
 * `closeStruct` before anything outside generation (a flattener, a memo) sees it.
 */
export function openStruct(nameHint: string | undefined): StructTypeNode {
  const node: StructTypeNode = [structKind, nameHint, []];
  openStructs.add(node);
  return node;
}

/** Appends a member to a struct made by `openStruct`. Throws when the struct is closed. */
export function addMember(struct: StructTypeNode, member: StructMemberNode): void {
  if (!openStructs.has(struct)) {
    throw new Error(`Struct '${struct[1] ?? '<unnamed>'}' is closed`);
  }
  (struct[2] as StructMemberNode[]).push(member);
}

/** Ends the member list of a struct made by `openStruct`. */
export function closeStruct(struct: StructTypeNode): StructTypeNode {
  openStructs.delete(struct);
  return struct;
}

/** Whether `struct` was made by `openStruct` and isn't closed yet. */
export function isOpenStruct(struct: StructTypeNode): boolean {
  return openStructs.has(struct);
}
