import type { Module } from '../../wgsir/index.ts';

/**
 * Called with every generated module before it's flattened. Tests set it to
 * `assertValidModule` (`tests/setup/assertModules.ts`), so the validator stays off the
 * production bundle.
 */
export let onModule: ((module: Module) => void) | undefined;

export function INTERNAL_setModuleHook(hook: ((module: Module) => void) | undefined): void {
  onModule = hook;
}
