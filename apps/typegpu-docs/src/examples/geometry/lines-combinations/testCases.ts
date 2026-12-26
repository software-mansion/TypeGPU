import { LineControlPoint } from '@typegpu/geometry';
import { perlin2d, randf } from '@typegpu/noise';
import { tgpu } from 'typegpu';
import { arrayOf, f32, i32, mat2x2f, u32, vec2f } from 'typegpu/data';
import { abs, clamp, cos, max, pow, select, sin } from 'typegpu/std';
import { TEST_SEGMENT_COUNT } from './constants.ts';

const BAR_COUNT = 400;
const testCaseShell = tgpu.fn([u32, f32, u32], LineControlPoint);

const segmentSide = tgpu.const(arrayOf(f32, 2), [-1, 1]);

const segmentAlternate = testCaseShell((vertexIndex, time) => {
  'use gpu';
  const side = segmentSide.$[vertexIndex];
  const r = sin(time + select(0, Math.PI / 2, side === -1));
  const radius = max(0.4 * r * r, 1e-6);
  return LineControlPoint({
    position: vec2f(0.5 * side * cos(time), 0.5 * side * sin(time)),
    radius,
  });
});

const segmentStretch = testCaseShell((vertexIndex, time) => {
  'use gpu';
  const side = segmentSide.$[vertexIndex];
  const distance = 0.5 * clamp(0.55 * sin(1.5 * time) + 0.5, 0, 1);
  return LineControlPoint({
    position: vec2f(distance * side * cos(time), distance * side * sin(time)),
    radius: 0.25,
  });
});

const segmentContainsAnotherEnd = testCaseShell((vertexIndex, time) => {
  'use gpu';
  const side = segmentSide.$[vertexIndex];
  return LineControlPoint({
    position: vec2f(side * 0.25 * (1 + clamp(sin(time), -0.8, 1)), 0),
    radius: 0.25 + side * 0.125,
  });
});

const caseVShapeSmall = testCaseShell((vertexIndex, t) => {
  'use gpu';
  const side = f32(vertexIndex) - 1;
  const isMiddle = side === 0;
  return LineControlPoint({
    position: vec2f(0.5 * side, select(0.5 * cos(t), 0, isMiddle)),
    radius: select(0.1, 0.2, isMiddle),
  });
});

const caseVShapeBig = testCaseShell((vertexIndex, time) => {
  'use gpu';
  const side = f32(vertexIndex) - 1;
  const isMiddle = side === 0;
  return LineControlPoint({
    position: vec2f(0.5 * side, select(0.5 * cos(time), 0, isMiddle)),
    radius: select(0.3, 0.2, isMiddle),
  });
});

const halfCircle = testCaseShell((vertexIndex, time) => {
  'use gpu';
  const angle = (Math.PI * f32(vertexIndex)) / 50;
  const radius = 0.5 * cos(time);
  return LineControlPoint({
    position: vec2f(radius * cos(angle), radius * sin(angle)),
    radius: 0.2,
  });
});

const halfCircleThin = testCaseShell((vertexIndex, time) => {
  'use gpu';
  const result = halfCircle(vertexIndex, time, 0);
  result.radius = 0.01;
  return result;
});

const bending = testCaseShell((vertexIndex, time) => {
  'use gpu';
  const i = f32(vertexIndex) / 48;
  const x = 2 * i - 1;
  const s = sin(time);
  const n = 10 * s * s * s * s + 0.25;
  const base = clamp(1 - pow(abs(x), n), 0, 1);
  return LineControlPoint({
    position: vec2f(0.5 * x, 0.5 * pow(base, 1 / n)),
    radius: 0.2,
  });
});

const animateWidth = testCaseShell((vertexIndex, time) => {
  'use gpu';
  const i = f32(vertexIndex) / TEST_SEGMENT_COUNT;
  const x = cos(4 * 2 * Math.PI * i + Math.PI / 2);
  const y = cos(5 * 2 * Math.PI * i);
  return LineControlPoint({
    position: vec2f(0.8 * x, 0.8 * y),
    radius: 0.05 * clamp(sin(8 * Math.PI * i - 3 * time), 0.1, 1),
  });
});

const perlinTraces = testCaseShell((vertexIndex, time, path) => {
  'use gpu';
  const n = f32(path);
  const x = (2 * f32(vertexIndex + 2)) / 200 - 1;
  const value =
    0.5 * perlin2d.sample(vec2f(2 * x + 2 * time, time + 0.1 * n)) +
    0.25 * perlin2d.sample(vec2f(4 * x, time + 100 + 0.1 * n)) +
    0.125 * perlin2d.sample(vec2f(8 * x, time + 200 + 0.2 * n)) +
    0.0625 * perlin2d.sample(vec2f(16 * x, time + 300 + 0.3 * n));
  const y = 0.15 * n - 0.75 + 0.5 * value;
  const radiusFactor = 0.025 * (n + 1);
  return LineControlPoint({
    position: vec2f(0.8 * x, y),
    radius: radiusFactor * radiusFactor,
  });
});

