import type { PackageLocator } from './parameter-set.ts';

export type TypeGPUModule = typeof import('typegpu');
export type TypeGPUDataModule = typeof import('typegpu/data');
export type TypeGPUStdModule = typeof import('typegpu/std');

type RemoteLocator = Exclude<PackageLocator, { type: 'local' }>;

// Versions and PR refs come from the page URL, so they must not be able to change the import path (e.g. with `../`)
const npmVersionRegex = /^[0-9A-Za-z.+^~-]+$/;
const prRefRegex = /^(?:\d+|[0-9a-fA-F]{7,40})$/;

export function getRemoteTypeGPUUrl(locator: RemoteLocator, subpath: '' | 'data/' = ''): string {
  if (locator.type === 'npm') {
    // An empty version field means the latest release
    const version = locator.version || 'latest';
    if (!npmVersionRegex.test(version)) {
      // The value is not echoed back, so a crafted link cannot put its own text on the page
      throw new Error('Invalid TypeGPU version in the link');
    }
    return `https://esm.sh/typegpu@${version}/${subpath}?bundle=false`;
  }

  const ref = locator.commit ?? '';
  if (!prRefRegex.test(ref)) {
    throw new Error('Invalid TypeGPU PR number or commit in the link');
  }
  return `https://esm.sh/pr/software-mansion/TypeGPU/typegpu@${ref}/${subpath}?bundle=false`;
}

// Returns a promise that rejects after 5 seconds, downloading a package should be way faster than that
function timeout(pkgName: string): Promise<never> {
  return new Promise((_, reject) => {
    setTimeout(
      () => reject(new Error(`Downloading '${pkgName}' took longer than 5 seconds`)),
      5000,
    );
  });
}

export async function importTypeGPU(locator: PackageLocator): Promise<TypeGPUModule> {
  if (locator.type === 'local') {
    return Promise.race([import('typegpu'), timeout('typegpu')]);
  }

  if (locator.type === 'npm' || locator.type === 'pr') {
    return Promise.race([
      import(/* @vite-ignore */ getRemoteTypeGPUUrl(locator)),
      timeout('typegpu'),
    ]);
  }

  throw new Error('Unsupported import of `typegpu`');
}

export async function importTypeGPUData(locator: PackageLocator): Promise<TypeGPUDataModule> {
  if (locator.type === 'local') {
    return Promise.race([import('typegpu/data'), timeout('typegpu/data')]);
  }

  if (locator.type === 'npm' || locator.type === 'pr') {
    return Promise.race([
      import(/* @vite-ignore */ getRemoteTypeGPUUrl(locator, 'data/')),
      timeout('typegpu/data'),
    ]);
  }

  throw new Error('Unsupported import of `typegpu/data`');
}
