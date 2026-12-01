import { atom } from 'jotai';

/**
 * Source files and typings made available to the example editors and the translator,
 * keyed by their path in a virtual `node_modules` tree, e.g.
 * `node_modules/typegpu/package.json` or `node_modules/@types/three/build/three.webgpu.d.ts`.
 *
 * Every package keeps its own `package.json`, so module specifiers resolve through each
 * package's `exports` (and `@types/*` for packages without their own types), the same way
 * they would in a real project. Exposing a new package means adding it to one of the globs below.
 */
export type SandboxFiles = Record<string, string>;

const PACKAGES_DIR = '../../../../../packages/';
const NODE_MODULES_DIR = '../../../node_modules/';
const HOISTED_NODE_MODULES_DIR = '../../../../../node_modules/.pnpm/node_modules/';

// Workspace packages are loaded from source, so changes to them show up in the examples right away.
const packageFiles = import.meta.glob(
  [
    '../../../../../packages/*/src/**/*.js',
    '../../../../../packages/*/src/**/*.ts',
    '../../../../../packages/*/src/**/*.tsx',
    '../../../../../packages/*/package.json',
    // Ambient declarations for typegpu's own build. Examples run under Vite, whose types come below.
    '!../../../../../packages/typegpu/src/globals.d.ts',
  ],
  {
    query: 'raw',
    import: 'default',
  },
) as Record<string, () => Promise<string>>;

const dependencyFiles = import.meta.glob(
  [
    '../../../node_modules/@types/{react,react-dom,three}/package.json',
    '../../../node_modules/@types/{react,react-dom,three}/**/*.d.ts',
    '../../../node_modules/@webgpu/types/package.json',
    '../../../node_modules/@webgpu/types/dist/index.d.ts',
    '../../../node_modules/typed-binary/package.json',
    '../../../node_modules/typed-binary/dist/**/*.d.ts',
    '../../../node_modules/wgpu-matrix/package.json',
    '../../../node_modules/wgpu-matrix/dist/3.x/*.d.ts',
    '../../../node_modules/morphcharts/{package.json,dist/**/*.d.ts}',
    '../../../node_modules/@dimforge/rapier2d-compat/package.json',
    '../../../node_modules/@dimforge/rapier2d-compat/**/*.d.ts',
    '../../../node_modules/onnxruntime-web/{package.json,types.d.ts}',
    '../../../node_modules/@loaders.gl/{core,obj,gltf}/{package.json,dist/**/*.d.ts}',
  ],
  {
    query: 'raw',
    import: 'default',
  },
) as Record<string, () => Promise<string>>;

// Packages that the docs app doesn't depend on directly, but whose types the ones above (or the
// examples) need. pnpm hoists every installed package into `node_modules/.pnpm/node_modules`.
const hoistedFiles = import.meta.glob(
  [
    // `import.meta.env`, `import.meta.glob`, etc., which the examples use
    '../../../../../node_modules/.pnpm/node_modules/vite/{package.json,client.d.ts,types/**/*.d.ts}',
    // Needed by onnxruntime-web
    '../../../../../node_modules/.pnpm/node_modules/onnxruntime-common/{package.json,dist/**/*.d.ts}',
    // Needed by morphcharts
    '../../../../../node_modules/.pnpm/node_modules/gl-matrix/{package.json,*.d.ts}',
    // Needed by @loaders.gl/*
    '../../../../../node_modules/.pnpm/node_modules/@loaders.gl/{loader-utils,schema,draco,images,textures}/{package.json,dist/**/*.d.ts}',
    '../../../../../node_modules/.pnpm/node_modules/@probe.gl/{log,stats}/{package.json,dist/**/*.d.ts}',
    '../../../../../node_modules/.pnpm/node_modules/@math.gl/types/{package.json,dist/**/*.d.ts}',
    '../../../../../node_modules/.pnpm/node_modules/ktx-parse/{package.json,dist/**/*.d.ts}',
  ],
  {
    query: 'raw',
    import: 'default',
  },
) as Record<string, () => Promise<string>>;

async function loadAll(
  globResult: Record<string, () => Promise<string>>,
): Promise<[path: string, content: string][]> {
  return Promise.all(
    Object.entries(globResult).map(async ([path, load]) => [path, await load()] as const),
  );
}

export const sandboxFilesAtom = atom(async (): Promise<SandboxFiles> => {
  const [packages, dependencies, hoisted] = await Promise.all([
    loadAll(packageFiles),
    loadAll(dependencyFiles),
    loadAll(hoistedFiles),
  ]);

  // Workspace packages live in `packages/<dir>`, but need to be placed under their npm name,
  // e.g. `packages/typegpu-noise` -> `node_modules/@typegpu/noise`.
  const packageNames = new Map<string, string>();
  for (const [path, content] of packages) {
    const [dir, file] = path.slice(PACKAGES_DIR.length).split('/');
    if (file === 'package.json') {
      packageNames.set(dir, (JSON.parse(content) as { name: string }).name);
    }
  }

  const files: SandboxFiles = {};
  for (const [path, content] of packages) {
    const [dir, ...rest] = path.slice(PACKAGES_DIR.length).split('/');
    files[`node_modules/${packageNames.get(dir) ?? dir}/${rest.join('/')}`] = content;
  }
  for (const [path, content] of dependencies) {
    files[`node_modules/${path.slice(NODE_MODULES_DIR.length)}`] = content;
  }
  for (const [path, content] of hoisted) {
    files[`node_modules/${path.slice(HOISTED_NODE_MODULES_DIR.length)}`] = content;
  }
  return files;
});
