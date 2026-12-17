import type { Module } from '../../wgsir/index.ts';

/**
 * Called with every generated module and the language of its target before it's flattened.
 * `typegpu-testing-utility` sets it to `assertValidModule` when a test imports it, so the
 * validator stays off the production bundle.
 */
export let onModule: ((module: Module, languageKey: string) => void) | undefined;

export function INTERNAL_setModuleHook(
  hook: ((module: Module, languageKey: string) => void) | undefined,
): void {
  onModule = hook;
}
