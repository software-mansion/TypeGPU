import { forEachChild } from '../meta.ts';

/**
 * The child iteration primitive of the shared pass, in one place so that it can be swapped for
 * another (a hand-written switch, layout bits in the kind number). Calls `visit` on every child
 * in tuple order.
 */
export const eachChild = forEachChild;
