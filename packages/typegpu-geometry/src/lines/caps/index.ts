import { round } from '../joins/round.ts';
import { butt } from './butt.ts';
import { square } from './square.ts';
import { triangle } from './triangle.ts';
import { wedge } from './wedge.ts';

export { arrowCap, type ArrowCapOptions } from './arrow.ts';

export const buttCap = () => butt;
export const roundCap = () => round;
export const squareCap = () => square;
export const triangleCap = () => triangle;
export const wedgeCap = () => wedge;
