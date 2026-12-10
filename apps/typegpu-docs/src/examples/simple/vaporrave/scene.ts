import { perlin3d } from '@typegpu/noise';
import { tgpu, common, d, std, type TgpuRoot } from 'typegpu';

import * as c from './constants.ts';
import { circles, floorAngleAccess, floorRotationAccess, grid, rotateXY } from './floor.ts';
import { computeSphereParams, getSphere } from './sphere.ts';
import { LightRay, Ray, SphereParams } from './types.ts';

// == INIT ==
export async function setupScene(root: TgpuRoot, context: GPUCanvasContext) {
  const canvas = context.canvas as HTMLCanvasElement;

  // == BUFFERS ==
  const floorAngleUniform = root.createUniform(d.f32);
  const floorRotationUniform = root.createUniform(d.mat2x2f);
  const sphereParamsUniform = root.createUniform(SphereParams);
  const glowIntensityUniform = root.createUniform(d.f32, c.INITIAL_GLOW_INTENSITY);
  const resolutionUniform = root.createUniform(d.vec2f, [canvas.clientWidth, canvas.clientHeight]);
  // NOTE: Padded to vec4f on purpose. A bare vec3f uniform triggers a WebKit
  // WGSL->Metal codegen bug on iOS/Safari (missing `__unpack` overload for a
  // `packed_float3` uniform), which fails shader compilation.
  const sphereColorUniform = root.createUniform(d.vec4f, d.vec4f(c.initialSphereColor, 1));

  let floorSpeed = 0.25;
  let sphereSpeed = 1;

  const floorPatternSlot = tgpu.slot(circles);

  // == RAYMARCHING ==

  const floorLight = (p: d.v3f) => {
    'use gpu';
    const distToSurface = std.length(c.sphereCenter - p) - sphereParamsUniform.$.radius;
    const light = 10 * std.exp(-0.5 * distToSurface);
    return sphereColorUniform.$.rgb * light;
  };

  const rayMarch = (ro: d.v3f, rd: d.v3f) => {
    'use gpu';
    const result = Ray({
      dist: d.f32(c.MAX_DIST),
      color: d.vec3f(),
    });

    const floorAnalyticRaw = -(ro.y + c.PLANE_OFFSET) / rd.y;
    const floorVisible = rd.y < 0 && floorAnalyticRaw < c.MAX_DIST;
    const floorAnalytic = std.select(c.MAX_DIST, floorAnalyticRaw, floorVisible);

    let glow = d.vec3f();
    let sphereHit = false;
    let distOrigin = d.f32();

    for (let i = 0; i < c.MAX_STEPS; i++) {
      const p = rd * distOrigin + ro;
      const sphereDist = getSphere(p, c.sphereCenter, sphereParamsUniform.$);

      glow += sphereColorUniform.$.rgb * std.exp(-sphereDist);

      if (sphereDist < c.SURF_DIST) {
        sphereHit = true;
        result.dist = distOrigin;
        result.color = d.vec3f(sphereColorUniform.$.rgb);
        break;
      }

      distOrigin += sphereDist;
      if (distOrigin > floorAnalytic) {
        break;
      }
    }

    if (!sphereHit && floorVisible) {
      result.dist = floorAnalytic;
      const p = rd * floorAnalytic + ro;
      result.color = floorPatternSlot.$(p.xz) + floorLight(p);
    }

    return LightRay({ ray: result, glow });
  };

  const fragmentMain = tgpu.fragmentFn({
    in: { uv: d.vec2f },
    out: d.vec4f,
  })((input) => {
    'use gpu';
    const uv = input.uv * 2 - 1;
    uv.y = -uv.y;
    uv.x *= resolutionUniform.$.x / resolutionUniform.$.y;

    // ray origin and direction
    const ro = d.vec3f(0, 2, -1);
    const rd = std.normalize(d.vec3f(uv.x, uv.y, 1));

    // marching
    const march = rayMarch(ro, rd);

    // sky gradient
    const y = rd.y * march.ray.dist + ro.y - 2; // camera at level 2
    const sky = std.mix(c.skyColor1, c.skyColor2, y / c.MAX_DIST);

    // fog coefficient
    const fog = std.min(march.ray.dist / c.MAX_DIST, 1);

    return std.mix(
      std.mix(d.vec4f(march.ray.color, 1), sky, fog),
      d.vec4f(march.glow, 1),
      glowIntensityUniform.$,
    );
  });

  // == UPSCALING ==
  const upscaleLayout = tgpu.bindGroupLayout({
    sceneTexture: { texture: d.texture2d() },
  });
  const linearSampler = root.createSampler({
    magFilter: 'linear',
    minFilter: 'linear',
  });

  let resolutionScale = c.INITIAL_RESOLUTION_SCALE;

  function createSceneTarget() {
    const width = Math.max(1, Math.round(canvas.width * resolutionScale));
    const height = Math.max(1, Math.round(canvas.height * resolutionScale));
    const texture = root
      .createTexture({ size: [width, height], format: 'rgba8unorm' })
      .$usage('sampled', 'render');
    const view = texture.createView();
    const bindGroup = root.createBindGroup(upscaleLayout, { sceneTexture: view });
    return { texture, view, bindGroup, width, height };
  }

  let sceneTarget = createSceneTarget();

  function recreateSceneTarget() {
    sceneTarget.texture.destroy();
    sceneTarget = createSceneTarget();
  }

  const upscalePipeline = root.createRenderPipeline({
    vertex: common.fullScreenTriangle,
    fragment: ({ uv }) => {
      'use gpu';
      return std.textureSample(upscaleLayout.$.sceneTexture, linearSampler.$, uv);
    },
  });

  // == PIPELINE ==

  const perlinCache = perlin3d.staticCache({
    root: root,
    size: d.vec3u(8),
  });

  let renderPipeline = root
    .with(floorPatternSlot, circles)
    .with(floorAngleAccess, floorAngleUniform)
    .with(floorRotationAccess, floorRotationUniform)
    .pipe(perlinCache.inject())
    .createRenderPipeline({
      vertex: common.fullScreenTriangle,
      fragment: fragmentMain,
      targets: { format: 'rgba8unorm' },
    });

  function render() {
    floorAngleUniform.write(floorAngle);
    floorRotationUniform.write(rotateXY(floorAngle));
    sphereParamsUniform.write(computeSphereParams(sphereAngle));

    renderPipeline.withColorAttachment({ view: sceneTarget.view }).draw(3);
    upscalePipeline.withColorAttachment({ view: context }).with(sceneTarget.bindGroup).draw(3);
  }

  let animationFrame: number;
  let floorAngle = 0;
  let sphereAngle = 0;
  let prevAngle = 0;
  function run(timestamp: number) {
    const curAngle = (((timestamp / 1000) % c.PERIOD) / c.PERIOD) * 2 * Math.PI;
    const delta = (curAngle + 2 * Math.PI - prevAngle) % (2 * Math.PI);
    prevAngle = curAngle;

    floorAngle += delta * floorSpeed;
    floorAngle %= c.NUM_CYCLES * Math.PI * 2;
    sphereAngle += delta * sphereSpeed;
    sphereAngle %= c.NUM_CYCLES * Math.PI * 2;

    render();

    animationFrame = requestAnimationFrame(run);
  }

  animationFrame = requestAnimationFrame(run);

  return {
    set glowIntensity(value: number) {
      glowIntensityUniform.write(value);
    },
    set floorSpeed(value: number) {
      floorSpeed = value;
    },
    set sphereSpeed(value: number) {
      sphereSpeed = value;
    },
    set sphereColor(value: d.v3f) {
      sphereColorUniform.write(d.vec4f(value, 1));
    },
    set floorPattern(value: 'grid' | 'circles') {
      renderPipeline = root
        .with(floorPatternSlot, value === 'grid' ? grid : circles)
        .with(floorAngleAccess, floorAngleUniform)
        .with(floorRotationAccess, floorRotationUniform)
        .pipe(perlinCache.inject())
        .createRenderPipeline({
          vertex: common.fullScreenTriangle,
          fragment: fragmentMain,
          targets: { format: 'rgba8unorm' },
        });
    },
    set resolutionScale(value: number) {
      resolutionScale = value;
      recreateSceneTarget();
      render();
    },
    onResize() {
      recreateSceneTarget();
      resolutionUniform.write([canvas.clientWidth, canvas.clientHeight]);
      render();
    },
    onCleanup() {
      cancelAnimationFrame(animationFrame);
      sceneTarget.texture.destroy();
    },
  };
}
