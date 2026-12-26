import { tgpu } from 'typegpu';
import { u32, vec2f } from 'typegpu/data';
import { JoinInput } from '../types.ts';

const lengthSlot = tgpu.slot(7.5);
const widthSlot = tgpu.slot(1.5);
const slantSlot = tgpu.slot(0.8);

const arrow = tgpu.fn(
  [JoinInput, u32, u32],
  vec2f,
)((join, joinVertexIndex, _maxJoinCount) => {
  'use gpu';
  const v0 = join.cross - join.fw * lengthSlot.$;
  const v1 = v0 + (join.cross - join.fw * slantSlot.$) * widthSlot.$;
  if (joinVertexIndex === 0) {
    return join.C.position + v0 * join.C.radius;
  }
  if (joinVertexIndex === 1) {
    return join.C.position + v1 * join.C.radius;
  }
  return vec2f(join.C.position);
});

export interface ArrowCapOptions {
  /** Distance from the tip back to the shaft, in radii. Defaults to 7.5. */
  length?: number;
  /** Extra width on each side of the shaft, in radii. Defaults to 1.5. */
  width?: number;
  /** Sweep back per unit of extra width. Defaults to 0.8. */
  slant?: number;
}

/** Creates an arrowhead for either end of a path. */
export function arrowCap({ length, width, slant }: ArrowCapOptions = {}) {
  let cap = arrow;
  if (length !== undefined) cap = cap.with(lengthSlot, length);
  if (width !== undefined) cap = cap.with(widthSlot, width);
  if (slant !== undefined) cap = cap.with(slantSlot, slant);
  return cap;
}