const bars = testCaseShell((vertexIndex, time, path) => {
  'use gpu';
  const x = 20 * ((2 * f32(path)) / BAR_COUNT - 1);
  return LineControlPoint({
    position: vec2f(0.8 * x, 0.8 * f32(vertexIndex) * sin(x + time)),
    radius: clamp(0.08 * abs(sin(x + time)), 1e-6, 0.01),
  });
});

const arms = testCaseShell((vertexIndex, time) => {
  'use gpu';
  const s = sin(time);
  const c = cos(time);
  const r = 0.25;
  const points = [
    vec2f(r * s - 0.25, r * c),
    vec2f(-0.25, 0),
    vec2f(0.25, 0),
    vec2f(-r * s + 0.25, r * c),
  ];
  return LineControlPoint({
    position: points[vertexIndex],
    radius: 0.2,
  });
});

const armsSmall = testCaseShell((vertexIndex, time) => {
  'use gpu';
  const result = arms(vertexIndex, time, 0);
  return LineControlPoint({
    position: result.position,
    radius: select(0.1, 0.2, vertexIndex === 1 || vertexIndex === 2),
  });
});

const armsBig = testCaseShell((vertexIndex, time) => {
  'use gpu';
  const result = arms(vertexIndex, time, 0);
  return LineControlPoint({
    position: result.position,
    radius: select(0.2, 0.1, vertexIndex === 1 || vertexIndex === 2),
  });
});

const armsRotating = testCaseShell((vertexIndex, time) => {
  'use gpu';
  const s = sin(time);
  const c = cos(time);
  const r = 0.25;
  const points = [
    vec2f(r * s - 0.25, r * c),
    vec2f(-0.25, 0),
    vec2f(0.25, 0),
    vec2f(-r * s + 0.25, -r * c),
  ];
  return LineControlPoint({
    position: points[vertexIndex],
    radius: 0.2,
  });
});

const flyingSquares = testCaseShell((vertexIndex, time, squareIndex) => {
  'use gpu';
  randf.seed(f32(squareIndex + 5));
  const squarePoints = [vec2f(-1, -1), vec2f(1, -1), vec2f(1, 1), vec2f(-1, 1)];
  const point = squarePoints[vertexIndex];
  const rotationSpeed = 2 * randf.sample() - 1;
  const s = sin(time * rotationSpeed);
  const c = cos(time * rotationSpeed);
  const rotate = mat2x2f(c, -s, s, c);
  const r = 0.1 + 0.05 * randf.sample();
  const x = 2.0 * randf.sample() - 1;
  const y = 2.0 * randf.sample() - 1;
  const transformedPoint = vec2f(x, y) + rotate * (point * r);
  return LineControlPoint({
    position: transformedPoint,
    radius: 0.1 * r + 0.05 * randf.sample(),
  });
});

const spring = testCaseShell((vertexIndex, time) => {
  'use gpu';
  const i = i32(vertexIndex);
  return LineControlPoint({
    position: vec2f(
      f32(max(0, i - 1)) * (0.1 + 0.09 * sin(time)) - 0.9,
      select(-0.25, 0.25, (i & 0b1) === 0),
    ),
    radius: 0.05,
  });
});

export interface TestCase {
  pointAt: typeof arms;
  pointCount: number;
  pathCount?: number;
  closed?: boolean;
}

export const testCases = {
  animateWidth: { pointAt: animateWidth, pointCount: TEST_SEGMENT_COUNT, closed: true },
  arms: { pointAt: arms, pointCount: 4 },
  armsBig: { pointAt: armsBig, pointCount: 4 },
  armsRotating: { pointAt: armsRotating, pointCount: 4 },
  armsSmall: { pointAt: armsSmall, pointCount: 4 },
  bars: { pointAt: bars, pointCount: 2, pathCount: BAR_COUNT },
  bending: { pointAt: bending, pointCount: 49 },
  caseVShapeBig: { pointAt: caseVShapeBig, pointCount: 3 },
  caseVShapeSmall: { pointAt: caseVShapeSmall, pointCount: 3 },
  flyingSquares: { pointAt: flyingSquares, pointCount: 4, pathCount: 51, closed: true },
  halfCircle: { pointAt: halfCircle, pointCount: 51 },
  halfCircleThin: { pointAt: halfCircleThin, pointCount: 51 },
  perlinTraces: { pointAt: perlinTraces, pointCount: 197, pathCount: 10 },
  segmentAlternate: { pointAt: segmentAlternate, pointCount: 2 },
  segmentContainsAnotherEnd: { pointAt: segmentContainsAnotherEnd, pointCount: 2 },
  segmentStretch: { pointAt: segmentStretch, pointCount: 2 },
  spring: { pointAt: spring, pointCount: 21 },
} satisfies Record<string, TestCase>;
