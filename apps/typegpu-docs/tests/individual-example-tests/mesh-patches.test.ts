/**
 * @vitest-environment jsdom
 */

import { describe, expect } from 'vitest';
import { it } from 'typegpu-testing-utility';
import { runExampleTest, setupCommonMocks } from './utils/baseTest.ts';
import { mockResizeObserver } from './utils/commonMocks.ts';

describe('mesh patches example', () => {
  setupCommonMocks();

  it('resolves one instanced pipeline per patch surface', async ({ device }) => {
    const shaderCodes = await runExampleTest(
      {
        category: 'rendering',
        name: 'mesh-patches',
        setupMocks: mockResizeObserver,
        expectedCalls: 3,
      },
      device,
    );

    expect(shaderCodes).toMatchInlineSnapshot(`
      "struct Camera {
        viewProjection: mat4x4f,
      }

      struct Scene {
        camera: Camera,
        segments: u32,
        wireframe: u32,
      }

      @group(0) @binding(0) var<uniform> scene: Scene;

      fn triangleBarycentrics(vertex_1: u32, segments: u32) -> vec3f {
        var row = u32(((sqrt(((8f * f32(vertex_1)) + 1f)) - 1f) / 2f));
        if ((((row * (row + 1u)) / 2u) > vertex_1)) {
          row -= 1u;
        }
        else {
          if (((((row + 1u) * (row + 2u)) / 2u) <= vertex_1)) {
            row += 1u;
          }
        }
        let start = ((row * (row + 1u)) / 2u);
        let col = (vertex_1 - start);
        return vec3f((1f - (f32(row) / f32(segments))), (f32((row - col)) / f32(segments)), (f32(col) / f32(segments)));
      }

      const vertices: array<vec3f, 60> = array<vec3f, 60>(vec3f(-0.525731086730957, 0.8506507873535156, 0), vec3f(-0.8506507873535156, 0, 0.525731086730957), vec3f(0, 0.525731086730957, 0.8506507873535156), vec3f(-0.525731086730957, 0.8506507873535156, 0), vec3f(0, 0.525731086730957, 0.8506507873535156), vec3f(0.525731086730957, 0.8506507873535156, 0), vec3f(-0.525731086730957, 0.8506507873535156, 0), vec3f(0.525731086730957, 0.8506507873535156, 0), vec3f(0, 0.525731086730957, -0.8506507873535156), vec3f(-0.525731086730957, 0.8506507873535156, 0), vec3f(0, 0.525731086730957, -0.8506507873535156), vec3f(-0.8506507873535156, 0, -0.525731086730957), vec3f(-0.525731086730957, 0.8506507873535156, 0), vec3f(-0.8506507873535156, 0, -0.525731086730957), vec3f(-0.8506507873535156, 0, 0.525731086730957), vec3f(0.525731086730957, 0.8506507873535156, 0), vec3f(0, 0.525731086730957, 0.8506507873535156), vec3f(0.8506507873535156, 0, 0.525731086730957), vec3f(0, 0.525731086730957, 0.8506507873535156), vec3f(-0.8506507873535156, 0, 0.525731086730957), vec3f(0, -0.525731086730957, 0.8506507873535156), vec3f(-0.8506507873535156, 0, 0.525731086730957), vec3f(-0.8506507873535156, 0, -0.525731086730957), vec3f(-0.525731086730957, -0.8506507873535156, 0), vec3f(-0.8506507873535156, 0, -0.525731086730957), vec3f(0, 0.525731086730957, -0.8506507873535156), vec3f(0, -0.525731086730957, -0.8506507873535156), vec3f(0, 0.525731086730957, -0.8506507873535156), vec3f(0.525731086730957, 0.8506507873535156, 0), vec3f(0.8506507873535156, 0, -0.525731086730957), vec3f(0.525731086730957, -0.8506507873535156, 0), vec3f(0.8506507873535156, 0, 0.525731086730957), vec3f(0, -0.525731086730957, 0.8506507873535156), vec3f(0.525731086730957, -0.8506507873535156, 0), vec3f(0, -0.525731086730957, 0.8506507873535156), vec3f(-0.525731086730957, -0.8506507873535156, 0), vec3f(0.525731086730957, -0.8506507873535156, 0), vec3f(-0.525731086730957, -0.8506507873535156, 0), vec3f(0, -0.525731086730957, -0.8506507873535156), vec3f(0.525731086730957, -0.8506507873535156, 0), vec3f(0, -0.525731086730957, -0.8506507873535156), vec3f(0.8506507873535156, 0, -0.525731086730957), vec3f(0.525731086730957, -0.8506507873535156, 0), vec3f(0.8506507873535156, 0, -0.525731086730957), vec3f(0.8506507873535156, 0, 0.525731086730957), vec3f(0, -0.525731086730957, 0.8506507873535156), vec3f(0.8506507873535156, 0, 0.525731086730957), vec3f(0, 0.525731086730957, 0.8506507873535156), vec3f(-0.525731086730957, -0.8506507873535156, 0), vec3f(0, -0.525731086730957, 0.8506507873535156), vec3f(-0.8506507873535156, 0, 0.525731086730957), vec3f(0, -0.525731086730957, -0.8506507873535156), vec3f(-0.525731086730957, -0.8506507873535156, 0), vec3f(-0.8506507873535156, 0, -0.525731086730957), vec3f(0.8506507873535156, 0, -0.525731086730957), vec3f(0, -0.525731086730957, -0.8506507873535156), vec3f(0, 0.525731086730957, -0.8506507873535156), vec3f(0.8506507873535156, 0, 0.525731086730957), vec3f(0.8506507873535156, 0, -0.525731086730957), vec3f(0.525731086730957, 0.8506507873535156, 0));

      fn warp(cosAngle: f32, t: f32) -> f32 {
        let cosHalf = sqrt((0.5f * (1f + cosAngle)));
        let b = ((2f - (2f * cosHalf)) / (2f + cosHalf));
        let u = ((2f * t) - 1f);
        return ((((u * (1f - b)) * 0.5f) / (1f - ((b * u) * u))) + 0.5f);
      }

      fn uniformArea(a: vec3f, b: vec3f, c: vec3f, weights: vec3f) -> vec3f {
        let w = vec3f(warp(dot(b, c), weights.x), warp(dot(a, c), weights.y), warp(dot(a, b), weights.z));
        return normalize((((a * w.x) + (b * w.y)) + (c * w.z)));
      }

      struct Surface {
        position: vec3f,
        normal: vec3f,
        uv: vec2f,
      }

      fn at(patch_1: u32, w: vec3f) -> Surface {
        let offset = (patch_1 * 3u);
        let a = vertices[offset];
        let b = vertices[(offset + 1u)];
        let c = vertices[(offset + 2u)];
        let normal = uniformArea(a, b, c, w);
        return Surface((normal * 0.5f), normal, w.yz);
      }

      struct VertexOut {
        @builtin(position) position: vec4f,
        @location(0) normal: vec3f,
        @location(1) color: vec3f,
        @location(2) grid: vec3f,
      }

      struct VertexIn {
        @builtin(vertex_index) vertexIndex: u32,
        @builtin(instance_index) instanceIndex: u32,
      }

      @vertex fn vertex(_arg_0: VertexIn) -> VertexOut {
        let weights = triangleBarycentrics(_arg_0.vertexIndex, scene.segments);
        let vertex_1 = at(_arg_0.instanceIndex, weights);
        return VertexOut((scene.camera.viewProjection * vec4f((vertex_1.position + vec3f(-1.5, 0, 0)), 1f)), vertex_1.normal, vec3f(0.20000000298023224, 0.6499999761581421, 0.800000011920929), (weights * f32(scene.segments)));
      }

      struct fragment_Input {
        @location(0) normal: vec3f,
        @location(1) color: vec3f,
        @location(2) grid: vec3f,
      }

      @fragment fn fragment(_arg_0: fragment_Input) -> @location(0) vec4f {
        let light = vec3f(-0.2981424033641815, 0.596284806728363, 0.7453559637069702);
        var shaded = (_arg_0.color * (0.25f + (0.75f * saturate(dot(normalize(_arg_0.normal), light)))));
        if ((scene.wireframe != 0u)) {
          let f = fract(_arg_0.grid);
          let distance_1 = (min(f, (1f - f)) / max(fwidth(_arg_0.grid), vec3f(9.999999747378752e-5)));
          let edge = min(distance_1.x, min(distance_1.y, distance_1.z));
          shaded = mix((shaded * 0.2f), shaded, smoothstep(0f, 1f, edge));
        }
        return vec4f(shaded, 1f);
      }

      struct Camera {
        viewProjection: mat4x4f,
      }

      struct Scene {
        camera: Camera,
        segments: u32,
        wireframe: u32,
      }

      @group(0) @binding(0) var<uniform> scene: Scene;

      fn triangleBarycentrics(vertex_1: u32, segments: u32) -> vec3f {
        var row = u32(((sqrt(((8f * f32(vertex_1)) + 1f)) - 1f) / 2f));
        if ((((row * (row + 1u)) / 2u) > vertex_1)) {
          row -= 1u;
        }
        else {
          if (((((row + 1u) * (row + 2u)) / 2u) <= vertex_1)) {
            row += 1u;
          }
        }
        let start = ((row * (row + 1u)) / 2u);
        let col = (vertex_1 - start);
        return vec3f((1f - (f32(row) / f32(segments))), (f32((row - col)) / f32(segments)), (f32(col) / f32(segments)));
      }

      fn bitSigns(bits: u32) -> vec3f {
        return vec3f(f32(select(1i, -1i, ((bits & 1u) != 0u))), f32(select(1i, -1i, ((bits & 2u) != 0u))), f32(select(1i, -1i, ((bits & 4u) != 0u))));
      }

      fn warp(cosAngle: f32, t: f32) -> f32 {
        let cosHalf = sqrt((0.5f * (1f + cosAngle)));
        let b = ((2f - (2f * cosHalf)) / (2f + cosHalf));
        let u = ((2f * t) - 1f);
        return ((((u * (1f - b)) * 0.5f) / (1f - ((b * u) * u))) + 0.5f);
      }

      fn uniformArea(a: vec3f, b: vec3f, c: vec3f, weights: vec3f) -> vec3f {
        let w = vec3f(warp(dot(b, c), weights.x), warp(dot(a, c), weights.y), warp(dot(a, b), weights.z));
        return normalize((((a * w.x) + (b * w.y)) + (c * w.z)));
      }

      fn cornerNormal(octant: u32, weights: vec3f) -> vec3f {
        let signs = bitSigns(octant);
        let w = select(weights.xzy, weights, (((signs.x * signs.y) * signs.z) > 0f));
        return uniformArea(vec3f(signs.x, 0f, 0f), vec3f(0f, signs.y, 0f), vec3f(0f, 0f, signs.z), w);
      }

      struct Surface {
        position: vec3f,
        normal: vec3f,
        uv: vec2f,
      }

      fn quadCoordinates(triangle: u32, weights: vec3f) -> vec2f {
        return select(vec2f(weights.y, (weights.y + weights.z)), vec2f((weights.y + weights.z), weights.z), (triangle == 0u));
      }

      fn arc(a: vec3f, b: vec3f, t: f32) -> vec3f {
        return normalize(mix(a, b, warp(dot(a, b), t)));
      }

      fn edgeSurface(triangle: u32, weights: vec3f, center: vec3f, axis: vec3f, u: vec3f, v: vec3f, halfHeight: f32, radius: f32) -> Surface {
        let w = select(weights.xzy, weights, (dot(cross(v, axis), u) > 0f));
        let uv = quadCoordinates(triangle, w);
        let normal = arc(u, v, uv.x);
        return Surface(((center + (axis * (((2f * uv.y) - 1f) * halfHeight))) + (normal * radius)), normal, uv);
      }

      fn at(patch_1: u32, w: vec3f) -> Surface {
        if ((patch_1 < 8u)) {
          let normal = cornerNormal(patch_1, w);
          let center = vec3f(0f, (bitSigns(patch_1).y * 0.3f), 0f);
          return Surface((center + (normal * 0.35f)), normal, w.yz);
        }
        let signs = bitSigns(((patch_1 - 8u) / 2u));
        let u = (vec3f(1, 0, 0) * signs.x);
        let v = (vec3f(0, 0, 1) * signs.y);
        return edgeSurface((patch_1 % 2u), w, vec3f(), vec3f(0, 1, 0), u, v, 0.3f, 0.35f);
      }

      struct VertexOut {
        @builtin(position) position: vec4f,
        @location(0) normal: vec3f,
        @location(1) color: vec3f,
        @location(2) grid: vec3f,
      }

      struct VertexIn {
        @builtin(vertex_index) vertexIndex: u32,
        @builtin(instance_index) instanceIndex: u32,
      }

      @vertex fn vertex(_arg_0: VertexIn) -> VertexOut {
        let weights = triangleBarycentrics(_arg_0.vertexIndex, scene.segments);
        let vertex_1 = at(_arg_0.instanceIndex, weights);
        return VertexOut((scene.camera.viewProjection * vec4f((vertex_1.position + vec3f()), 1f)), vertex_1.normal, vec3f(0.8999999761581421, 0.550000011920929, 0.20000000298023224), (weights * f32(scene.segments)));
      }

      struct fragment_Input {
        @location(0) normal: vec3f,
        @location(1) color: vec3f,
        @location(2) grid: vec3f,
      }

      @fragment fn fragment(_arg_0: fragment_Input) -> @location(0) vec4f {
        let light = vec3f(-0.2981424033641815, 0.596284806728363, 0.7453559637069702);
        var shaded = (_arg_0.color * (0.25f + (0.75f * saturate(dot(normalize(_arg_0.normal), light)))));
        if ((scene.wireframe != 0u)) {
          let f = fract(_arg_0.grid);
          let distance_1 = (min(f, (1f - f)) / max(fwidth(_arg_0.grid), vec3f(9.999999747378752e-5)));
          let edge = min(distance_1.x, min(distance_1.y, distance_1.z));
          shaded = mix((shaded * 0.2f), shaded, smoothstep(0f, 1f, edge));
        }
        return vec4f(shaded, 1f);
      }

      struct Camera {
        viewProjection: mat4x4f,
      }

      struct Scene {
        camera: Camera,
        segments: u32,
        wireframe: u32,
      }

      @group(0) @binding(0) var<uniform> scene: Scene;

      fn triangleBarycentrics(vertex_1: u32, segments: u32) -> vec3f {
        var row = u32(((sqrt(((8f * f32(vertex_1)) + 1f)) - 1f) / 2f));
        if ((((row * (row + 1u)) / 2u) > vertex_1)) {
          row -= 1u;
        }
        else {
          if (((((row + 1u) * (row + 2u)) / 2u) <= vertex_1)) {
            row += 1u;
          }
        }
        let start = ((row * (row + 1u)) / 2u);
        let col = (vertex_1 - start);
        return vec3f((1f - (f32(row) / f32(segments))), (f32((row - col)) / f32(segments)), (f32(col) / f32(segments)));
      }

      fn bitSigns(bits: u32) -> vec3f {
        return vec3f(f32(select(1i, -1i, ((bits & 1u) != 0u))), f32(select(1i, -1i, ((bits & 2u) != 0u))), f32(select(1i, -1i, ((bits & 4u) != 0u))));
      }

      fn warp(cosAngle: f32, t: f32) -> f32 {
        let cosHalf = sqrt((0.5f * (1f + cosAngle)));
        let b = ((2f - (2f * cosHalf)) / (2f + cosHalf));
        let u = ((2f * t) - 1f);
        return ((((u * (1f - b)) * 0.5f) / (1f - ((b * u) * u))) + 0.5f);
      }

      fn uniformArea(a: vec3f, b: vec3f, c: vec3f, weights: vec3f) -> vec3f {
        let w = vec3f(warp(dot(b, c), weights.x), warp(dot(a, c), weights.y), warp(dot(a, b), weights.z));
        return normalize((((a * w.x) + (b * w.y)) + (c * w.z)));
      }

      fn cornerNormal(octant: u32, weights: vec3f) -> vec3f {
        let signs = bitSigns(octant);
        let w = select(weights.xzy, weights, (((signs.x * signs.y) * signs.z) > 0f));
        return uniformArea(vec3f(signs.x, 0f, 0f), vec3f(0f, signs.y, 0f), vec3f(0f, 0f, signs.z), w);
      }

      struct Surface {
        position: vec3f,
        normal: vec3f,
        uv: vec2f,
      }

      const axes: array<vec3f, 3> = array<vec3f, 3>(vec3f(1, 0, 0), vec3f(0, 1, 0), vec3f(0, 0, 1));

      fn quadCoordinates(triangle: u32, weights: vec3f) -> vec2f {
        return select(vec2f(weights.y, (weights.y + weights.z)), vec2f((weights.y + weights.z), weights.z), (triangle == 0u));
      }

      fn arc(a: vec3f, b: vec3f, t: f32) -> vec3f {
        return normalize(mix(a, b, warp(dot(a, b), t)));
      }

      fn edgeSurface(triangle: u32, weights: vec3f, center: vec3f, axis: vec3f, u: vec3f, v: vec3f, halfHeight: f32, radius: f32) -> Surface {
        let w = select(weights.xzy, weights, (dot(cross(v, axis), u) > 0f));
        let uv = quadCoordinates(triangle, w);
        let normal = arc(u, v, uv.x);
        return Surface(((center + (axis * (((2f * uv.y) - 1f) * halfHeight))) + (normal * radius)), normal, uv);
      }

      fn at(index: u32, w: vec3f) -> Surface {
        let patch_1 = (index + 0u);
        if ((patch_1 < 8u)) {
          let normal = cornerNormal(patch_1, w);
          return Surface(((bitSigns(patch_1) * vec3f(0.30000001192092896)) + (normal * 0.2f)), normal, w.yz);
        }
        if ((patch_1 < 20u)) {
          let face = ((patch_1 - 8u) / 2u);
          let axisIndex = (face / 2u);
          let sign_1 = bitSigns(face).x;
          let normal = (axes[axisIndex] * sign_1);
          let u = axes[((axisIndex + 1u) % 3u)];
          let v = (axes[((axisIndex + 2u) % 3u)] * sign_1);
          let uv = quadCoordinates((patch_1 % 2u), w);
          let position = ((normal * vec3f(0.5)) + (((u * ((2f * uv.x) - 1f)) + (v * ((2f * uv.y) - 1f))) * vec3f(0.30000001192092896)));
          return Surface(position, normal, uv);
        }
        let edge = ((patch_1 - 20u) / 2u);
        let axisIndex = (edge / 4u);
        let axis = axes[axisIndex];
        let signs = bitSigns(edge);
        let u = (axes[((axisIndex + 1u) % 3u)] * signs.x);
        let v = (axes[((axisIndex + 2u) % 3u)] * signs.y);
        return edgeSurface((patch_1 % 2u), w, ((u + v) * vec3f(0.30000001192092896)), axis, u, v, dot(axis, vec3f(0.30000001192092896)), 0.2f);
      }

      struct VertexOut {
        @builtin(position) position: vec4f,
        @location(0) normal: vec3f,
        @location(1) color: vec3f,
        @location(2) grid: vec3f,
      }

      struct VertexIn {
        @builtin(vertex_index) vertexIndex: u32,
        @builtin(instance_index) instanceIndex: u32,
      }

      @vertex fn vertex(_arg_0: VertexIn) -> VertexOut {
        let weights = triangleBarycentrics(_arg_0.vertexIndex, scene.segments);
        let vertex_1 = at(_arg_0.instanceIndex, weights);
        return VertexOut((scene.camera.viewProjection * vec4f((vertex_1.position + vec3f(1.5, 0, 0)), 1f)), vertex_1.normal, vec3f(0.6000000238418579, 0.4000000059604645, 0.800000011920929), (weights * f32(scene.segments)));
      }

      struct fragment_Input {
        @location(0) normal: vec3f,
        @location(1) color: vec3f,
        @location(2) grid: vec3f,
      }

      @fragment fn fragment(_arg_0: fragment_Input) -> @location(0) vec4f {
        let light = vec3f(-0.2981424033641815, 0.596284806728363, 0.7453559637069702);
        var shaded = (_arg_0.color * (0.25f + (0.75f * saturate(dot(normalize(_arg_0.normal), light)))));
        if ((scene.wireframe != 0u)) {
          let f = fract(_arg_0.grid);
          let distance_1 = (min(f, (1f - f)) / max(fwidth(_arg_0.grid), vec3f(9.999999747378752e-5)));
          let edge = min(distance_1.x, min(distance_1.y, distance_1.z));
          shaded = mix((shaded * 0.2f), shaded, smoothstep(0f, 1f, edge));
        }
        return vec4f(shaded, 1f);
      }"
    `);

    const signatures = shaderCodes.match(/^fn .*(?= \{$)/gm);
    expect([...new Set(signatures)].join('\n')).toMatchInlineSnapshot(`
      "fn triangleBarycentrics(vertex_1: u32, segments: u32) -> vec3f
      fn warp(cosAngle: f32, t: f32) -> f32
      fn uniformArea(a: vec3f, b: vec3f, c: vec3f, weights: vec3f) -> vec3f
      fn at(patch_1: u32, w: vec3f) -> Surface
      fn bitSigns(bits: u32) -> vec3f
      fn cornerNormal(octant: u32, weights: vec3f) -> vec3f
      fn quadCoordinates(triangle: u32, weights: vec3f) -> vec2f
      fn arc(a: vec3f, b: vec3f, t: f32) -> vec3f
      fn edgeSurface(triangle: u32, weights: vec3f, center: vec3f, axis: vec3f, u: vec3f, v: vec3f, halfHeight: f32, radius: f32) -> Surface
      fn at(index: u32, w: vec3f) -> Surface"
    `);
  });
});
