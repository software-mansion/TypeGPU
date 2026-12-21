<div align="center">

# @typegpu/geometry

</div>

A set of geometry helper functions for use in WebGPU/TypeGPU apps.

## Lines

`lines.polyline` draws a path of two or more points. It handles the segment indices, joins
and end caps. Create the path and pipeline once, then call `path.draw` each frame.

```ts
import { lines } from '@typegpu/geometry';
import { d } from 'typegpu';

const path = lines.polyline(root, {
  points: [[-0.7, -0.2], [0, 0.6], [0.7, -0.2]],
  width: 0.04,
  endCap: lines.arrowCap({ length: 5 }),
});
const pipeline = root.createRenderPipeline({
  vertex: path.vertex,
  fragment: () => {
    'use gpu';
    return d.vec4f(0.2, 0.5, 1, 1);
  },
});

path.draw(pipeline.withColorAttachment({ view: context }));
```

The default vertex shader takes clip-space positions and assumes a square viewport.
`width` is the full width in the same units as the positions. For a closed loop, set
`closed: true` and supply at least three points without repeating the first one.

For variable widths, pass a readonly array binding of `LineControlPoint` values as
`points` and omit `width`. Each point has a 2D `position` and a positive `radius`
(half the width). Update that buffer without rebuilding the path. Call `path.destroy()`
when finished. It releases the index buffer and any positions uploaded from a JS array.
Buffers you supply remain yours.

### Caps

Choose `startCap` and `endCap` independently. Both default to `lines.roundCap()`.
Other choices are `lines.arrowCap()`, `lines.buttCap()`, `lines.squareCap()`,
`lines.triangleCap()` and `lines.wedgeCap()`. Each returns a GPU function. You can
also pass a custom GPU function directly.

Each arrowhead takes its own options. For example, shorten just the second arrowhead
and keep the default width and slant at both ends.

```ts
const path = lines.polyline(root, {
  points: [[-0.7, 0], [0.7, 0]],
  width: 0.04,
  startCap: lines.arrowCap(),
  endCap: lines.arrowCap({ length: 4 }),
});
```

- `length` measures from the tip back to the shaft in units of the local radius. It defaults to 7.5.
- `width` adds to each side of the shaft in units of the local radius. It defaults to 1.5.
- `slant` controls how far the outer corners sweep back per unit of added width. It defaults to 0.8.

### Joins

The default `lines.roundJoin()` rounds each corner. Use `lines.bevelJoin()` for a straight
cut, `lines.miterJoin()` for a pointed corner, or supply a custom GPU function.
Miters shorten at sharp turns. The default limit is twice the local radius.

```ts
const path = lines.polyline(root, {
  points: [[-0.7, -0.2], [0, 0.6], [0.7, -0.2]],
  width: 0.04,
  join: lines.miterJoin({ limit: 3 }),
});
```

### Procedural paths

Use `pointAt` to generate points in the vertex shader. This draws eight paths in one call.
Each path has 64 points, so the function receives path indices 0–7 and point indices 0–63.

```ts
import { LineControlPoint, lines } from '@typegpu/geometry';
import { d, std } from 'typegpu';

const waves = lines.polyline(root, {
  pathCount: 8,
  pointCount: 64,
  join: lines.bevelJoin(),
  pointAt: (path, i) => {
    'use gpu';
    const t = d.f32(i) / 63;
    const y = d.f32(path) * 0.22 - 0.77 + 0.08 * std.sin(t * 12);
    return LineControlPoint({ position: d.vec2f(t * 1.8 - 0.9, y), radius: 0.005 + t * 0.02 });
  },
});
```

The shader may evaluate four points per vertex. For expensive curves, consider computing
the points once into a buffer. For custom projection or shading, call
`waves.vertexAt($vertexIndex, $instanceIndex)` in your vertex shader. It returns
`vertexPosition` in the input coordinate system, the interpolation weight `w`, the default
`clipPosition`, `pathIndex`, `segmentIndex`, and `across` (0 on the centerline and 1 on
the edge). Pass `across` to the fragment shader for an interpolated distance across the stroke.

`subdivisions` sets the number of triangles per half-join or half-cap.
Set `mode: 'left'` to draw one side or `mode: 'wireframe'` to draw the triangle edges.
For wireframes, also set `primitive: path.primitive` on the pipeline.

For manual draws, bind `path.indexBuffer` and call `drawIndexed(path.indexCount, path.instanceCount)`.
The lower-level [line primitives](./docs/LinesExplanation.md) remain available.

## TypeGPU is created by Software Mansion

[![swm](https://logo.swmansion.com/logo?color=white&variant=desktop&width=150&tag=typegpu-github 'Software Mansion')](https://swmansion.com)

Since 2012 [Software Mansion](https://swmansion.com) is a software agency with
experience in building web and mobile apps. We are Core React Native
Contributors and experts in dealing with all kinds of React Native issues. We
can help you build your next dream product –
[Hire us](https://swmansion.com/contact/projects?utm_source=typegpu&utm_medium=readme).
