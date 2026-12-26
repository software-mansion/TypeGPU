import { bevel } from './bevel.ts';
import { round } from './round.ts';

export { miterJoin, type MiterJoinOptions } from './miter.ts';

export const bevelJoin = () => bevel;
export const roundJoin = () => round;
