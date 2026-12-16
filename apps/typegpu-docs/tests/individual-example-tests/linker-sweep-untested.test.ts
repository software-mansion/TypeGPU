/**
 * @vitest-environment jsdom
 */

// Examples without a test of their own, run only for the linker sweep (LINKER_SWEEP=1).
// They get the common mocks and nothing else; the ones that need more fail to load and are
// reported as skipped by the sweep.

import { describe } from 'vitest';
import { it } from 'typegpu-testing-utility';
import { runExampleTest, setupCommonMocks } from './utils/baseTest.ts';
import {
  mockCreateImageBitmap,
  mockFonts,
  mockImageLoading,
  mockResizeObserver,
} from './utils/commonMocks.ts';
import { emptyDump, sweepMode, writeSweep } from './utils/linkerSweep.ts';

const untested = [
  'advanced/jelly-knob',
  'algorithms/genetic-racing',
  'image-processing/background-segmentation',
  'image-processing/monocular-light-injection',
  'image-processing/selfie-segmentation',
  'rendering/area-light',
  'rendering/caustics-gl',
  'rendering/global-illumination',
  'rendering/os-awards',
  'rendering/pom',
  'rendering/radiance-cascades',
  'rendering/render-bundles',
  'rendering/suika-sdf',
  'rendering/triplanar-mapping',
  'rendering/trippy-raymarching',
  'simple/mesh-skinning',
  'simple/packed-shapes',
  'simple/texture-gl',
  'simple/triangle-gl',
  'tests/buffer-write-benchmark',
  'tests/prefix-scan',
  'tests/prng-cpu-gpu',
  'tests/sdf-docs-examples',
  'tests/sort',
  'tests/texture-compose',
  'tests/texture-mipmaps',
  'tests/texture-write-3d',
  'tests/texture-write',
  'tests/triangle-targets',
  'threejs/attractors',
  'threejs/compute-cloth',
  'threejs/compute-geometry',
  'threejs/compute-particles-snow',
  'threejs/compute-particles',
  'threejs/simple',
  'threejs/test-reused-functions',
  'threejs/texture-access',
  'threejs/varyings',
];

describe.runIf(sweepMode)('linker sweep: examples without a test', () => {
  setupCommonMocks();

  for (const path of untested) {
    const [category, name] = path.split('/') as [string, string];
    it(path, { timeout: 20_000 }, async ({ device, skip }) => {
      for (const mock of [mockResizeObserver, mockFonts, mockImageLoading, mockCreateImageBitmap]) {
        try {
          mock();
        } catch {
          // Already installed by an earlier example of this file
        }
      }
      try {
        await runExampleTest({ category, name }, device);
      } catch (error) {
        if (String(error).includes('Linker sweep failed')) throw error;
        // The example needs mocks this file doesn't have (WebGL, models, assets, ...)
        const reason = String(error).split('\n')[0] ?? '';
        writeSweep({ ...emptyDump(path), skipped: reason });
        skip(reason);
      }
    });
  }
});
