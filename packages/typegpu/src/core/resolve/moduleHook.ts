import type { Module } from '../../wgsir/index.ts';

/**
 * Called with every generated module and the language of its target before it's flattened.
 * Vitest setup installs `assertValidModule` for each test file, keeping the validator
 * out of production bundles.
 */
export let onModule: ((module: Module, languageKey: string) => void) | undefined;

export function INTERNAL_setModuleHook(
  hook: ((module: Module, languageKey: string) => void) | undefined,
): void {
  onModule = hook;
}
