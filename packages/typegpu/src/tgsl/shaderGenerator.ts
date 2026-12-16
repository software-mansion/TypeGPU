import type { Block, Expression } from 'tinyest';
import type { BaseData } from '../data/wgslTypes.ts';
import type { ResolvedSnippet, Snippet } from '../data/snippet.ts';
import type { VariableScope } from '../core/variable/tgpuVariable.ts';
import type {
  BindableBufferUsage,
  FunctionArgument,
  ResolutionCtx,
  ShaderStage,
} from '../types.ts';
import type { AnyFn } from '../core/function/fnTypes.ts';
import type * as wgsir from '../wgsir/index.ts';

export interface FunctionDefinitionOptions {
  readonly functionType: 'normal' | ShaderStage;
  /**
   * Only a suggestion, the flattener gives each function a unique name.
   */
  readonly nameHint: string | undefined;
  readonly workgroupSize?: readonly number[] | undefined;
  readonly args: readonly FunctionArgument[];
  readonly body: Block;
  /**
   * Parameters that were omitted at the call site (`fn(a)` or `fn(a, undefined)`), in parameter order.
   */
  readonly omittedParams?: readonly OmittedParam[] | undefined;

  determineReturnType(): BaseData;
}

export interface OmittedParam {
  readonly name: string;
  /**
   * The parameter's default value (`(a, b = 2) => ...`), declared at the top of the function body.
   * Optional parameters without a default (`(a, b?: number) => ...`) are comptime-known `undefined`.
   */
  readonly default?: Expression | undefined;
}

export interface ConstantDefinitionOptions {
  readonly nameHint: string | undefined;
  readonly dataType: BaseData;
  readonly init: Snippet;
}

export interface VariableDefinitionOptions {
  readonly scope: VariableScope | BindableBufferUsage | 'handle' | 'immediate';
  readonly nameHint: string | undefined;
  readonly dataType: BaseData;
  readonly init: Snippet | undefined;
  readonly group?: wgsir.GroupAttributeNode | undefined;
  readonly binding?: number | wgsir.BindingAttributeNode | undefined;
}

export interface ResolvedStatement {
  /**
   * The statements to append to the enclosing block. Empty if the source statement only had
   * an effect at comptime (e.g. it defined an alias).
   */
  nodes: readonly wgsir.Stmt[];
  /**
   * True if the statements define variables that would be scoped to the nearest block.
   */
  definesInNearestScope: boolean;
  /**
   * If not undefined, the execution of the statements *ends* in a control flow statement
   * that will always cause the subsequent statements to not be executed.
   *
   * For example, `return;`, `break;` and  `continue;` will have this field set to 'return',
   * 'break' and 'continue' respectively. So will any sequence of statements that end with
   * them, or `return value;`
   *
   * However, the statement `if (cond) { return; }` has `endsWithControlFlow` set to `undefined`,
   * because it's not guaranteed that including it in a sequence will cause all
   * subsequent statements to be unreachable.
   */
  endsWithControlFlow?: 'return' | 'break' | 'continue' | undefined;
}

/**
 * **NOTE: This is an unstable API and may change in the future.**
 *
 * Used to instantiate generators, once per resolution context
 */
export interface ShaderGeneratorClass<T extends ShaderGenerator = ShaderGenerator> {
  new (): T;
}

/**
 * **NOTE: This is an unstable API and may change in the future.**
 *
 * Turns TypeGPU constructs ('use gpu' function bodies, resources) into IR. It knows nothing
 * about the language the IR ends up being flattened to, about names, or about formatting.
 */
export interface ShaderGenerator {
  initGenerator(ctx: ResolutionCtx): void;

  /** @returns a snippet holding a `GlobalConstDecl` node (a reference to the constant) */
  declareGlobalConst(options: ConstantDefinitionOptions): ResolvedSnippet;
  /** @returns a snippet holding a `GlobalVarDecl` node (a reference to the variable) */
  declareGlobalVar(options: VariableDefinitionOptions): ResolvedSnippet;
  functionDefinition(options: FunctionDefinitionOptions): wgsir.FnDecl;

  /** @returns a snippet holding a `ConstructNode` */
  typeInstantiation(schema: BaseData, args: readonly Snippet[]): ResolvedSnippet;
  /** @returns a snippet holding a `LiteralNode` */
  numericLiteral(value: number, schema: BaseData): ResolvedSnippet;
  /**
   * Can be used to call arbitrary helper functions during shader generation, e.g. for polifylls.
   */
  call(callee: AnyFn, args: readonly Snippet[]): Snippet;
}
