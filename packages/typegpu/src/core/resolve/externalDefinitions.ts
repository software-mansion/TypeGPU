import { type ResolvedSnippet, snip } from '../../data/snippet.ts';
import { isWgslStruct, Void, type WgslStruct } from '../../data/wgslTypes.ts';
import { validateIdentifier } from '../../nameUtils.ts';
import { getName } from '../../shared/meta.ts';
import { $soul } from '../../shared/symbols.ts';
import type { TgpuConst } from '../constant/tgpuConstant.ts';
import { isTgpuFn, type TgpuFn } from '../function/tgpuFn.ts';
import { isVariable, type TgpuVar } from '../variable/tgpuVariable.ts';

/**
 * A resource whose definition is provided by the environment the generated code gets
 * embedded into (e.g. a host engine's shader template), instead of being emitted by TypeGPU.
 */
export type ExternalDefinition = TgpuFn | WgslStruct | TgpuConst | TgpuVar;

/**
 * An external definition that code emitted by a resolution refers to.
 *
 * @property name - The identifier the generated code uses to refer to it.
 * @property definition - The resource passed in `externalDefinitions`.
 */
export interface UsedExternalDefinition {
  name: string;
  definition: ExternalDefinition;
}

function isTgpuConst(value: unknown): value is TgpuConst {
  return (value as TgpuConst)?.resourceType === 'const' && !!(value as TgpuConst)[$soul];
}

/**
 * Checks that the value can be an external definition, and returns the identifier
 * it has to be referred to with.
 */
export function getExternalDefinitionName(definition: unknown): string {
  if (
    !isTgpuFn(definition) &&
    !isWgslStruct(definition) &&
    !isTgpuConst(definition) &&
    !isVariable(definition)
  ) {
    throw new Error(
      `Cannot use ${String(definition)} as an external definition. Only shelled functions, structs, constants and private/workgroup variables are supported.`,
    );
  }

  const name = getName(definition);
  if (name === undefined) {
    throw new Error(
      `External definitions need a name that matches the one defined by the host. Give it one with '.$name()'.`,
    );
  }

  const validation = validateIdentifier(name);
  if (!validation.success) {
    throw new Error(
      `Invalid name of external definition '${name}'${validation.error ? `: ${validation.error}` : ''}`,
    );
  }

  return name;
}

/**
 * What referencing the external definition resolves to, mirroring what
 * resolving its own definition would return.
 */
export function externalDefinitionSnippet(
  definition: ExternalDefinition,
  name: string,
): ResolvedSnippet {
  if (isWgslStruct(definition)) {
    return snip(name, Void, /* origin */ 'runtime');
  }
  if (isTgpuConst(definition)) {
    return snip(name, definition[$soul].dataType, /* origin */ 'constant-immutable-def');
  }
  if (isVariable(definition)) {
    return snip(name, definition[$soul].dataType, /* origin */ definition[$soul].scope);
  }
  return snip(name, definition.shell.returnType, /* origin */ 'runtime');
}
