import { describe, expect, it } from 'vitest';
import { d, tgpu } from 'typegpu';
import {
  sdCappedTorus,
  sdgHexagon2d,
  sdHexagon2d,
  sdPentagon2d,
  sdRhombus2d,
  sdStar2d,
  sdTorus,
  sdTriangle2d,
} from '../src/index.ts';

const SQRT3 = Math.sqrt(3);

describe('sdTorus', () => {
  it('is zero on the surface, negative inside the tube and positive outside', () => {
    expect(sdTorus(d.vec3f(1.25, 0, 0), 1, 0.25)).toBeCloseTo(0);
    expect(sdTorus(d.vec3f(0, 0.25, -1), 1, 0.25)).toBeCloseTo(0);
    expect(sdTorus(d.vec3f(1, 0, 0), 1, 0.25)).toBeCloseTo(-0.25);
    expect(sdTorus(d.vec3f(0, 0, 0), 1, 0.25)).toBeCloseTo(0.75);
    expect(sdTorus(d.vec3f(0, 0, 2), 1, 0.25)).toBeCloseTo(0.75);
  });

  it('resolves to WGSL', () => {
    expect(tgpu.resolve([sdTorus])).toMatchInlineSnapshot(`
      "fn sdTorus(point: vec3f, majorRadius: f32, minorRadius: f32) -> f32 {
        let q = vec2f((length(point.xz) - majorRadius), point.y);
        return (length(q) - minorRadius);
      }"
    `);
  });
});

describe('sdCappedTorus', () => {
  // a half torus: the arc spans 90 degrees to each side of (0, majorRadius)
  const sc = d.vec2f(1, 0);

  it('matches a full torus section inside the arc', () => {
    expect(sdCappedTorus(d.vec3f(0, 1.25, 0), sc, 1, 0.25)).toBeCloseTo(0);
    expect(sdCappedTorus(d.vec3f(0, 1, 0), sc, 1, 0.25)).toBeCloseTo(-0.25);
    expect(sdCappedTorus(d.vec3f(1, 0, 0.25), sc, 1, 0.25)).toBeCloseTo(0);
  });

  it('measures from the cap end when outside the arc', () => {
    const quarter = d.vec2f(Math.SQRT1_2, Math.SQRT1_2);
    // the cap end of a 45 degree half-angle arc sits at (r * sin, r * cos)
    const end = d.vec3f(Math.SQRT1_2, Math.SQRT1_2, 0);
    expect(sdCappedTorus(end, quarter, 1, 0.25)).toBeCloseTo(-0.25);
    expect(sdCappedTorus(d.vec3f(1, -1, 0), quarter, 1, 0.25)).toBeCloseTo(
      Math.hypot(1 - Math.SQRT1_2, -1 - Math.SQRT1_2) - 0.25,
    );
  });

  it('is symmetric in x', () => {
    const p = d.vec3f(0.6, 0.4, 0.1);
    expect(sdCappedTorus(p, sc, 1, 0.25)).toBeCloseTo(
      sdCappedTorus(d.vec3f(-0.6, 0.4, 0.1), sc, 1, 0.25),
    );
  });

  it('stays accurate for a tube much thinner than the torus', () => {
    // a large ratio makes the cancellation of an expanded |p|^2 + ra^2 - 2 * ra * k form show
    // up even in the f64 math these CPU tests run with
    expect(sdCappedTorus(d.vec3f(0, 1e8, 1e-4), sc, 1e8, 1e-4)).toBeCloseTo(0, 7);
    expect(sdCappedTorus(d.vec3f(0, 1e8, 3e-4), sc, 1e8, 1e-4)).toBeCloseTo(2e-4, 7);
  });

  it('resolves to WGSL', () => {
    expect(tgpu.resolve([sdCappedTorus])).toMatchInlineSnapshot(`
      "fn sdCappedTorus(point: vec3f, sc: vec2f, majorRadius: f32, minorRadius: f32) -> f32 {
        let p = vec3f(abs(point.x), point.yz);
        let dist = select(length(vec2f((length(p.xy) - majorRadius), p.z)), length(vec3f((p.xy - (sc * majorRadius)), p.z)), ((sc.y * p.x) > (sc.x * p.y)));
        return (dist - minorRadius);
      }"
    `);
  });
});

