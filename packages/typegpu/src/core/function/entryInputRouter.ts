import { type Snippet } from '../../data/snippet.ts';
import { type BaseData, isWgslStruct } from '../../data/wgslTypes.ts';
import { WgslTypeError } from '../../errors.ts';
import { $comptimeValueOf, $internal, $repr, $resolve } from '../../shared/symbols.ts';
import {
  type FunctionArgumentAccess,
  runtimeOnly,
  type SelfResolvable,
  type WithComptimeValue,
} from '../../types.ts';

/**
 * Routes `(input) => { input.x }` style property access to the correct WGSL
 * expression: positional args get a direct snippet, struct fields get
 * `structArgName.fieldName`.
 */
export class EntryInputRouter implements BaseData, SelfResolvable, WithComptimeValue {
  readonly [$internal]: Record<string, unknown> = {};
  readonly [$comptimeValueOf] = runtimeOnly;
  readonly type = 'entry-input-router' as const;
  // Type-token only, not present at runtime:
  declare readonly [$repr]: never;

  readonly structArg: FunctionArgumentAccess | undefined;
  /** Maps schemaKey → { WGSL arg name, type } */
  readonly positionalArgsMap: Map<string, FunctionArgumentAccess>;

  constructor(
    structArg: FunctionArgumentAccess | undefined,
    positionalArgs: { schemaKey: string; arg: FunctionArgumentAccess }[],
  ) {
    this.structArg = structArg;
    this.positionalArgsMap = new Map(positionalArgs.map((a) => [a.schemaKey, a.arg]));
  }

  toString(): string {
    return 'entry-input-router';
  }

  [$resolve](): never {
    throw new WgslTypeError(
      'The entry function input cannot be used as a single WGSL value. Access its fields or destructure the input parameter instead.',
    );
  }

  accessProp(propName: string): Snippet | { target: Snippet; prop: string } | undefined {
    const positionalEntry = this.positionalArgsMap.get(propName);
    if (positionalEntry) {
      return positionalEntry();
    }

    const structSnippet = this.structArg?.();
    if (structSnippet && isWgslStruct(structSnippet.dataType)) {
      return { target: structSnippet, prop: propName };
    }

    return undefined;
  }
}

/**
 * The input of an entry function, as seen by a nested function. It's spread across
 * many arguments, so each prop is captured separately, when accessed.
 */
export class CapturedEntryInput extends EntryInputRouter {
  readonly #captureProp: (propName: string) => Snippet | undefined;

  constructor(captureProp: (propName: string) => Snippet | undefined) {
    super(undefined, []);
    this.#captureProp = captureProp;
  }

  override accessProp(propName: string): Snippet | undefined {
    return this.#captureProp(propName);
  }
}
