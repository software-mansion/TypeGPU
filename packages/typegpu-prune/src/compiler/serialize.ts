/**
 * Runs a `precompile()` arrow on a recording root and turns its result into JS code
 * for the pruned runtime. Bundled together with the user's arrow by the evaluator,
 * so that it shares the same `typegpu` instance.
 */

import type { TgpuRoot } from 'typegpu';
import { capture, type CaptureOptions } from './capture.ts';
import { emitWithImports, type KeptImport } from './emit.ts';
import { watchEnvironment, watchLimits } from './environment.ts';

export { PrecompileError } from './capture.ts';

export interface SerializeOptions {
  features?: CaptureOptions['features'];
}

/** What the evaluator adds to the options of the user */
export interface SerializeContext {
  /** Names in scope where the code goes */
  reserved?: readonly string[];
}

export interface SerializeResult {
  /** An expression calling `__tgpuPruneAttach`, to replace the `precompile()` call with */
  code: string;
  /** Imports the code needs, for functions left as such */
  imports: KeptImport[];
  warnings: string[];
}

export async function serializePrecompiled(
  fn: (root: TgpuRoot) => unknown,
  options: SerializeOptions = {},
  { reserved }: SerializeContext = {},
): Promise<SerializeResult> {
  const read = new Set<string>();
  const {
    result: { artifact, async, warnings },
    warnings: environment,
  } = await watchEnvironment((watched) =>
    // What capturing hands out besides the root isn't there at runtime
    capture(
      (root) => {
        const { device } = root;
        watchLimits(device.limits, (message) => read.add(message));
        return watched(() => fn(root));
      },
      { features: options.features },
    ),
  );
  return {
    ...emitWithImports(artifact, { async, reserved }),
    warnings: [...warnings, ...environment, ...read],
  };
}