describe('sdHexagon2d', () => {
  it('is zero on edge midpoints and corners, negative inside, positive outside', () => {
    expect(sdHexagon2d(d.vec2f(0, 1), 1)).toBeCloseTo(0);
    expect(sdHexagon2d(d.vec2f(0, -1), 1)).toBeCloseTo(0);
    // slanted edge midpoint, 60 degrees from the top one
    expect(sdHexagon2d(d.vec2f(SQRT3 / 2, 0.5), 1)).toBeCloseTo(0);
    // corner: circumradius = inradius * 2 / sqrt(3)
    expect(sdHexagon2d(d.vec2f(2 / SQRT3, 0), 1)).toBeCloseTo(0);
    expect(sdHexagon2d(d.vec2f(0, 0), 1)).toBeCloseTo(-1);
    expect(sdHexagon2d(d.vec2f(0, 3), 1)).toBeCloseTo(2);
  });

  it('resolves to WGSL', () => {
    expect(tgpu.resolve([sdHexagon2d])).toMatchInlineSnapshot(`
      "fn sdHexagon2d(point: vec2f, radius: f32) -> f32 {
        let k = vec3f(-0.8660253882408142, 0.5, 0.5773502588272095);
        var p = abs(point);
        p -= (k.xy * (2f * min(dot(k.xy, p), 0f)));
        p -= vec2f(clamp(p.x, (-(k.z) * radius), (k.z * radius)), radius);
        return (length(p) * sign(p.y));
      }"
    `);
  });
});

describe('sdgHexagon2d', () => {
  // wrapped in objects, since `it.each` would spread a bare vector into its components
  const points = [
    { x: 0.1, y: 1.7 },
    { x: 1.6, y: 0.3 },
    { x: -1.2, y: -1.1 },
    { x: 0.3, y: 0.2 },
    { x: -0.5, y: 0.6 },
    { x: 0.9, y: -0.2 },
  ].map(({ x, y }) => ({ x, y, p: d.vec2f(x, y) }));

  it.each(points)('matches sdHexagon2d at ($x, $y)', ({ p }) => {
    expect(sdgHexagon2d(p, 1).x).toBeCloseTo(sdHexagon2d(p, 1), 5);
  });

  it.each(points)('returns the finite-difference gradient at ($x, $y)', ({ p }) => {
    const h = 1e-3;
    const gx =
      (sdHexagon2d(d.vec2f(p.x + h, p.y), 1) - sdHexagon2d(d.vec2f(p.x - h, p.y), 1)) / (2 * h);
    const gy =
      (sdHexagon2d(d.vec2f(p.x, p.y + h), 1) - sdHexagon2d(d.vec2f(p.x, p.y - h), 1)) / (2 * h);
    const result = sdgHexagon2d(p, 1);
    expect(result.y).toBeCloseTo(gx, 2);
    expect(result.z).toBeCloseTo(gy, 2);
    expect(Math.hypot(result.y, result.z)).toBeCloseTo(1, 4);
  });

  it('keeps a unit gradient for tiny hexagons', () => {
    const result = sdgHexagon2d(d.vec2f(0, 2e-9), 1e-9);
    expect(result.y).toBeCloseTo(0);
    expect(result.z).toBeCloseTo(1);
  });

  it('resolves to WGSL', () => {
    expect(tgpu.resolve([sdgHexagon2d])).toMatchInlineSnapshot(`
      "fn sdgHexagon2d(point: vec2f, radius: f32) -> vec3f {
        let k = vec3f(-0.8660253882408142, 0.5, 0.5773502588272095);
        let s = sign(point);
        var p = abs(point);
        let w = dot(k.xy, p);
        p -= (k.xy * (2f * min(w, 0f)));
        p -= vec2f(clamp(p.x, (-(k.z) * radius), (k.z * radius)), radius);
        let d = (length(p) * sign(p.y));
        let g = select(p, vec2f(((-(k.y) * p.x) - (k.x * p.y)), ((-(k.x) * p.x) + (k.y * p.y))), (w < 0f));
        return vec3f(d, ((s * g) / d));
      }"
    `);
  });
});

/** Signed distance to a polygon, by checking every edge and counting ray crossings */
function polygonDistance(p: d.v2f, vertices: d.v2f[]) {
  let result = Infinity;
  let inside = false;
  vertices.forEach((a, i) => {
    const b = vertices[(i + 1) % vertices.length]!;
    const [ex, ey, px, py] = [b.x - a.x, b.y - a.y, p.x - a.x, p.y - a.y];
    const t = Math.min(1, Math.max(0, (px * ex + py * ey) / (ex * ex + ey * ey)));
    result = Math.min(result, Math.hypot(px - ex * t, py - ey * t));
    if (a.y > p.y !== b.y > p.y && px < (ex * py) / ey) {
      inside = !inside;
    }
  });
  return inside ? -result : result;
}

/** Vertices on a circle, `angle` radians clockwise from the top */
function onCircle(radius: number, angle: number) {
  return d.vec2f(radius * Math.sin(angle), radius * Math.cos(angle));
}

