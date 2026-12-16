import { $internal } from '../../shared/symbols.ts';
import { createFlattenState, type FlattenState } from '../../wgsir/target.ts';

export interface Namespace {
  readonly [$internal]: {
    readonly generation?: object | undefined;
    readonly flattenState: FlattenState;
  };
}

export interface NamespaceOptions {
  /** Opt into sharing generated IR across independent naming scopes. Captures must stay fixed. */
  generation?: object | undefined;
  names?: 'random' | 'strict' | undefined;
}

export function namespace(options?: NamespaceOptions): Namespace {
  return {
    [$internal]: {
      generation: options?.generation,
      flattenState: createFlattenState(options?.names ?? 'strict'),
    },
  };
}
