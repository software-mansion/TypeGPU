import { atom } from 'jotai';
import { entries, fromEntries } from 'remeda';

import dtsWebGPU from '@webgpu/types/dist/index.d.ts?raw';
// oxlint-disable-next-line import/default
import dtsWgpuMatrix from 'wgpu-matrix/dist/3.x/wgpu-matrix.d.ts?raw';

export interface SandboxModuleDefinition {
  typeDef: { filename?: string; content: string } | { reroute: string };
  import?: { filename?: string; content: string } | { reroute: string } | undefined;
}

function srcFileToModule(
  [filepath, content]: [string, string],
  baseUrl: string,
): [moduleKey: string, moduleDef: SandboxModuleDefinition] {
  const filename = filepath.replace(baseUrl, '');
  const def = {
    filename,
    content,
  };

  return [
    filename,
    {
      typeDef: def,
      import: def,
    },
  ] as const;
}

function dtsFileToModule(
  [filepath, content]: [string, string],
  baseUrl: string,
): [moduleKey: string, moduleDef: SandboxModuleDefinition] {
  const filename = filepath.replace(baseUrl, '');

  return [
    filename,
    {
      typeDef: {
        filename,
        content,
      },
    },
  ] as const;
}

const allPackagesSrcFiles = import.meta.glob(
  [
    '../../../../../packages/*/src/**/*.js',
    '../../../../../packages/*/src/**/*.ts',
    '../../../../../packages/*/package.json',
  ],
  {
    query: 'raw',
    import: 'default',
  },
) as Record<string, () => Promise<string>>;

const reactModules = import.meta.glob('../../../node_modules/@types/react/**/*.d.ts', {
  query: 'raw',
  import: 'default',
}) as Record<string, () => Promise<string>>;

const threeModules = import.meta.glob('../../../node_modules/@types/three/**/*.d.ts', {
  query: 'raw',
  import: 'default',
}) as Record<string, () => Promise<string>>;

const mediacaptureModules = import.meta.glob(
  '../../../node_modules/@types/dom-mediacapture-transform/**/*.d.ts',
  {
    query: 'raw',
    import: 'default',
  },
) as Record<string, () => Promise<string>>;

export const sandboxModulesAtom = atom(
  async (): Promise<Record<string, SandboxModuleDefinition>> => {
    const localModulePromises = entries(allPackagesSrcFiles).map(async ([key, getContent]) =>
      srcFileToModule([key, await getContent()], '../../../../../packages/'),
    );

    const nodeModulePromises = [
      ...entries(threeModules),
      ...entries(mediacaptureModules),
      ...entries(reactModules),
    ].map(async ([key, getContent]) =>
      dtsFileToModule([key, await getContent()], '../../../node_modules/'),
    );

    const localModules = fromEntries(await Promise.all(localModulePromises));
    const nodeModules = fromEntries(await Promise.all(nodeModulePromises));

    return {
      ...localModules,
      ...nodeModules,

      react: {
        typeDef: { reroute: '@types/react/index.d.ts' },
      },
      '@webgpu/types': {
        typeDef: { content: dtsWebGPU },
      },
      'wgpu-matrix': {
        typeDef: { filename: 'wgpu-matrix.d.ts', content: dtsWgpuMatrix },
      },
      tinyest: {
        import: { reroute: 'tinyest/src/index.ts' },
        typeDef: { reroute: 'tinyest/src/index.ts' },
      },
      typegpu: {
        import: { reroute: 'typegpu/src/index.js' },
        typeDef: { reroute: 'typegpu/src/index.d.ts' },
      },
      'typegpu/data': {
        import: { reroute: 'typegpu/src/data/index.ts' },
        typeDef: { reroute: 'typegpu/src/data/index.ts' },
      },
      'typegpu/std': {
        import: { reroute: 'typegpu/src/std/index.ts' },
        typeDef: { reroute: 'typegpu/src/std/index.ts' },
      },
      'typegpu/common': {
        import: { reroute: 'typegpu/src/common/index.ts' },
        typeDef: { reroute: 'typegpu/src/common/index.ts' },
      },
      // TypeGPU's internal subpath import (`imports` in its package.json), which the
      // virtual file system doesn't resolve on its own. `env.ts` is the condition-less fallback.
      '#env': {
        import: { reroute: 'typegpu/src/shared/env.ts' },
        typeDef: { reroute: 'typegpu/src/shared/env.ts' },
      },

      // Three.js, for examples of @typegpu/three
      three: {
        typeDef: { reroute: '@types/three/build/three.module.d.ts' },
      },
      'three/webgpu': {
        typeDef: { reroute: '@types/three/build/three.webgpu.d.ts' },
      },
      'three/tsl': {
        typeDef: { reroute: '@types/three/build/three.tsl.d.ts' },
      },
      'three/addons': {
        typeDef: { reroute: '@types/three/examples/jsm/Addons.d.ts' },
      },
      'three/addons/*': {
        typeDef: { reroute: '@types/three/examples/jsm/*' },
      },
      'three/examples/jsm/*': {
        typeDef: { reroute: '@types/three/examples/jsm/*' },
      },

      // Utility modules
      '@typegpu/noise': {
        import: { reroute: 'typegpu-noise/src/index.ts' },
        typeDef: { reroute: 'typegpu-noise/src/index.ts' },
      },
      '@typegpu/gl': {
        import: { reroute: 'typegpu-gl/src/index.ts' },
        typeDef: { reroute: 'typegpu-gl/src/index.ts' },
      },
      '@typegpu/color': {
        import: { reroute: 'typegpu-color/src/index.ts' },
        typeDef: { reroute: 'typegpu-color/src/index.ts' },
      },
      '@typegpu/three': {
        typeDef: { reroute: 'typegpu-three/src/index.ts' },
      },
      '@typegpu/algorithm': {
        import: { reroute: 'typegpu-algorithm/src/index.ts' },
        typeDef: { reroute: 'typegpu-algorithm/src/index.ts' },
      },
      '@typegpu/radiance-cascades/holographic': {
        import: { reroute: 'typegpu-radiance-cascades/src/holographic/index.ts' },
        typeDef: { reroute: 'typegpu-radiance-cascades/src/holographic/index.ts' },
      },
      '@typegpu/geometry': {
        import: { reroute: 'typegpu-geometry/src/index.ts' },
        typeDef: { reroute: 'typegpu-geometry/src/index.ts' },
      },
      '@typegpu/sdf': {
        typeDef: { reroute: 'typegpu-sdf/src/index.ts' },
      },
      '@typegpu/react': {
        typeDef: { reroute: 'typegpu-react/src/browser/index.ts' },
      },
    };
  },
);