const grid: d.v2f[] = [];
for (let x = -1.93; x < 2; x += 0.17) {
  for (let y = -1.89; y < 2; y += 0.19) {
    grid.push(d.vec2f(x, y));
  }
}

function expectToMatchPolygon(sdf: (p: d.v2f) => number, vertices: d.v2f[]) {
  for (const p of grid) {
    expect(sdf(p)).toBeCloseTo(polygonDistance(p, vertices), 4);
  }
}

describe('sdTriangle2d', () => {
  const a = d.vec2f(-0.8, -0.6);
  const b = d.vec2f(1.1, -0.3);
  const c = d.vec2f(0.1, 0.9);

  it('matches the polygon in both winding orders', () => {
    expectToMatchPolygon((p) => sdTriangle2d(p, a, b, c), [a, b, c]);
    expectToMatchPolygon((p) => sdTriangle2d(p, c, b, a), [a, b, c]);
  });

  it('is zero on the vertices', () => {
    expect(sdTriangle2d(a, a, b, c)).toBeCloseTo(0);
    expect(sdTriangle2d(b, a, b, c)).toBeCloseTo(0);
    expect(sdTriangle2d(c, a, b, c)).toBeCloseTo(0);
  });

  it('resolves to WGSL', () => {
    expect(tgpu.resolve([sdTriangle2d])).toMatchInlineSnapshot(`
      "fn dot2(v: vec2f) -> f32 {
        return dot(v, v);
      }

      fn edgeDistanceSq(toPoint: vec2f, edge: vec2f) -> f32 {
        let h = saturate((dot(toPoint, edge) / max(dot2(edge), 1.2e-38f)));
        return dot2((toPoint - (edge * h)));
      }

      fn cross_1(a: vec2f, b: vec2f) -> f32 {
        return ((a.x * b.y) - (a.y * b.x));
      }

      fn sdTriangle2d(point: vec2f, A: vec2f, B: vec2f, C: vec2f) -> f32 {
        let ba = (B - A);
        let cb = (C - B);
        let ac = (A - C);
        let pa = (point - A);
        let pb = (point - B);
        let pc = (point - C);
        let dist = sqrt(min(min(edgeDistanceSq(pa, ba), edgeDistanceSq(pb, cb)), edgeDistanceSq(pc, ac)));
        let winding = sign(cross_1(ba, cb));
        let side = min(min((winding * cross_1(ba, pa)), (winding * cross_1(cb, pb))), (winding * cross_1(ac, pc)));
        return select(dist, -(dist), (side > 0f));
      }"
    `);
  });
});

describe('sdRhombus2d', () => {
  it.each([
    [1, 0.6],
    [0.3, 1.4],
  ])('matches the polygon with half-diagonals %d and %d', (x, y) => {
    expectToMatchPolygon(
      (p) => sdRhombus2d(p, d.vec2f(x, y)),
      [d.vec2f(x, 0), d.vec2f(0, y), d.vec2f(-x, 0), d.vec2f(0, -y)],
    );
  });

  it('resolves to WGSL', () => {
    expect(tgpu.resolve([sdRhombus2d])).toMatchInlineSnapshot(`
      "fn dot2(v: vec2f) -> f32 {
        return dot(v, v);
      }

      fn edgeDistanceSq(toPoint: vec2f, edge: vec2f) -> f32 {
        let h = saturate((dot(toPoint, edge) / max(dot2(edge), 1.2e-38f)));
        return dot2((toPoint - (edge * h)));
      }

      fn cross_1(a: vec2f, b: vec2f) -> f32 {
        return ((a.x * b.y) - (a.y * b.x));
      }

      fn sdRhombus2d(point: vec2f, size: vec2f) -> f32 {
        let edge = vec2f(-(size.x), size.y);
        let toPoint = (abs(point) - vec2f(size.x, 0f));
        let dist = sqrt(edgeDistanceSq(toPoint, edge));
        return select(dist, -(dist), (cross_1(toPoint, edge) < 0f));
      }"
    `);
  });
});

describe('sdPentagon2d', () => {
  it('matches the polygon', () => {
    const circumradius = 0.8 / Math.cos(Math.PI / 5);
    const vertices = [1, 3, 5, 7, 9].map((i) => onCircle(circumradius, (i * Math.PI) / 5));
    expectToMatchPolygon((p) => sdPentagon2d(p, 0.8), vertices);
  });

  it('resolves to WGSL', () => {
    expect(tgpu.resolve([sdPentagon2d])).toMatchInlineSnapshot(`
      "fn sdPentagon2d(point: vec2f, radius: f32) -> f32 {
        let k = vec3f(0.80901700258255, 0.5877852439880371, 0.7265425324440002);
        let n = vec2f(-(k.x), k.y);
        var p = vec2f(abs(point.x), point.y);
        p -= (n * (2f * min(dot(n, p), 0f)));
        p -= (k.xy * (2f * min(dot(k.xy, p), 0f)));
        p -= vec2f(clamp(p.x, (-(k.z) * radius), (k.z * radius)), radius);
        return (length(p) * sign(p.y));
      }"
    `);
  });
});

describe('sdStar2d', () => {
  it.each([
    [5, 1.2, 0.5],
    [3, 1, 0.2],
    [8, 1.5, 1.1],
    // a regular 12-sided polygon
    [6, 1, 1],
  ])('matches the polygon with %d tips and radii %d and %d', (tips, outer, inner) => {
    const vertices = Array.from({ length: tips * 2 }, (_, i) =>
      onCircle(i % 2 === 0 ? outer : inner, (i * Math.PI) / tips),
    );
    expectToMatchPolygon((p) => sdStar2d(p, outer, inner, tips), vertices);
  });

  it('is minus the distance to the closest edge at the center', () => {
    expect(sdStar2d(d.vec2f(), 1, 1, 6)).toBeCloseTo(-Math.cos(Math.PI / 12));
  });

  it('resolves to WGSL', () => {
    expect(tgpu.resolve([sdStar2d])).toMatchInlineSnapshot(`
      "fn dot2(v: vec2f) -> f32 {
        return dot(v, v);
      }

      fn edgeDistanceSq(toPoint: vec2f, edge: vec2f) -> f32 {
        let h = saturate((dot(toPoint, edge) / max(dot2(edge), 1.2e-38f)));
        return dot2((toPoint - (edge * h)));
      }

      fn cross_1(a: vec2f, b: vec2f) -> f32 {
        return ((a.x * b.y) - (a.y * b.x));
      }

      fn sdStar2d(point: vec2f, outerRadius: f32, innerRadius: f32, tips: f32) -> f32 {
        let halfSector = (3.141592653589793f / tips);
        let angle = select(0f, atan2(point.x, point.y), (dot2(point) > 0f));
        let nearestTip = floor(((angle / (2f * halfSector)) + 0.5f));
        let folded = abs((angle - ((nearestTip * 2f) * halfSector)));
        let p = (length(point) * vec2f(sin(folded), cos(folded)));
        let tip = vec2f(0f, outerRadius);
        let edge = ((innerRadius * vec2f(sin(halfSector), cos(halfSector))) - tip);
        let toPoint = (p - tip);
        let dist = sqrt(edgeDistanceSq(toPoint, edge));
        return select(dist, -(dist), (cross_1(edge, toPoint) < 0f));
      }"
    `);
  });
});

describe('tiny 2D shapes', () => {
  it('measure the same distances as large ones', () => {
    const scale = 1e-16;
    const [a, b, c] = [d.vec2f(-0.8, -0.6), d.vec2f(1.1, -0.3), d.vec2f(0.1, 0.9)];
    const size = d.vec2f(1, 0.6);
    for (const p of [d.vec2f(0.5, 0.3), d.vec2f(0.2, 0.1), d.vec2f(-1, 0.7)]) {
      const q = p.mul(scale);
      const triangle = sdTriangle2d(q, a.mul(scale), b.mul(scale), c.mul(scale));
      expect(triangle / scale).toBeCloseTo(sdTriangle2d(p, a, b, c));
      expect(sdRhombus2d(q, size.mul(scale)) / scale).toBeCloseTo(sdRhombus2d(p, size));
      expect(sdStar2d(q, scale, scale / 2, 5) / scale).toBeCloseTo(sdStar2d(p, 1, 0.5, 5));
    }
  });
});

describe('collapsed 2D shapes', () => {
  const center = d.vec2f(0, 0);
  const right = d.vec2f(1, 0);

  it('measure the distance to a point', () => {
    const p = d.vec2f(3, 4);
    expect(sdTriangle2d(p, center, center, center)).toBeCloseTo(5);
    expect(sdRhombus2d(p, center)).toBeCloseTo(5);
    expect(sdPentagon2d(p, 0)).toBeCloseTo(5);
    expect(sdStar2d(p, 0, 0, 5)).toBeCloseTo(5);
  });

  it('measure the distance to a line', () => {
    const p = d.vec2f(3, 0);
    expect(sdTriangle2d(p, center, center, right)).toBeCloseTo(2);
    expect(sdTriangle2d(p, d.vec2f(-1, 0), center, right)).toBeCloseTo(2);
    expect(sdRhombus2d(p, right)).toBeCloseTo(2);
    expect(sdStar2d(d.vec2f(0, 3), 1, 0, 5)).toBeCloseTo(2);
  });
});
