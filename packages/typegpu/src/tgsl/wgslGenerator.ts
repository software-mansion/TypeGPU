import * as tinyest from 'tinyest';
import { stitch } from '../core/resolve/stitch.ts';
import { arrayOf } from '../data/array.ts';
import { isWgslBuffer, type WgslBuffer } from '../data/buffer.ts';
import { type AnyData, isUnstruct, UnknownData, undecorate, unptr } from '../data/dataTypes.ts';
import { bool, i32, u32 } from '../data/numeric.ts';
import { vec2u, vec3u, vec4u } from '../data/vector.ts';
import {
  fallthroughCopyOrigin,
  isMutableOrigin,
  isStoredInMemory,
  type Origin,
  type ResolvedSnippet,
  snip,
  type Snippet,
} from '../data/snippet.ts';
import * as wgsl from '../data/wgslTypes.ts';
import {
  invariant,
  ResolutionError,
  WgslForbiddenStatementError,
  WgslTypeError,
} from '../errors.ts';
import { getName } from '../shared/meta.ts';
import {
  $gpuCallable,
  $gpuCallableStrictSignature,
  $internal,
  $providing,
  isMarkedInternal,
} from '../shared/symbols.ts';
import { safeStringify } from '../shared/stringify.ts';
import { powOperator } from '../std/numeric.ts';
import { add, div, mul, neg, sub } from '../std/operators.ts';
import { eq, ne, lt, le, gt, ge, not } from '../std/boolean.ts';

import {
  asComptime,
  isConstant,
  isGPUCallable,
  type BindableBufferUsage,
  type ResolutionCtx,
} from '../types.ts';
import { convertStructValues, convertToCommonType, tryConvertSnippet } from './conversion.ts';
import {
  ArrayExpression,
  coerceToSnippet,
  concretize,
  numericLiteralToSnippet,
  TemplateLiteralExpression,
} from './generationHelpers.ts';
import { Swizzle } from './swizzle.ts';
import { accessIndex } from './accessIndex.ts';
import { accessProp } from './accessProp.ts';
import type {
  ShaderGenerator,
  ConstantDefinitionOptions,
  FunctionDeclarationOptions,
  FunctionDefinitionOptions,
  OmittedParam,
  VariableDefinitionOptions,
  BinaryOperator,
  ResolvedStatement,
} from './shaderGenerator.ts';
import { resolveData } from '../core/resolve/resolveData.ts';
import { createPtrFromOrigin, implicitFrom, ptrFn } from '../data/ptr.ts';
import { _ref, derefSnippet, RefOperator } from '../data/ref.ts';
import { constant } from '../core/constant/tgpuConstant.ts';
import { unroll, UnrollableIterable } from '../core/unroll/tgpuUnroll.ts';
import { isGenericFn } from '../core/function/tgpuFn.ts';
import type { AnyFn } from '../core/function/fnTypes.ts';
import { AutoStruct } from '../data/autoStruct.ts';
import { mathToStd, supportedLogOps } from './jsPolyfills.ts';
import type { ExternalMap } from '../core/resolve/externals.ts';
import * as forOfUtils from './forOfUtils.ts';
import { isTgpuRange } from '../std/range.ts';
import { stringifyNode, stringifyObjectProperty } from '../shared/tseynit.ts';
import { getSourceNode, setSourceNode, stringifySnippet } from './stringifySnippet.ts';
import { getAttributesString } from '../data/attributes.ts';
import { validSelectBranchTypes } from '../std/boolean.ts';
import { isInfixDispatch } from './infixDispatch.ts';
import type { VariableScope } from '../core/variable/tgpuVariable.ts';
import { DEV } from '../shared/env.ts';
import { logger } from '../tgpuLogger.ts';
import { TgpuDeclareImpl } from '../core/declare/tgpuDeclare.ts';
import { isWgslComparisonSampler, isWgslSampler } from '../data/sampler.ts';
import { isWgslExternalTexture, isWgslStorageTexture, isWgslTexture } from '../data/texture.ts';

const { NodeTypeCatalog: NODE } = tinyest;

const parenthesizedOps = [
  '==',
  '!=',
  '===',
  '!==',
  '<',
  '<=',
  '>',
  '>=',
  '<<',
  '>>',
  '>>>',
  '+',
  '-',
  '*',
  '/',
  '%',
  '|',
  '^',
  '&',
];

const binaryLogicalOps = ['&&', '||', '==', '!=', '===', '!==', '<', '<=', '>', '>='];
const binaryRelationalOpToStdMap: Record<string, string> = {
  '===': eq.toString(),
  '!==': ne.toString(),
  '<': lt.toString(),
  '<=': le.toString(),
  '>': gt.toString(),
  '>=': ge.toString(),
};

const bitShiftOps: string[] = ['<<', '>>', '<<=', '>>=', '>>>', '>>>='];

const OP_MAP = {
  //
  // binary
  //
  '===': '==',
  '!==': '!=',
  '>>>': '>>',
  get in(): never {
    throw new Error('The `in` operator is unsupported in TypeGPU functions.');
  },
  get instanceof(): never {
    throw new Error('The `instanceof` operator is unsupported in TypeGPU functions.');
  },
  get '|>'(): never {
    throw new Error('The `|>` operator is unsupported in TypeGPU functions.');
  },
  //
  // logical
  //
  get '??'(): never {
    throw new Error('The `??` operator is unsupported in TypeGPU functions.');
  },
  //
  // assignment
  //
  '>>>=': '>>=',
  get '**='(): never {
    throw new Error('The `**=` operator is unsupported in TypeGPU functions.');
  },
  get '??='(): never {
    throw new Error('The `??=` operator is unsupported in TypeGPU functions.');
  },
  get '&&='(): never {
    throw new Error('The `&&=` operator is unsupported in TypeGPU functions.');
  },
  get '||='(): never {
    throw new Error('The `||=` operator is unsupported in TypeGPU functions.');
  },
} as Record<string, string>;

type Operator =
  | tinyest.BinaryOperator
  | tinyest.AssignmentOperator
  | tinyest.LogicalOperator
  | tinyest.UnaryOperator;

function operatorToType<
  TL extends wgsl.BaseData | UnknownData,
  TR extends wgsl.BaseData | UnknownData,
>(lhs: TL, op: Operator, rhs?: TR): TL | TR | wgsl.Bool {
  if (!rhs) {
    if (op === '!') {
      return bool;
    }

    return lhs;
  }

  if (binaryLogicalOps.includes(op)) {
    return bool;
  }

  if (op === '=') {
    return rhs;
  }

  return lhs;
}

const unaryOpCodeToCodegen = {
  '-': neg[$gpuCallable].bind(neg),
  void: () => snip(undefined, wgsl.Void, 'constant', false),
  '!': (ctx: ResolutionCtx, [argExpr]: Snippet[]) => {
    if (argExpr === undefined) {
      throw new Error('The unary operator `!` expects 1 argument, but 0 were provided.');
    }

    const knownArg = asComptime(argExpr);
    if (knownArg) {
      return snip(!knownArg.value, bool, 'constant', false);
    }

    const argStr = ctx.resolveSnippet(argExpr).value;

    if (!wgsl.isBool(argExpr.dataType)) {
      throw new WgslTypeError(
        `Unary operator ! requires boolean operand. Got '${stringifySnippet(argExpr)}' of type ${String(argExpr.dataType)}.${
          wgsl.isVecBool(argExpr.dataType)
            ? ` For component-wise negation, use 'std.${not.toString()}'.`
            : ''
        }`,
      );
    }

    return snip(`!(${argStr})`, bool, 'runtime', argExpr.possibleSideEffects);
  },
} satisfies Partial<Record<tinyest.UnaryOperator, (...args: never[]) => unknown>>;

const binaryOpCodeToCodegen = {
  '+': add[$gpuCallable].bind(add),
  '-': sub[$gpuCallable].bind(sub),
  '*': mul[$gpuCallable].bind(mul),
  '/': div[$gpuCallable].bind(div),
  '**': powOperator[$gpuCallable].bind(powOperator),
} satisfies Partial<Record<tinyest.BinaryOperator, (...args: never[]) => unknown>>;

const usageToVarTemplateMap: Record<VariableScope | BindableBufferUsage | 'immediate', string> = {
  private: 'private',
  workgroup: 'workgroup',
  uniform: 'uniform',
  mutable: 'storage, read_write',
  readonly: 'storage, read',
  immediate: 'immediate',
};

/**
 * The block depth that we can expect when generating code in the function scope, not in any nested blocks.
 */
const functionInitialBlockDepth = 2;

// Prefixed with '#' so internal temp bindings cannot collide with user identifiers.
const destructuringTemp = '#destructured';

// Used for switch case.
const switchDefault = snip('default', UnknownData, 'constant');

function schemaWrappingSuggestion(declaration: string, rhs: string, value: unknown): string {
  if (value === null || value === undefined || typeof value === 'string') {
    return '';
  }

  return `
-----
- Try using or defining a schema that matches your desired value the most, and wrap the value with it: '${declaration} = Schema(${rhs})'
-----`;
}

/**
 * Textures and samplers live in the 'handle' address space, and can only be referenced
 * by their global identifier (or a function parameter), not stored in local variables.
 */
function isHandleData(dataType: unknown): boolean {
  return (
    isWgslTexture(dataType) ||
    isWgslStorageTexture(dataType) ||
    isWgslExternalTexture(dataType) ||
    isWgslSampler(dataType) ||
    isWgslComparisonSampler(dataType)
  );
}

export class WgslGenerator implements ShaderGenerator {
  #ctx: ResolutionCtx | undefined = undefined;
  // used to detect `continue` and `break` nodes in loop body, as well as label
  // unrolled blocks with comments
  #unrollingChain: number[] = [];

  // prototype properties
  declare languageKey: string;

  static {
    WgslGenerator.prototype.languageKey = 'wgsl';
  }

  public initGenerator(ctx: ResolutionCtx) {
    if (this.#ctx !== undefined) {
      throw new Error(
        `Cannot initialize shader generators twice. Create one generator per resolution.`,
      );
    }
    this.#ctx = ctx;
  }

  protected get ctx(): ResolutionCtx {
    if (!this.#ctx) {
      throw new Error(
        'WGSL Generator has not yet been initialized. Please call initialize(ctx) before using the generator.',
      );
    }
    return this.#ctx;
  }

  protected _block(
    [_, statementNodes]: tinyest.Block,
    allowInlining: boolean,
    externalMap?: ExternalMap,
    omittedParams?: readonly OmittedParam[],
  ): ResolvedStatement {
    this.ctx.pushBlockScope();

    try {
      if (externalMap) {
        const externals = Object.fromEntries(
          Object.entries(externalMap).map(([id, value]) => [id, coerceToSnippet(value)]),
        );
        this.ctx.setBlockExternals(externals);
      }

      let body = '';
      /**
       * True if any of the statements in the block define variables that would
       * be scoped to the currently generated block. If not, we can safely inline it.
       */
      let definesInNearestScope = false;
      let endsWithControlFlow: ResolvedStatement['endsWithControlFlow'];
      this.ctx.indent();
      for (const statement of this._omittedParams(omittedParams ?? [])) {
        if (statement.code.length > 0) {
          body += `${statement.code}\n`;
        }
        definesInNearestScope ||= statement.definesInNearestScope ?? false;
      }
      for (const statementNode of statementNodes) {
        const statement = this._statement(statementNode);
        if (statement.code.length > 0) {
          body += `${statement.code}\n`;
        }
        definesInNearestScope ||= statement.definesInNearestScope ?? false;
        if (statement.endsWithControlFlow !== undefined) {
          endsWithControlFlow = statement.endsWithControlFlow;
          break;
        }
      }
      this.ctx.dedent();

      const willInline = allowInlining && !definesInNearestScope;

      // Omitting the 'return;' at the end of the statement list if
      // the 'return;' would be placed in the function body outside
      // of any nested block.
      if (this.ctx.blockDepth === functionInitialBlockDepth) {
        body = body.replace(/[ ]*return\s*;\s*$/u, '');
      }

      if (body === '') {
        return { code: '', endsWithControlFlow, definesInNearestScope: false };
      }

      if (willInline) {
        return {
          code: this.ctx.getDedented(body.trim()),
          endsWithControlFlow,
          definesInNearestScope,
        };
      }

      return {
        code: `{\n${body}${this.ctx.pre}}`,
        endsWithControlFlow,
        // all defines will be scoped to the newly generated block
        definesInNearestScope: false,
      };
    } finally {
      this.ctx.popBlockScope();
    }
  }

  /**
   * Makes parameters omitted at the call site available in the function body.
   * Default values are declared at the top of the function body, just like local
   * variables would be, while parameters without a default are comptime-known `undefined`.
   */
  protected _omittedParams(omittedParams: readonly OmittedParam[]): ResolvedStatement[] {
    return omittedParams.map(({ name, default: expression }) => {
      const snippet = expression === undefined ? undefined : this._expression(expression);

      // No default value, or an explicit `= undefined`
      if (expression === undefined || snippet === undefined || isUndefinedSnippet(snippet)) {
        this.ctx.defineVariable(name, snip(undefined, wgsl.Void, 'constant', false));
        return { code: '', definesInNearestScope: false };
      }

      if (snippet.dataType === UnknownData || wgsl.isVoid(snippet.dataType)) {
        const exprStr = stringifyNode(expression);
        throw new WgslTypeError(
          `Default value '${exprStr}' of parameter '${name}' is invalid, cannot determine WGSL type of '${exprStr}'${schemaWrappingSuggestion(name, exprStr, snippet.value)}`,
        );
      }

      // Bound with the same origin as an argument passed at the call site, so that the
      // parameter is equally immutable no matter if it was passed or omitted.
      return this._constDeclaration(name, expression, snippet, /* origin */ 'argument');
    });
  }

  protected _blockStatement(block: tinyest.Block, externalMap?: ExternalMap): ResolvedStatement {
    const { code, ...properties } = this._block(block, /* allowInlining */ true, externalMap);

    if (code === '') {
      return { ...properties, code: '' };
    }
    return { ...properties, code: `${this.ctx.pre}${code}` };
  }

  public refVariable(id: string, dataType: wgsl.StorableData): string {
    const varName = this.ctx.makeUniqueIdentifier(id, 'block');
    const ptrType = ptrFn(dataType);
    const snippet = snip(
      new RefOperator(snip(varName, dataType, 'function', false), ptrType),
      ptrType,
      'function',
      false,
    );
    this.ctx.defineVariable(id, snippet);
    return varName;
  }

  /**
   * Creates a variable declaration string.
   * `keyword` may be a placeholder filled in later.
   */
  protected _emitVarDecl(
    keyword: 'var' | 'let' | 'const' | `#VAR_${number}#`,
    name: string,
    _dataType: wgsl.BaseData,
    rhsStr: string,
  ): string {
    return `${this.ctx.pre}${keyword} ${name} = ${rhsStr};`;
  }

  protected _identifier(id: string): Snippet {
    if (!id) {
      throw new Error('Cannot resolve an empty identifier');
    }
    const res = this.ctx.getById(id);

    if (!res) {
      throw new Error(`Identifier ${id} not found`);
    }

    return res;
  }

  protected _emitSwitchStatement(
    discriminantExpr: Snippet,
    groupedCaseExprs: [tests: Snippet[], consequent: ResolvedStatement[]][],
  ): string {
    const cases = groupedCaseExprs.map(([tests, consequent]) => {
      // It is legal to generate a break at the end of a consequent, but there is no need to.
      // Also, removing this lets us simplify more pruned switch statements to blocks.
      const last = consequent.at(-1);
      if (last && /^\s*break\s*;\s*$/.test(last.code) && last.endsWithControlFlow === 'break') {
        consequent.pop();
      }

      const resolvedConsequent = consequent.map((s) => s.code).join('\n');
      return { tests, resolvedConsequent };
    });

    if (cases.flatMap(({ tests }) => tests).every((test) => test !== switchDefault)) {
      // default clause is required in WGSL
      cases.push({ tests: [switchDefault], resolvedConsequent: '' });
    }

    // If the switch was pruned, and it has no breaks, we can simplify it to a block.
    const onlyCase = cases.length === 1 ? cases.at(0) : undefined;
    if (
      asComptime(discriminantExpr) !== undefined &&
      onlyCase &&
      onlyCase.tests.length === 1 &&
      onlyCase.tests.at(0) === switchDefault
    ) {
      const { resolvedConsequent } = onlyCase;
      if (!/\bbreak\b/.test(resolvedConsequent)) {
        return `${this.ctx.pre}{\n${this.ctx.getDedented(resolvedConsequent)}\n${this.ctx.pre}}`;
      }
    }

    this.ctx.indent();
    const resolvedCases = cases.map(({ tests, resolvedConsequent }) => {
      const resolvedTests: string = tests
        .map((test) => (test.value === 'default' ? 'default' : this.ctx.resolveSnippet(test).value))
        .join(', ');

      return `${this.ctx.pre}case ${resolvedTests}: {\n${resolvedConsequent}\n${this.ctx.pre}}`;
    });
    this.ctx.dedent();
    const body = resolvedCases.join('\n');

    return stitch`${this.ctx.pre}switch ${discriminantExpr} {\n${body}\n${this.ctx.pre}}`;
  }

  /**
   * Generates a call to a logging operation, like `console.log`. Generators of
   * languages that can't log can override it.
   */
  protected _generateLog(op: AnyFn, args: readonly Snippet[]): Snippet {
    return this.ctx.generateLog(op, args);
  }

  protected _callShellless(callee: AnyFn, args: readonly Snippet[]): ResolvedSnippet | undefined {
    const isGeneric = isGenericFn(callee);
    const slotPairs = isGeneric ? (callee[$providing]?.pairs ?? []) : [];
    const callback = isGeneric ? callee[$internal].inner : callee;

    const shelllessCall = this.ctx.withRenamed(callback, getName(callee), () =>
      this.ctx.withSlots(slotPairs, (): ResolvedSnippet | undefined => {
        const shellless = this.ctx.shelllessRepo.get(callback, args);
        if (!shellless) {
          return undefined;
        }

        const converted = args.flatMap((s, idx) => {
          const argType = shellless.argTypes[idx];
          if (argType === undefined || wgsl.isVoid(argType)) {
            // Omitted, the parameter's default value is used instead
            return [];
          }
          return [tryConvertSnippet(this.ctx, s, argType, /* verbose */ false)];
        });

        return this.ctx.withResetIndentLevel(() => {
          const snippet = this.ctx.resolve(shellless);
          return snip(
            stitch`${snippet.value}(${converted})`,
            snippet.dataType,
            /* origin */ 'runtime',
          );
        });
      }),
    );

    return shelllessCall;
  }

  /**
   * A wrapper for `_expression` that updates `ctx.expectedType` while generating.
   * The result is NOT converted to the expected type.
   */
  protected _expressionWithTypeSuggestion(
    expression: tinyest.Expression,
    expectedType: wgsl.BaseData | wgsl.BaseData[],
  ) {
    const prevExpectedType = this.ctx.expectedType;
    this.ctx.expectedType = expectedType;

    try {
      return this._expression(expression);
    } finally {
      this.ctx.expectedType = prevExpectedType;
    }
  }

  /**
   * Like `_expressionWithTypeSuggestion`, but also tries to convert the result
   * when it does not match the expected type.
   */
  protected _expressionWithTypeConversion(
    expression: tinyest.Expression,
    expectedType: wgsl.BaseData | wgsl.BaseData[],
  ) {
    const result = this._expressionWithTypeSuggestion(expression, expectedType);
    if (expectedType instanceof AutoStruct) {
      // We provide a certain AutoStruct object to later
      // investigate what props were accessed. No need to
      // convert the result.
      return result;
    }
    return setSourceNode(tryConvertSnippet(this.ctx, result, expectedType), expression);
  }

  /**
   * @param calleeSnippet The snippet the callee was produced from, used for more descriptive errors.
   */
  public call(_callee: AnyFn, args: readonly Snippet[], calleeSnippet?: Snippet): Snippet {
    const callee = mathToStd.get(_callee) ?? _callee;

    if (supportedLogOps().includes(callee)) {
      return this._generateLog(callee, args);
    }

    if (callee === constant) {
      throw new Error(
        'Constants cannot be defined within TypeGPU function scope. To address this, move the constant definition outside the function scope.',
      );
    }

    if (isInfixDispatch(callee)) {
      if (!args[0]) {
        throw new WgslTypeError(
          `An infix operator '${getName(callee.operator)}' was called without any arguments`,
        );
      }
      const lhs = coerceToSnippet(callee.lhs);
      const rhs = args[0];
      return callee.operator[$gpuCallable](this.ctx, [lhs, rhs]);
    }

    if (isGPUCallable(callee)) {
      const strictSignature = callee[$gpuCallableStrictSignature];

      let convertedArguments: readonly Snippet[];
      if (strictSignature) {
        // The function's signature does not depend on the context, so it can be used to
        // give a hint to the argument expressions that a specific type is expected.
        convertedArguments = args.map((arg, i) => {
          const argType = strictSignature.argTypes[i];
          if (!argType) {
            return arg;
          }
          const converted = tryConvertSnippet(this.ctx, arg, argType);
          const sourceNode = getSourceNode(arg);
          return sourceNode !== undefined ? setSourceNode(converted, sourceNode) : converted;
        });
      } else {
        convertedArguments = args;
      }

      try {
        return callee[$gpuCallable](this.ctx, convertedArguments);
      } catch (err) {
        if (err instanceof ResolutionError) {
          throw err;
        }

        throw new ResolutionError(err, [
          {
            toString: () => `fn:${getName(callee)}`,
          },
        ]);
      }
    }

    if (!isMarkedInternal(callee) || isGenericFn(callee)) {
      const result = this._callShellless(callee, args);

      if (result) {
        return result;
      }
    }

    // try to throw a descriptive error
    const maybeMathMethod = Object.getOwnPropertyNames(Math).find(
      (prop) => Math[prop as keyof typeof Math] === callee,
    );
    if (maybeMathMethod) {
      throw new Error(
        `Unsupported Math functionality 'Math.${maybeMathMethod}()'. Use an std alternative, or implement the function manually.`,
      );
    }

    const maybeConsoleMethod = Object.getOwnPropertyNames(console).find(
      (prop) => console[prop as keyof typeof console] === callee,
    );
    if (maybeConsoleMethod) {
      throw new Error(`Unsupported console functionality 'console.${maybeConsoleMethod}()'.`);
    }

    throw new Error(
      `Function '${
        getName(callee) ?? (calleeSnippet ? stringifySnippet(calleeSnippet) : String(callee))
      }' is not marked with the 'use gpu' directive and cannot be used in a shader`,
    );
  }

  protected _expression(expression: tinyest.Expression): Snippet {
    // Remembering which JS expression produced the snippet, for more descriptive errors
    return setSourceNode(this._expressionImpl(expression), expression);
  }

  private _expressionImpl(expression: tinyest.Expression): Snippet {
    if (isId(expression)) {
      return this._identifier(tinyest.unwrapId(expression));
    }

    if (isBool(expression)) {
      return snip(extractBool(expression), bool, /* origin */ 'constant', false);
    }

    if (expression[0] === NODE.logicalExpr) {
      const [_, lhs, op, rhs] = expression;
      const lhsExpr = this._expression(lhs);

      // Short Circuit Evaluation
      const knownLhs = asComptime(lhsExpr);
      if (knownLhs) {
        const castToBool = wgsl.isBool(this.ctx.expectedType);
        const evalRhs = op === '&&' ? knownLhs.value : !knownLhs.value;

        if (!evalRhs) {
          return castToBool
            ? snip(op === '||', bool, 'constant', false)
            : coerceToSnippet(knownLhs.value);
        }

        const rhsExpr = this._expression(rhs);
        const knownRhs = asComptime(rhsExpr);

        if (knownRhs) {
          const rhsSnippet = coerceToSnippet(knownRhs.value);
          return castToBool ? tryConvertSnippet(this.ctx, rhsSnippet, bool, false) : rhsSnippet;
        }

        if (rhsExpr.dataType === UnknownData) {
          throw new WgslTypeError(
            `Right-hand side '${stringifySnippet(rhsExpr)}' of '${op}' is of unknown type.`,
          );
        }

        // we can skip lhs
        return castToBool ? tryConvertSnippet(this.ctx, rhsExpr, bool, false) : rhsExpr;
      }

      const rhsExpr = this._expression(rhs);

      // they are not known at comptime
      if (lhsExpr.dataType === UnknownData) {
        throw new WgslTypeError(
          `Left-hand side '${stringifySnippet(lhsExpr)}' of '${op}' is of unknown type.`,
        );
      }

      if (!asComptime(rhsExpr) && rhsExpr.dataType === UnknownData) {
        throw new WgslTypeError(
          `Right-hand side '${stringifySnippet(rhsExpr)}' of '${op}' is of unknown type.`,
        );
      }

      if (!wgsl.isBool(lhsExpr.dataType) || !wgsl.isBool(rhsExpr.dataType)) {
        throw new WgslTypeError(
          `Logical expression '${stringifyNode(expression)}' requires boolean operands. Got '${String(lhsExpr.dataType)}' and '${String(rhsExpr.dataType)}'.`,
        );
      }

      const lhsStr = this.ctx.resolveSnippet(lhsExpr).value;
      const rhsStr = this.ctx.resolveSnippet(rhsExpr).value;

      // hardcoded parentheses - operators not present in `parenthesizedOps`
      return snip(
        `(${lhsStr} ${op} ${rhsStr})`,
        bool,
        'runtime',
        lhsExpr.possibleSideEffects || rhsExpr.possibleSideEffects,
      );
    }

    if (expression[0] === NODE.binaryExpr) {
      return this._binaryOrAssignmentExpression(expression);
    }

    if (expression[0] === NODE.assignmentExpr) {
      throw new Error(
        `'${stringifyNode(expression)}' is invalid because assignment is only allowed as a standalone statement.`,
      );
    }

    if (expression[0] === NODE.postUpdate) {
      throw new Error(
        `'${stringifyNode(expression)}' is invalid because update is only allowed as a statement.`,
      );
    }

    if (expression[0] === NODE.unaryExpr) {
      // Unary Expression
      const [_, op, arg] = expression;
      const argExpr = this._expression(arg);

      const codegen = unaryOpCodeToCodegen[op as keyof typeof unaryOpCodeToCodegen];
      if (codegen) {
        return codegen(this.ctx, [argExpr]);
      }

      const argStr = this.ctx.resolveSnippet(argExpr).value;

      const type = operatorToType(argExpr.dataType, op);
      // Result of an operation, so not a reference to anything
      return snip(`${op}${argStr}`, type, /* origin */ 'runtime', argExpr.possibleSideEffects);
    }

    if (expression[0] === NODE.memberAccess) {
      // Member Access
      const [_, targetNode, propertyNode] = expression;
      const target = this._expression(targetNode);
      const property = tinyest.unwrapId(propertyNode);

      const accessed = accessProp(target, property);
      if (!accessed) {
        throw new Error(`Property '${property}' not found on '${stringifyNode(targetNode)}'`);
      }
      return accessed;
    }

    if (expression[0] === NODE.indexAccess) {
      // Index Access
      const [_, targetNode, propertyNode] = expression;
      const target = this._expression(targetNode);
      const inProperty = this._expression(propertyNode);
      const property =
        convertToCommonType(this.ctx, [inProperty], [u32, i32], /* verbose */ false)?.[0] ??
        inProperty;

      const accessed = accessIndex(target, property);
      if (!accessed) {
        throw new Error(
          `Index access '${stringifyNode(expression)}' is invalid. If the value is an array, to address this, consider one of the following approaches: (1) declare the array using 'tgpu.const', (2) store the array in a buffer, or (3) define the array within the GPU function scope.`,
        );
      }

      return accessed;
    }

    if (expression[0] === NODE.numericLiteral) {
      // Numeric Literal
      const type =
        typeof expression[1] === 'string'
          ? numericLiteralToSnippet(parseNumericString(expression[1]))
          : numericLiteralToSnippet(expression[1]);
      invariant(type, () => `Expected ${stringifyNode(expression)} to be valid numeric literal`);
      return type;
    }

    if (expression[0] === NODE.call) {
      // Function Call
      const [_, calleeNode, argNodes] = expression;
      const _callee = this._expression(calleeNode);
      const callee = mathToStd.get(_callee.value as AnyFn) ?? (_callee.value as AnyFn);

      if ((callee === _ref || callee === unroll) && argNodes[0]) {
        this.tryMarkModified(argNodes[0]);
      }

      let args: readonly Snippet[];

      if (isGPUCallable(callee) && callee[$gpuCallableStrictSignature]) {
        const strictSignature = callee[$gpuCallableStrictSignature];

        // The function's signature does not depend on the context, so it can be used to
        // give a hint to the argument expressions that a specific type is expected.
        args = argNodes.map((arg, i) => {
          const argType = strictSignature.argTypes[i];
          if (!argType) {
            const length = strictSignature.argTypes.length;
            throw new WgslTypeError(
              `Call '${stringifyNode(expression)}' is invalid, the function expected at most ${length} argument${length === 1 ? '' : 's'}`,
            );
          }
          // It's only a suggestion, the conversion happens later on
          return this._expressionWithTypeSuggestion(arg, argType);
        });
      } else {
        args = argNodes.map((arg) => this._expression(arg));
      }

      return this.call(callee, args, _callee);
    }

    if (expression[0] === NODE.objectExpr) {
      // Normalize to `objectProperty[]`
      const properties = Array.isArray(expression[1])
        ? expression[1]
        : Object.entries(expression[1]).map(
            ([key, value]) => [key, value, false] satisfies tinyest.ObjectProperty,
          );

      const seenKeys = new Map<string, tinyest.ObjectProperty>();
      const resolveUniqueKey = (prop: tinyest.ObjectProperty): string => {
        const key = this._resolveObjectPropertyKey(prop);
        const dupProp = seenKeys.get(key);
        if (dupProp) {
          throw new WgslTypeError(
            `Duplicate object property key found: '${stringifyObjectProperty(dupProp)}' and '${stringifyObjectProperty(prop)}'.`,
          );
        }
        seenKeys.set(key, prop);
        return key;
      };

      const structType = this.ctx.expectedType;

      if (structType instanceof AutoStruct) {
        const keySnippetPairs = properties.map((prop) => {
          const key = resolveUniqueKey(prop);
          const value = prop[1];

          let accessed = structType.accessProp(key);
          let expr: Snippet;
          if (accessed) {
            // Generating the expression expecting a specific type
            expr = this._expressionWithTypeConversion(value, accessed.type);
          } else {
            // Generating the expression and inferring the type instead
            expr = this._expression(value);
            if (expr.dataType === UnknownData) {
              throw new WgslTypeError(
                `Value '${stringifySnippet(expr)}' of property '${key}' in object literal is of unknown type.`,
              );
            }
            // Taking care of abstract numerics and implicit pointers
            accessed = structType.provideProp(key, unptr(concretize(expr.dataType)));
          }
          return [accessed.prop, expr];
        });

        const entries = Object.fromEntries(keySnippetPairs);
        const completeStruct = structType.completeStruct;
        const convertedSnippets = convertStructValues(this.ctx, completeStruct, entries);

        return snip(
          stitch`${this.ctx.resolve(structType).value}(${convertedSnippets})`,
          completeStruct,
          /* origin */ 'runtime',
        );
      }

      if (wgsl.isWgslStruct(structType)) {
        const entries: Record<string, Snippet> = {};
        const keysWithSideEffectsInSourceOrder: string[] = [];

        for (const prop of properties) {
          const key = resolveUniqueKey(prop);
          const value = prop[1];
          const propType = structType.propTypes[key];

          if (propType === undefined) {
            // Evaluate every field even if it gets stripped by the struct schema
            const expr = this._expression(value);
            if (DEV && expr.possibleSideEffects) {
              logger.warn(
                'suspicious',
                `\
Object property '${stringifyObjectProperty(prop)}' in '${stringifyNode(expression)}' does not exist on type '${String(structType)}'.
The generated shader will omit it, so its runtime side effects will not occur.`,
              );
            }
            continue;
          }

          const expr = this._expressionWithTypeConversion(value, propType);
          entries[key] = expr;

          if (expr.possibleSideEffects) {
            keysWithSideEffectsInSourceOrder.push(key);
          }
        }

        for (const key of Object.keys(structType.propTypes)) {
          if (entries[key] === undefined) {
            throw new WgslTypeError(
              `Missing property ${key} in object literal for struct ${structType}`,
            );
          }
        }

        const keysWithSideEffectsInSchemaOrder = Object.keys(structType.propTypes).filter(
          (key) => (entries[key] as Snippet).possibleSideEffects,
        );
        const changesSideEffectsOrder = keysWithSideEffectsInSourceOrder.some(
          (key, index) => key !== keysWithSideEffectsInSchemaOrder[index],
        );
        if (DEV && changesSideEffectsOrder) {
          logger.warn(
            'suspicious',
            `\
Properties with possible side effects in '${stringifyNode(expression)}' do not match '${String(structType)}' declaration order:

  Source order:           [${keysWithSideEffectsInSourceOrder.join(', ')}]
  Declaration order:      [${keysWithSideEffectsInSchemaOrder.join(', ')}]

The generated shader will evaluate them in declaration order.`,
          );
        }

        const convertedSnippets = convertStructValues(this.ctx, structType, entries);

        return snip(
          stitch`${this.ctx.resolve(structType).value}(${convertedSnippets})`,
          structType,
          /* origin */ 'runtime',
          convertedSnippets.some((s) => s.possibleSideEffects),
        );
      }

      throw new WgslTypeError(
        `No target type could be inferred for object '${stringifyNode(expression)}', please wrap the object in the corresponding schema.`,
      );
    }

    if (expression[0] === NODE.arrayExpr) {
      const [_, valueNodes] = expression;
      // Array Expression
      const arrType = this.ctx.expectedType;
      let elemType: wgsl.BaseData;
      let values: Snippet[];

      if (wgsl.isWgslArray(arrType)) {
        elemType = arrType.elementType;
        // The array is typed, so its elements should be as well.
        values = valueNodes.map((value) => this._expressionWithTypeConversion(value, elemType));
        // Since it's an expected type, we enforce the length
        if (values.length !== arrType.elementCount) {
          throw new WgslTypeError(
            `Cannot create value of type '${arrType}' from an array of length: ${values.length}`,
          );
        }
      } else {
        // The array is not typed, so we try to guess the types.
        const valuesSnippets = valueNodes.map((value) => this._expression(value));

        if (valuesSnippets.length === 0) {
          throw new WgslTypeError('Cannot infer the type of an empty array literal.');
        }

        const converted = convertToCommonType(this.ctx, valuesSnippets);
        if (!converted) {
          throw new WgslTypeError(
            `Values '${stringifyNode(expression)}' cannot be automatically converted to a common type. Consider wrapping the array in an appropriate schema`,
          );
        }

        values = converted;
        elemType = concretize(values[0]?.dataType as wgsl.AnyWgslData);
      }

      const arrayType = arrayOf(elemType as wgsl.AnyWgslData, values.length);

      const allConstant = values.every((value) => value.origin === 'constant');

      return snip(
        new ArrayExpression(arrayType, values),
        arrayType,
        /* origin */ allConstant ? 'constant' : 'runtime',
        values.some((v) => v.possibleSideEffects),
      );
    }

    if (expression[0] === NODE.conditionalExpr) {
      // ternary operator
      const [_, testNode, consequentNode, alternativeNode] = expression;
      const test = this._expression(testNode);

      const knownTest = asComptime(test);
      if (knownTest) {
        return knownTest.value
          ? this._expression(consequentNode)
          : this._expression(alternativeNode);
      } else {
        const convertedTest = tryConvertSnippet(this.ctx, test, bool, false);
        const consequent = this._expression(consequentNode);
        const alternative = this._expression(alternativeNode);
        const [con, alt] =
          convertToCommonType(this.ctx, [consequent, alternative], validSelectBranchTypes) ?? [];

        if (
          !con ||
          !alt ||
          consequent.possibleSideEffects ||
          alternative.possibleSideEffects ||
          (isStoredInMemory(consequent) && !wgsl.isNaturallyEphemeral(consequent.dataType)) ||
          (isStoredInMemory(alternative) && !wgsl.isNaturallyEphemeral(alternative.dataType))
        ) {
          throw new Error(
            `Ternary operator '${stringifyNode(expression)}' is invalid. For more complex branching, please use 'std.select' or if/else statements.`,
          );
        }

        return snip(
          stitch`select(${alt}, ${con}, ${convertedTest})`,
          con.dataType,
          'runtime',
          // this select has side-effects only if the condition has side-effects
          test.possibleSideEffects,
        );
      }
    }

    if (expression[0] === NODE.stringLiteral) {
      return snip(expression[1], UnknownData, /* origin */ 'constant', false);
    }

    if (expression[0] === NODE.templateLiteral) {
      const [_, quasis, expressions] = expression;
      const expressionsSnippets = expressions.map((expr) => this._expression(expr));
      const allConstant = expressionsSnippets.every((value) => value.origin === 'constant');

      const quasisSnippets = quasis.map((quasi) =>
        snip(quasi, UnknownData, /* origin */ 'constant', false),
      );

      const values = quasisSnippets.flatMap((quasi, i) => {
        const expr = expressionsSnippets[i];
        if (expr) {
          return [quasi, expr];
        }
        return [quasi];
      });

      return snip(
        new TemplateLiteralExpression(values),
        UnknownData,
        /* origin */ allConstant ? 'constant' : 'runtime',
        values.some((v) => v.possibleSideEffects),
      );
    }

    if (expression[0] === NODE.preUpdate) {
      throw new Error('Cannot use pre-updates in TypeGPU functions.');
    }

    if (expression[0] === NODE.nullLiteral) {
      return snip(null, UnknownData, 'constant', false);
    }

    assertExhaustive(expression);
  }

  public declareGlobalConst(options: ConstantDefinitionOptions): ResolvedSnippet {
    const resolvedDataType = this.ctx.resolve(options.dataType).value;
    const resolvedValue = this.ctx.resolveSnippet(options.init).value;

    this.ctx.addDeclaration(
      `const ${options.id}: ${resolvedDataType} = ${resolvedValue};`,
      options.id,
    );

    return snip(options.id, options.dataType, 'constant-immutable-def');
  }

  public declareGlobalVar(options: VariableDefinitionOptions): ResolvedSnippet {
    const inner = undecorate(options.dataType);
    if (isWgslBuffer(inner)) {
      assertBufferScope(inner, options.scope);
    }

    let pre = '';

    if (options.group !== undefined) {
      pre += `@group(${options.group}) `;
    }

    if (options.binding !== undefined) {
      pre += `@binding(${options.binding}) `;
    }

    if (options.scope in usageToVarTemplateMap) {
      pre += `var<${usageToVarTemplateMap[options.scope as keyof typeof usageToVarTemplateMap]}> `;
    } else {
      pre += `var `;
    }

    pre += `${options.id}: ${this.ctx.resolve(options.dataType).value}`;

    this.ctx.addDeclaration(
      options.init ? `${pre} = ${this.ctx.resolveSnippet(options.init).value};` : `${pre};`,
      options.id,
    );

    return snip(options.id, options.dataType, options.scope);
  }

  public declareFunction(options: FunctionDeclarationOptions): void {
    this.ctx.addDeclaration(options.code, options.id);
  }

  public functionDefinition(options: FunctionDefinitionOptions): string {
    // Function body
    invariant(
      this.ctx.blockDepth === functionInitialBlockDepth - 1,
      `Expecting exactly ${functionInitialBlockDepth - 1} block(s) before going into the first function block scope`,
    );
    let body = this._block(
      options.body,
      /* allowInlining */ false,
      /* externalMap */ undefined,
      options.omittedParams,
    );
    const scope = this.ctx.topFunctionScope;
    invariant(scope, 'Expected function scope to be present');
    if (scope.placeholderForVariable.size > 0) {
      const keywordForPlaceholder = new Map<string, string>();
      for (const [variable, placeholder] of scope.placeholderForVariable) {
        keywordForPlaceholder.set(
          placeholder,
          scope.modifiedVariables.has(variable) ? 'var' : 'let',
        );
      }
      body.code = body.code.replace(
        /#VAR_\d+#/g,
        (match) => keywordForPlaceholder.get(match) ?? '#ERR',
      );
    }

    // Only after generating the body can we determine the return type
    const returnType = options.determineReturnType();

    const argList = options.args
      // Stripping out unused arguments in entry functions
      .filter((arg) => arg.used || options.functionType === 'normal')
      .map((arg) => {
        return `${getAttributesString(arg.decoratedType)}${arg.name}: ${this.ctx.resolve(arg.decoratedType).value}`;
      })
      .join(', ');

    const head =
      returnType.type !== 'void'
        ? `(${argList}) -> ${getAttributesString(returnType)}${this.ctx.resolve(returnType).value} `
        : `(${argList}) `;

    let attributes = '';
    if (options.functionType === 'compute') {
      if (!options.workgroupSize) {
        throw new Error('Compute shaders must have a workgroup size');
      }
      attributes = `@compute @workgroup_size(${options.workgroupSize.join(', ')}) `;
    } else if (options.functionType === 'vertex') {
      attributes = `@vertex `;
    } else if (options.functionType === 'fragment') {
      attributes = `@fragment `;
    }

    return `${attributes}fn ${options.name}${head}${body.code || '{}'}`;
  }

  /**
   * Generates a WGSL type string for the given data type, and adds necessary
   * definitions to the shader preamble. This shouldn't be called directly, only
   * through `ctx.resolve` to properly cache the result.
   */
  public emitTypeAnnotation(data: wgsl.BaseData): string {
    return resolveData(this.ctx, data as AnyData);
  }

  public typeInstantiation(schema: wgsl.BaseData, args: readonly Snippet[]): ResolvedSnippet {
    if (args.length === 1 && args[0]?.dataType === schema) {
      // Already of the desired type, e.g. `bool(false)` or `vec3f(vec3f(1, 2, 3))`
      // We can make this snippet ephemeral, as we know it will be deep copied in JS
      return snip(
        stitch`${args[0]}`,
        schema,
        fallthroughCopyOrigin(args[0].origin),
        args[0].possibleSideEffects,
      );
    }

    return snip(
      stitch`${this.ctx.resolve(schema).value}(${args})`,
      schema,
      args.every((arg) => arg.origin === 'constant') ? 'constant' : 'runtime',
      args.some((s) => s.possibleSideEffects),
    );
  }

  public numericLiteral(value: number, schema: wgsl.BaseData): ResolvedSnippet {
    if (!Number.isFinite(value)) {
      throw new Error(
        `Value '${value}' (${schema.type}) cannot be resolved due to WGSL's Finite Math Assumption (see: https://www.w3.org/TR/WGSL/#finite-math-assumption). This value might be a result of a comptime-evaluated operation.`,
      );
    }

    if (schema.type === 'abstractInt') {
      return snip(`${value}`, schema, /* origin */ 'constant', false);
    }
    if (schema.type === 'u32') {
      return snip(`${value}u`, schema, /* origin */ 'constant', false);
    }
    if (schema.type === 'i32') {
      if (value === -(2 ** 31)) {
        return snip(`i32(${value})`, schema, /* origin */ 'constant', false);
      }
      return snip(`${value}i`, schema, /* origin */ 'constant', false);
    }

    const exp = value.toExponential();
    const decimal =
      schema.type === 'abstractFloat' && Number.isInteger(value) ? `${value}.` : `${value}`;

    // Just picking the shorter one
    const base = exp.length < decimal.length ? exp : decimal;
    if (schema.type === 'f32') {
      return snip(`${base}f`, schema, /* origin */ 'constant', false);
    }
    if (schema.type === 'f16') {
      return snip(`${base}h`, schema, /* origin */ 'constant', false);
    }
    return snip(base, schema, /* origin */ 'constant', false);
  }

  public emitCall(
    name: string,
    templateParams: readonly Snippet[],
    args: readonly Snippet[],
  ): string {
    const resolvedTemplateParams = templateParams
      .map((arg) => this.ctx.resolveSnippet(arg).value)
      .join(', ');
    const resolvedArgs = args.map((arg) => this.ctx.resolveSnippet(arg).value).join(', ');

    if (resolvedTemplateParams.length > 0) {
      return `${name}<${resolvedTemplateParams}>(${resolvedArgs})`;
    }
    return `${name}(${resolvedArgs})`;
  }

  protected _binaryOrAssignmentExpression(
    expression: tinyest.BinaryExpression | tinyest.AssignmentExpression,
  ): Snippet {
    const [exprType, lhs, op, rhs] = expression;
    const lhsExpr = this._expression(lhs);
    const rhsExpr = this._expression(rhs);

    if (rhsExpr.value instanceof RefOperator) {
      throw new WgslTypeError(
        `Cannot assign a ref to an existing variable '${stringifyNode(lhs)}', define a new variable instead.`,
      );
    }

    if (op === '==') {
      throw new Error('Please use the === operator instead of ==');
    }

    if (op === '!=') {
      throw new Error('Please use the !== operator instead of !=');
    }

    const lhsVoid = wgsl.isVoid(lhsExpr.dataType);
    const rhsVoid = wgsl.isVoid(rhsExpr.dataType);
    if ((op === '===' || op === '!==') && (lhsVoid || rhsVoid)) {
      // Comparing against `undefined` (e.g. an omitted optional parameter) is known at comptime,
      // since values with a WGSL type are never `undefined`.
      if (lhsExpr.possibleSideEffects) {
        const lhsStr = stringifySnippet(lhsExpr);
        throw new Error(
          `Cannot compare '${lhsStr}' and '${stringifySnippet(rhsExpr)}', because it would omit '${lhsStr}' side-effects`,
        );
      }
      if (rhsExpr.possibleSideEffects) {
        const rhsStr = stringifySnippet(rhsExpr);
        throw new Error(
          `Cannot compare '${stringifySnippet(lhsExpr)}' and '${rhsStr}', because it would omit '${rhsStr}' side-effects`,
        );
      }

      return snip((lhsVoid === rhsVoid) === (op === '==='), bool, 'constant', false);
    }

    const stdBinaryRelationalOp = binaryRelationalOpToStdMap[op];
    const knownLhs = stdBinaryRelationalOp && asComptime(lhsExpr);
    const knownRhs = knownLhs && asComptime(rhsExpr);
    if (stdBinaryRelationalOp && knownLhs && knownRhs) {
      const left = knownLhs.value;
      const right = knownRhs.value;

      switch (op) {
        case '===':
          return snip(left === right, bool, 'constant', false);
        case '!==':
          return snip(left !== right, bool, 'constant', false);
      }

      if (typeof left !== 'number' || typeof right !== 'number') {
        const bothVectors = wgsl.isVec(lhsExpr.dataType) && wgsl.isVec(rhsExpr.dataType);
        throw new WgslTypeError(
          `Comparison '${stringifyNode(expression)}' requires numeric operands.${
            bothVectors ? ` For component-wise comparison, use 'std.${stdBinaryRelationalOp}'.` : ''
          }`,
        );
      }

      switch (op) {
        case '<':
          return snip(left < right, bool, 'constant', false);
        case '<=':
          return snip(left <= right, bool, 'constant', false);
        case '>':
          return snip(left > right, bool, 'constant', false);
        case '>=':
          return snip(left >= right, bool, 'constant', false);
      }
    }

    if (lhsExpr.dataType === UnknownData) {
      throw new WgslTypeError(
        `Left-hand side '${stringifySnippet(lhsExpr)}' of '${op}' is of unknown type.`,
      );
    }

    if (rhsExpr.dataType === UnknownData) {
      throw new WgslTypeError(
        `Right-hand side '${stringifySnippet(rhsExpr)}' of '${op}' is of unknown type.`,
      );
    }

    const codegen = binaryOpCodeToCodegen[op as keyof typeof binaryOpCodeToCodegen];
    if (codegen) {
      return codegen(this.ctx, [lhsExpr, rhsExpr]);
    }

    let convLhs: Snippet;
    let convRhs: Snippet;

    if (bitShiftOps.includes(op)) {
      const lhsDataType = lhsExpr.dataType;
      if (!wgsl.isInteger(lhsDataType) && !wgsl.isIntegerVec(lhsDataType)) {
        throw new WgslTypeError(
          `Expression: ${stringifyNode(expression)}\nLeft-hand side of '${op}' must be an integer or vector of integers.\nGot ${this.ctx.resolve(lhsDataType).value}.`,
        );
      }

      const lhsPrimitive = wgsl.isVec(lhsDataType) ? lhsDataType.primitive : lhsDataType;

      if (['>>>', '>>>='].includes(op) && lhsPrimitive.type !== 'u32') {
        throw new WgslTypeError(
          `Expression: ${stringifyNode(expression)}\nLeft-hand side of '${op}' must be an unsigned integer or vector of unsigned integers.\nGot ${this.ctx.resolve(lhsDataType).value}.\nUse ${op.slice(1)} instead.`,
        );
      }

      if (DEV && ['>>', '>>='].includes(op) && lhsPrimitive.type === 'u32') {
        logger.warn(
          'deprecated',
          `\nExpression: ${stringifyNode(expression)}\nUsing u32 or vecN<u32> as left-hand side of ${op} is deprecated.\nUse >${op} instead.`,
        );
      }

      // rhs must be u32 (or vecN<u32> for vector lhs) according to the WGSL spec
      let rhsTarget: wgsl.BaseData;
      if (wgsl.isVec(lhsDataType)) {
        const cc = lhsDataType.componentCount;
        rhsTarget = cc === 2 ? vec2u : cc === 3 ? vec3u : vec4u;
      } else {
        rhsTarget = u32;
      }
      convRhs = tryConvertSnippet(this.ctx, rhsExpr, rhsTarget, false);
      convLhs = lhsExpr;
    } else {
      const forcedType = exprType === NODE.assignmentExpr ? [lhsExpr.dataType] : undefined;
      [convLhs, convRhs] = convertToCommonType(this.ctx, [lhsExpr, rhsExpr], forcedType) ?? [
        lhsExpr,
        rhsExpr,
      ];
    }

    const type = operatorToType(convLhs.dataType, op, convRhs.dataType);

    if (exprType === NODE.assignmentExpr) {
      this.validateSnippetMutation(convLhs, expression);
      this.tryMarkModified(lhs);
      // Compound assignment operators are okay, e.g. +=, -=, *=, /=, ...
      if (op === '=' && isStoredInMemory(rhsExpr) && !wgsl.isNaturallyEphemeral(rhsExpr.dataType)) {
        throw new WgslTypeError(
          `'${stringifyNode(expression)}' is invalid, because references cannot be assigned.\n-----\nTry '${stringifyNode(lhs)} = ${
            this.ctx.resolve(unptr(rhsExpr.dataType)).value
          }(${stringifyNode(rhs)})' to copy the value instead.\n-----`,
        );
      }
    }

    if (stdBinaryRelationalOp) {
      const equalityCheck = ['===', '!=='].includes(op);
      const correctOperandTypes =
        (wgsl.isNumericSchema(convLhs.dataType) && wgsl.isNumericSchema(convRhs.dataType)) ||
        (equalityCheck && wgsl.isBool(convLhs.dataType) && wgsl.isBool(convRhs.dataType));

      if (!correctOperandTypes) {
        const bothVectors = wgsl.isVec(convLhs.dataType) && wgsl.isVec(convRhs.dataType);
        throw new WgslTypeError(
          `Comparison '${stringifyNode(expression)}' requires numeric${equalityCheck ? ' or boolean' : ''} operands. Got '${String(convLhs.dataType)}' and '${String(convRhs.dataType)}'.${
            bothVectors ? ` For component-wise comparison, use 'std.${stdBinaryRelationalOp}'.` : ''
          }`,
        );
      }
    }

    return snip(
      this.emitBinaryOp(convLhs, (OP_MAP[op] ?? op) as BinaryOperator, convRhs),
      type,
      // Result of an operation, so not a reference to anything
      /* origin */ 'runtime',
      exprType === NODE.assignmentExpr ||
        lhsExpr.possibleSideEffects ||
        rhsExpr.possibleSideEffects,
    );
  }

  public emitBinaryOp(lhs: Snippet, op: BinaryOperator, rhs: Snippet): string {
    const lhsStr = this.ctx.resolveSnippet(lhs).value;
    const rhsStr = this.ctx.resolveSnippet(rhs).value;
    return parenthesizedOps.includes(op)
      ? `(${lhsStr} ${op} ${rhsStr})`
      : `${lhsStr} ${op} ${rhsStr}`;
  }

  protected _return(statement: tinyest.Return): string {
    const returnNode = statement[1];

    if (returnNode !== undefined) {
      const expectedReturnType = this.ctx.topFunctionReturnType;
      let returnSnippet = expectedReturnType
        ? this._expressionWithTypeConversion(returnNode, expectedReturnType)
        : this._expression(returnNode);

      if (returnSnippet.value === undefined && wgsl.isVoid(returnSnippet.dataType)) {
        this.ctx.reportReturnType(wgsl.Void);
        return `${this.ctx.pre}return;`;
      }

      if (returnSnippet.value instanceof RefOperator) {
        throw new WgslTypeError(
          `Cannot return '${stringifyNode(returnNode)}' because it is a d.ref`,
        );
      }

      // Arguments cannot be returned from functions without copying. A simple example why is:
      // const identity = (x) => {
      //   'use gpu';
      //   return x;
      // };
      //
      // const foo = (arg: d.v3f) => {
      //   'use gpu';
      //   const marg = identity(arg);
      //   marg.x = 1; // 'marg's origin would be 'runtime', so we wouldn't be able to track this misuse.
      // };
      if (
        returnSnippet.origin === 'argument' &&
        !wgsl.isNaturallyEphemeral(returnSnippet.dataType) &&
        // Only restricting this use in non-entry functions, as the function
        // is giving up ownership of all references anyway.
        this.ctx.topFunctionScope?.functionType === 'normal'
      ) {
        throw new WgslTypeError(
          `'${stringifyNode(statement)}' is invalid, cannot return references to arguments. Copy the argument before returning it.`,
        );
      }

      if (
        // The existence of `expectedReturnType` implies a function shell, which in turn implies that the
        // value will be copied on return anyway
        !expectedReturnType &&
        isStoredInMemory(returnSnippet) &&
        !wgsl.isNaturallyEphemeral(returnSnippet.dataType) &&
        returnSnippet.origin !== 'local-def'
      ) {
        const str = stringifyNode(returnNode);
        const typeStr = this.ctx.resolve(unptr(returnSnippet.dataType)).value;
        throw new WgslTypeError(
          `'return ${str};' is invalid, cannot return references.
-----
Try 'return ${typeStr}(${str});' instead.
-----`,
        );
      }

      returnSnippet = tryConvertSnippet(
        this.ctx,
        returnSnippet,
        unptr(returnSnippet.dataType) as wgsl.AnyWgslData,
        false,
      );

      invariant(returnSnippet.dataType !== UnknownData, 'Return type should be known');

      this.ctx.reportReturnType(returnSnippet.dataType);
      return stitch`${this.ctx.pre}return ${returnSnippet};`;
    }

    this.ctx.reportReturnType(wgsl.Void);
    return `${this.ctx.pre}return;`;
  }

  protected _objectDestructuringStatement(
    kind: 'let' | 'const',
    pattern: tinyest.ObjectPattern,
    eqNode: tinyest.Expression,
  ): ResolvedStatement {
    const eq = this._expression(eqNode);
    const props = pattern[1];

    // Unwrap `d.ref(x)` so we destructure the referenced value directly (preserving `.$` access).
    const refOp = eq.value instanceof RefOperator ? eq.value : undefined;
    const isRef = refOp !== undefined;
    const source = isRef ? derefSnippet(eq) : eq;

    // Inline `d.ref(x)` carries `x` on `refOp.snippet`,
    // while a `d.ref` variable has no inner source node
    // and needs `.$` appended so errors reference `refVar.$`.
    const sourceNode: tinyest.Expression = refOp
      ? (getSourceNode(refOp.snippet) ?? [NODE.memberAccess, eqNode, '$'])
      : eqNode;

    const declarations: ResolvedStatement[] = [];
    let target = source;
    let targetNode = sourceNode;
    let tempOwnsFields = false;
    const comptimeSource = asComptime(source);
    if (
      comptimeSource !== undefined &&
      (comptimeSource.value === null || comptimeSource.value === undefined)
    ) {
      // Without this check, `const {} = null` would be silently accepted
      // because an empty pattern never reads any properties.
      throw new WgslTypeError(
        `'${kind} ${stringifyNode(pattern)} = ${stringifyNode(eqNode)}' is invalid, cannot destructure '${String(comptimeSource.value)}'`,
      );
    }

    // Comptime structs (e.g. `tgpu.accessor(Struct, literal).$`) resolve through `accessStructProp`
    // by emitting the full struct constructor per property read, so they must go through a temporary
    // binding instead of direct comptime property reads.
    const directComptimeRead =
      comptimeSource !== undefined &&
      !wgsl.isWgslStruct(source.dataType) &&
      !isUnstruct(source.dataType);

    // This if-else block decides whether destructuring needs a temporary binding
    if (directComptimeRead) {
      // Comptime values (plain JS objects, comptime vectors/arrays): read properties directly.
    } else if (source.dataType === UnknownData) {
      throw new WgslTypeError(
        `'${kind} ${stringifyNode(pattern)} = ${stringifyNode(eqNode)}' is invalid, cannot determine WGSL type of '${stringifyNode(eqNode)}'`,
      );
    } else if (wgsl.isVoid(source.dataType)) {
      throw new WgslTypeError(`Cannot destructure '${stringifyNode(eqNode)}': it has type 'void'.`);
    } else if (
      !source.possibleSideEffects &&
      (isStoredInMemory(source) ||
        (source.origin === 'constant' && wgsl.isNaturallyEphemeral(source.dataType)))
    ) {
      // Read fields directly to avoid copying large structs, creating unnecessary temporaries,
      // or turning WGSL `const` bindings into `let` bindings.
    } else {
      // Ephemeral or side-effecting source: evaluate once into a temporary `const` binding
      // (a pointer for addressable memory with side effects, or a local value for rvalues).
      declarations.push(this._constDeclaration(destructuringTemp, sourceNode, source));
      const tempSnippet = this._identifier(destructuringTemp);
      // Unwrap a synthetic implicit-pointer temp so `accessProp` doesn't expose a fake `$` property
      // on non-ref sources (e.g. `const { $: x } = items[nextIndex()]`).
      target = wgsl.isPtr(source.dataType)
        ? tempSnippet
        : derefSnippet(/* no-op if tempSnippet isn't a pointer */ tempSnippet);
      targetNode = destructuringTemp;

      // The temporary owns its fields only if it holds a fresh value.
      // `makePair()` gives it a fresh value; `items[nextIndex()]` aliases an existing element.
      tempOwnsFields = !isStoredInMemory(source);
    }

    // Example of claiming whole:
    // let { $: whole } = d.ref(makePair());
    let claimedWhole = false;
    const claimedNonEphemeralFields = new Set<string>();
    const comptimeConstBindings = new Map<object, { rawId: string; snippet: Snippet }>();
    const comptimeLetProps = new Map<object, string>();

    for (const [name, binding] of props) {
      const isDirectDeref = isRef && name === '$';
      const fieldSnippet = isDirectDeref ? target : accessProp(target, name);
      if (!fieldSnippet) {
        throw new Error(`Property '${name}' not found on '${stringifyNode(eqNode)}'`);
      }

      // Non-ephemeral comptime fields (e.g. `d.vec2i`, `d.mat2x2f` on a comptime object) produce a
      // fresh `origin: 'constant'` snippet per read. Track them by JS object identity so bindings to
      // the same object stay aliased in `const` and are rejected in `let`.
      const comptimeFieldVal =
        directComptimeRead &&
        !isStoredInMemory(fieldSnippet) &&
        fieldSnippet.dataType !== UnknownData &&
        !wgsl.isVoid(fieldSnippet.dataType) &&
        !isHandleData(fieldSnippet.dataType) &&
        !wgsl.isNaturallyEphemeral(fieldSnippet.dataType) &&
        !(fieldSnippet.value instanceof Swizzle)
          ? asComptime(fieldSnippet)?.value
          : undefined;
      const trackedComptimeObj =
        typeof comptimeFieldVal === 'object' && comptimeFieldVal !== null
          ? comptimeFieldVal
          : undefined;

      const fieldNode: tinyest.Expression = isDirectDeref
        ? targetNode
        : [NODE.memberAccess, targetNode, name];

      if (kind === 'const') {
        const existing = trackedComptimeObj
          ? comptimeConstBindings.get(trackedComptimeObj)
          : undefined;
        if (existing) {
          declarations.push(this._constDeclaration(binding, existing.rawId, existing.snippet));
          continue;
        }

        declarations.push(this._constDeclaration(binding, fieldNode, fieldSnippet));

        if (trackedComptimeObj) {
          const rawId = tinyest.unwrapId(binding);
          const definedSnippet = this.ctx.getById(rawId);
          invariant(definedSnippet, `Expected defined binding '${rawId}' in scope`);
          comptimeConstBindings.set(trackedComptimeObj, {
            rawId,
            snippet: definedSnippet,
          });
        }
        continue;
      }

      if (trackedComptimeObj) {
        const existingPropName = comptimeLetProps.get(trackedComptimeObj);
        if (existingPropName !== undefined) {
          throw new WgslTypeError(
            existingPropName === name
              ? `Cannot bind non-scalar field '${name}' more than once in a 'let' destructuring, because the bindings would alias. Use 'const' instead, or copy the value explicitly.`
              : `Cannot bind both '${existingPropName}' and '${name}' in a 'let' destructuring, because they refer to the same non-scalar value and would alias. Use 'const' instead, or copy the value explicitly.`,
          );
        }
      }

      // A `let` binding can take ownership of each non-ephemeral field from a fresh rvalue once
      let letValue = fieldSnippet;
      if (
        tempOwnsFields &&
        isStoredInMemory(fieldSnippet) &&
        !wgsl.isNaturallyEphemeral(fieldSnippet.dataType)
      ) {
        if (isDirectDeref) {
          if (claimedWhole || claimedNonEphemeralFields.size > 0) {
            throw new WgslTypeError(
              `Cannot bind '$' together with another non-scalar binding in a 'let' destructuring, because the bindings would alias. Use 'const' instead, or copy the value explicitly.`,
            );
          }
          claimedWhole = true;
        } else {
          if (claimedWhole) {
            throw new WgslTypeError(
              `Cannot bind both '$' and non-scalar field '${name}' in a 'let' destructuring, because they would alias. Use 'const' instead, or copy the value explicitly.`,
            );
          }
          if (claimedNonEphemeralFields.has(name)) {
            throw new WgslTypeError(
              `Cannot bind non-scalar field '${name}' more than once in a 'let' destructuring, because the bindings would alias. Use 'const' instead, or copy the value explicitly.`,
            );
          }
          claimedNonEphemeralFields.add(name);
        }

        letValue = snip(
          fieldSnippet.value,
          fieldSnippet.dataType,
          /* origin */ 'runtime',
          fieldSnippet.possibleSideEffects,
        );
      }

      declarations.push(this._letStatement([NODE.let, binding, fieldNode], letValue));

      if (trackedComptimeObj) {
        comptimeLetProps.set(trackedComptimeObj, name);
      }
    }

    return {
      code: declarations
        .map((declaration) => declaration.code)
        .filter(Boolean)
        .join('\n'),
      definesInNearestScope: declarations.some((declaration) => declaration.definesInNearestScope),
    };
  }

  protected _letStatement(statement: tinyest.Let, evaluatedEq?: Snippet): ResolvedStatement {
    const [_, binding, eqNode] = statement;

    if (eqNode === undefined) {
      throw new Error(
        `'${stringifyNode(statement)}' is invalid because all variables need initializers.`,
      );
    }

    if (tinyest.isObjectPattern(binding)) {
      return this._objectDestructuringStatement('let', binding, eqNode);
    }
    const rawId = tinyest.unwrapId(binding);

    const eq = evaluatedEq ?? this._expression(eqNode);

    if (eq.value instanceof RefOperator) {
      const rhsStr = stringifyNode(eqNode);
      throw new WgslTypeError(
        `'let ${rawId} = ${rhsStr}' is invalid, cannot initialize 'let' variables with d.ref()
-----
- Try 'const ${rawId} = ${rhsStr}'.
-----`,
      );
    }

    const definitionDataType = eq.dataType;

    if (definitionDataType === UnknownData || wgsl.isVoid(definitionDataType)) {
      const rhsStr = stringifyNode(eqNode);
      const declaration = `let ${rawId}`;
      throw new WgslTypeError(
        `'${declaration} = ${rhsStr}' is invalid, cannot determine WGSL type of '${rhsStr}'${schemaWrappingSuggestion(declaration, rhsStr, eq.value)}`,
      );
    }

    if (isHandleData(definitionDataType)) {
      // Handles cannot be reassigned, so only `const` aliases make sense
      const rhsStr = stringifyNode(eqNode);
      throw new WgslTypeError(
        `'let ${rawId} = ${rhsStr}' is invalid, because textures and samplers cannot be assigned to 'let' variable declarations.
-----
- Try 'const ${rawId} = ${rhsStr}' instead.
-----`,
      );
    }

    if (isStoredInMemory(eq) && !wgsl.isNaturallyEphemeral(eq.dataType)) {
      // `let` declarations cannot store references
      const rhsStr = stringifyNode(eqNode);
      const rhsTypeStr = this.ctx.resolve(unptr(eq.dataType)).value;

      throw new WgslTypeError(
        `'let ${rawId} = ${rhsStr}' is invalid, because references cannot be assigned to 'let' variable declarations.
-----
- Try 'let ${rawId} = ${rhsTypeStr}(${rhsStr})' if you need to reassign '${rawId}' later
- Try 'const ${rawId} = ${rhsStr}' if you won't reassign '${rawId}' later.
-----`,
      );
    }

    const concreteType = concretize(definitionDataType);
    const snippet = snip(
      this.ctx.makeUniqueIdentifier(rawId, 'block'),
      concreteType,
      /* origin */ 'local-def',
      false,
    );
    this.ctx.defineVariable(rawId, snippet);

    const rhsSnippet = tryConvertSnippet(this.ctx, eq, definitionDataType, false);
    const rhsStr = this.ctx.resolveSnippet(rhsSnippet).value;

    // Even though the user defined a 'let' (expecting it to be reassigned), the
    // reassignment might happen in a pruned branch, in which case we can generate
    // more optimised code by emitting 'let' or 'const' instead of 'var'.
    const scope = this.ctx.topFunctionScope;
    invariant(scope, `Expected function scope to be present for ${rawId}`);
    const emittedVarType = `#VAR_${scope.placeholderForVariable.size}#` as const;
    scope.placeholderForVariable.set(snippet, emittedVarType);

    return {
      code: this._emitVarDecl(emittedVarType, snippet.value, concreteType, rhsStr),
      definesInNearestScope: true,
    };
  }

  protected _constStatement(statement: tinyest.Const): ResolvedStatement {
    const [_, binding, eqNode] = statement;

    if (eqNode === undefined) {
      throw new Error(
        `'${stringifyNode(statement)}' is invalid because all variables need initializers.`,
      );
    }

    if (tinyest.isObjectPattern(binding)) {
      return this._objectDestructuringStatement('const', binding, eqNode);
    }

    return this._constDeclaration(binding, eqNode, this._expression(eqNode));
  }

  /**
   * Declares `const <identifier> = <eqNode>;`, where `eq` is the already generated `eqNode`.
   * @param originOverride The origin to bind `identifier` with, instead of the one inferred from `eq`.
   */
  protected _constDeclaration(
    identifier: tinyest.Identifier,
    eqNode: tinyest.Expression,
    eq: Snippet,
    originOverride?: Origin,
  ): ResolvedStatement {
    const rawId = tinyest.unwrapId(identifier);

    if (eq.value instanceof RefOperator) {
      // We're assigning a newly created `d.ref()`
      if (eq.value.addressable) {
        const refStr = stringifyNode(eqNode);
        throw new WgslTypeError(
          `'const ${rawId} = ${refStr}' is invalid, cannot store ${refStr} in a variable if it references another value. Copy the value passed into d.ref() instead, or inline ${refStr}.`,
        );
      }
      // Unwrapping the ref, and storing the value it was created from in a new variable
      const refSnippet = eq.value.snippet;
      const varName = this.refVariable(
        rawId,
        concretize(refSnippet.dataType as wgsl.BaseData) as wgsl.StorableData,
      );
      return {
        code: stitch`${this.ctx.pre}var ${varName} = ${tryConvertSnippet(
          this.ctx,
          refSnippet,
          refSnippet.dataType as wgsl.AnyWgslData,
          false,
        )};`,
        definesInNearestScope: true,
      };
    }

    const rhsNaturallyEphemeral = wgsl.isNaturallyEphemeral(eq.dataType);
    let varOrigin: Origin = 'local-def';
    let varType: 'var' | 'let' | 'const' | '<deferred>' = '<deferred>';
    let definitionDataType = eq.dataType;

    if (definitionDataType === UnknownData || wgsl.isVoid(definitionDataType)) {
      const rhsStr = stringifyNode(eqNode);
      const declaration = `const ${rawId}`;
      throw new WgslTypeError(
        `'${declaration} = ${rhsStr}' is invalid, cannot determine WGSL type of '${rhsStr}'${schemaWrappingSuggestion(declaration, rhsStr, eq.value)}`,
      );
    }

    if (isHandleData(definitionDataType)) {
      return this._aliasHandleStatement(rawId, eq);
    }

    if (eq.origin === 'argument') {
      // Arguments are immutable, so we 'let' them be (kill me)
      varType = 'let';
      // When we declare a new variable with a naturally ephemeral value (e.g. a scalar)
      // the variable now loses the restrictions of an argument, and becomes just a regular
      // variable. For vectors and other non-naturally ephemeral values, the restrictions of
      // arguments are kept.
      varOrigin = rhsNaturallyEphemeral ? 'local-def' : 'argument';
    } else if (eq.origin === 'constant-immutable-def') {
      varType = 'const';
      varOrigin = 'constant-immutable-def';
    } else if (eq.origin === 'runtime-immutable-def') {
      varType = 'let';
      varOrigin = 'runtime-immutable-def';
    } else if (rhsNaturallyEphemeral) {
      varType = eq.origin === 'constant' ? 'const' : 'let';
      // Constants are also local declarations. We lose some information here, meaning
      // when we look at a variable's snippet, we cannot tell if it's a constant or not.
      // This is mostly because we plan to determine this fact later, after all of the
      // function code has been processed, so at least currently, we lose that info.
      varOrigin = 'local-def';
    } else if (!isStoredInMemory(eq)) {
      // Not a reference, but also not naturally ephemeral, so we cannot guarantee it won't be mutated.
      // We defer the decision for now.
      varType = '<deferred>';
      varOrigin = 'local-def';
    } else {
      return this._aliasConstStatement(rawId, eqNode, eq, originOverride);
    }

    const concreteType = concretize(definitionDataType);
    const snippet = snip(
      this.ctx.makeUniqueIdentifier(rawId, 'block'),
      concreteType,
      /* origin */ originOverride ?? varOrigin,
      false,
    );
    this.ctx.defineVariable(rawId, snippet);

    const rhsSnippet = tryConvertSnippet(this.ctx, eq, definitionDataType, false);
    const rhsStr = this.ctx.resolveSnippet(rhsSnippet).value;

    let emittedVarType: 'var' | 'let' | 'const' | `#VAR_${number}#`;
    if (varType === '<deferred>') {
      const scope = this.ctx.topFunctionScope;
      invariant(scope, `Expected function scope to be present for ${rawId}`);
      emittedVarType = `#VAR_${scope.placeholderForVariable.size}#`;
      scope.placeholderForVariable.set(snippet, emittedVarType);
    } else {
      emittedVarType = varType;
    }

    return {
      code: this._emitVarDecl(emittedVarType, snippet.value, concreteType, rhsStr),
      definesInNearestScope: true,
    };
  }

  /**
   * Handles declarations whose right-hand side is a texture or sampler handle.
   *
   * WGSL forbids handle types in `const` and `var` declarations, and allows them in `let`
   * declarations only with the optional `texture_and_sampler_let` language extension.
   * Instead of emitting a declaration, we treat the variable as a compile-time alias,
   * so every use of it resolves to the original handle expression.
   */
  protected _aliasHandleStatement(rawId: string, eq: Snippet): ResolvedStatement {
    this.ctx.defineVariable(rawId, eq);
    return { code: '', definesInNearestScope: false };
  }

  /**
   * Handles `const x = <rhs>;` declarations in which the right-hand side aliases memory
   * that outlives the expression (a buffer, a local variable, an array element, ...).
   *
   * In WGSL we store an *implicit* pointer to that memory, so mutations done through `x`
   * affect the original. Languages without pointers (e.g. GLSL) override this.
   */
  protected _aliasConstStatement(
    rawId: string,
    eqNode: tinyest.Expression,
    eq: Snippet,
    originOverride?: Origin,
  ): ResolvedStatement {
    // Assigning a reference to a `const` variable means we store the pointer
    // of the rhs.
    let definitionDataType = eq.dataType;
    if (!wgsl.isPtr(definitionDataType)) {
      const ptrType = createPtrFromOrigin(
        eq.origin,
        concretize(definitionDataType as wgsl.BaseData) as wgsl.StorableData,
      );
      invariant(ptrType !== undefined, `Creating pointer type from origin ${eq.origin}`);
      definitionDataType = ptrType;
    }

    // Making the pointer implicit, meaning the fact it's a pointer isn't
    // reflected in the JS source code.
    definitionDataType = implicitFrom(definitionDataType as wgsl.Ptr);
    this.tryMarkModified(eqNode);

    const concreteType = concretize(definitionDataType);
    const snippet = snip(
      this.ctx.makeUniqueIdentifier(rawId, 'block'),
      concreteType,
      // we pass on the origin, unless overridden (e.g. omitted parameters behave like arguments)
      /* origin */ originOverride ?? eq.origin,
      false,
    );
    this.ctx.defineVariable(rawId, snippet);

    const rhsSnippet = tryConvertSnippet(this.ctx, eq, definitionDataType, false);
    const rhsStr = this.ctx.resolveSnippet(rhsSnippet).value;

    return {
      code: this._emitVarDecl('let', snippet.value, concreteType, rhsStr),
      definesInNearestScope: true,
    };
  }

  protected _statement(statement: tinyest.Statement): ResolvedStatement {
    // TODO(#3078): Remove this check.
    if (isId(statement)) {
      const item = this.ctx.getById(tinyest.unwrapId(statement));
      if (item?.value instanceof TgpuDeclareImpl) {
        this.ctx.resolveSnippet(item);
        return { code: '', definesInNearestScope: false };
      }
    }

    if (isId(statement) || isBool(statement)) {
      throw new WgslForbiddenStatementError(statement);
    }

    if (statement[0] === NODE.return) {
      return {
        code: this._return(statement),
        endsWithControlFlow: 'return',
        definesInNearestScope: false,
      };
    }

    if (statement[0] === NODE.if) {
      const [_, condNode, consNode, altNode] = statement;
      const condition = this._expressionWithTypeConversion(condNode, bool);
      const comptimeCondition = asComptime(condition);

      if (typeof comptimeCondition?.value === 'boolean') {
        // the condition is known at comptime
        let node = comptimeCondition.value ? consNode : altNode;
        if (node === undefined) {
          return { code: '', definesInNearestScope: false };
        }
        if (!Array.isArray(node)) {
          node = blockifySingleStatement(node);
        }
        if (node[0] === NODE.block && node[1].length === 1 && node[1][0][0] === NODE.if) {
          // simplify 'if (true) { if (A) {B} } else {C}' to 'if (A) {B}'
          return this._statement(node[1][0]);
        }
        if (node[0] === NODE.if) {
          // simplify 'if (false) {A} else if (B) {C}' to 'if (B) {C}'
          return this._statement(node);
        }
        // simplify 'if (true) {A} else {B}' to '{A}'
        return this._blockStatement(blockifySingleStatement(node));
      }

      const consequent = this._block(blockifySingleStatement(consNode), /* allowInlining */ false);
      const alternate = !altNode
        ? undefined
        : this._block(blockifySingleStatement(altNode), /* allowInlining */ false).code;

      if (!alternate) {
        return {
          code: stitch`${this.ctx.pre}if (${condition}) ${consequent.code || '{}'}`,
          definesInNearestScope: false,
        };
      }

      return {
        code: stitch`\
${this.ctx.pre}if (${condition}) ${consequent.code || '{}'}
${this.ctx.pre}else ${alternate}`,
        definesInNearestScope: false,
      };
    }

    if (statement[0] === NODE.let) {
      return this._letStatement(statement);
    }

    if (statement[0] === NODE.const) {
      return this._constStatement(statement);
    }

    if (statement[0] === NODE.block) {
      return this._blockStatement(statement);
    }

    if (statement[0] === NODE.for) {
      const [_, init, condition, update, body] = statement;

      if (
        Array.isArray(init) &&
        (init[0] === NODE.let || init[0] === NODE.const) &&
        !isId(init[1])
      ) {
        throw new WgslTypeError('Object destructuring in for loop initializers is not supported.');
      }
      const prevUnrollingChain = this.#unrollingChain;
      this.#unrollingChain = [];

      try {
        this.ctx.pushBlockScope();
        const [initStatement, conditionExpr, updateStatement] = this.ctx.withResetIndentLevel(
          () => [
            init !== null ? this._statement(init).code : undefined,
            condition !== null ? this._expressionWithTypeConversion(condition, bool) : undefined,
            update !== null ? this._statement(update).code : undefined,
          ],
        );

        const initStr = initStatement ? initStatement.slice(0, -1) : '';
        const updateStr = updateStatement ? updateStatement.slice(0, -1) : '';

        const bodyStr = this._block(blockifySingleStatement(body), /* allowInlining */ false).code;
        return {
          code: stitch`${this.ctx.pre}for (${initStr}; ${conditionExpr}; ${updateStr}) ${bodyStr || '{}'}`,
          definesInNearestScope: false,
        };
      } finally {
        this.#unrollingChain = prevUnrollingChain;
        this.ctx.popBlockScope();
      }
    }

    if (statement[0] === NODE.while) {
      const prevUnrollingChain = this.#unrollingChain;
      this.#unrollingChain = [];
      try {
        const [_, condition, body] = statement;
        const condSnippet = this._expressionWithTypeConversion(condition, bool);
        const conditionStr = this.ctx.resolveSnippet(condSnippet).value;

        const bodyStr = this._block(blockifySingleStatement(body), /* allowInlining */ false).code;
        return {
          code: `${this.ctx.pre}while (${conditionStr}) ${bodyStr || '{}'}`,
          definesInNearestScope: false,
        };
      } finally {
        this.#unrollingChain = prevUnrollingChain;
      }
    }

    if (statement[0] === NODE.forOf) {
      const [_, loopVar, iterable, body] = statement;

      if (loopVar[0] !== NODE.const) {
        throw new WgslTypeError('Only `for (const ... of ... )` loops are supported');
      }

      const loopBinding = loopVar[1];
      if (!isId(loopBinding)) {
        throw new WgslTypeError('Object destructuring in for...of loops is not supported.');
      }

      this.tryMarkModified(iterable); // overly-defensive, but let's not tempt fate

      let ctxIndent = false;
      const prevUnrollingChain = this.#unrollingChain;

      try {
        this.ctx.pushBlockScope();
        const iterableExpr = this._expression(iterable);
        const shouldUnroll = iterableExpr.value instanceof UnrollableIterable;
        const iterableSnippet = shouldUnroll ? iterableExpr.value.snippet : iterableExpr;
        const range = forOfUtils.getRangeSnippets(this.ctx, iterableSnippet, shouldUnroll);
        const originalLoopVarName = tinyest.unwrapId(loopBinding);
        const blockified = blockifySingleStatement(body);

        if (shouldUnroll) {
          const knownEnd = asComptime(range.end);
          if (!knownEnd) {
            throw new Error('Cannot unroll loop. Length of iterable is unknown at comptime.');
          }
          const { value } = iterableSnippet;

          const elements = isTgpuRange(value)
            ? value.map((i) => coerceToSnippet(i))
            : value instanceof ArrayExpression
              ? value.elements
              : Array.from({ length: knownEnd.value as number }, (_, i) =>
                  forOfUtils.getElementSnippet(iterableSnippet, snip(i, u32, 'constant', false)),
                );

          if (elements.length === 0) {
            return { code: '', definesInNearestScope: false };
          }

          const constructedInPlace = (e: Snippet) =>
            !isStoredInMemory(e) &&
            asComptime(e) === undefined &&
            !wgsl.isNaturallyEphemeral(e.dataType);
          if (elements.some(constructedInPlace)) {
            throw new WgslTypeError(
              `Cannot unroll '${stringifyNode(iterable)}'. The elements of iterable are constructed in place but are not value types.`,
            );
          }

          let blocksCode = '';
          let endsWithControlFlow: ResolvedStatement['endsWithControlFlow'];
          let definesInNearestScope = false;
          for (let i = 0; i < elements.length; i++) {
            const e = elements[i];
            this.#unrollingChain = [...prevUnrollingChain, i];

            const resolvedBlock = this._blockStatement(blockified, {
              [originalLoopVarName]: e,
            });

            definesInNearestScope ||= resolvedBlock.definesInNearestScope;

            blocksCode += `${this.ctx.pre}// unrolled iteration ${this.#unrollingChain.map((idx) => `#${idx}`).join(' / ')}\n${
              resolvedBlock.code
            }\n`;

            if (resolvedBlock.endsWithControlFlow !== undefined) {
              endsWithControlFlow = resolvedBlock.endsWithControlFlow;
              break;
            }
          }

          return {
            code: `${blocksCode}${this.ctx.pre}// ---`,
            endsWithControlFlow,
            definesInNearestScope,
          };
        }

        this.#unrollingChain = [];

        const index = this.ctx.makeUniqueIdentifier('i', 'block');

        const forHeaderStr = stitch`${this.ctx.pre}for (var ${index} = ${range.start}; ${index} ${range.comparison} ${range.end}; ${index} += ${range.step})`;

        let bodyStr = '';

        if (isTgpuRange(iterableSnippet.value)) {
          bodyStr = this._block(blockified, /* allowInlining */ false, {
            [originalLoopVarName]: snip(index, range.start.dataType, 'runtime', false), // range.start, .end , .step have the same dataType
          }).code;
        } else {
          this.ctx.indent();
          ctxIndent = true;
          const loopVarName = this.ctx.makeUniqueIdentifier(originalLoopVarName, 'block');
          const elementSnippet = forOfUtils.getElementSnippet(
            iterableSnippet,
            snip(index, u32, 'runtime'),
          );
          const loopVarKind = forOfUtils.getLoopVarKind(elementSnippet);
          const elementType = forOfUtils.getElementType(elementSnippet, iterableSnippet);
          const loopVarDeclStr = stitch`${this.ctx.pre}${loopVarKind} ${loopVarName} = ${tryConvertSnippet(
            this.ctx,
            elementSnippet,
            elementType,
            false,
          )};`;

          bodyStr = `{\n${loopVarDeclStr}\n${
            this._blockStatement(blockified, {
              [originalLoopVarName]: snip(loopVarName, elementType, elementSnippet.origin, false),
            }).code
          }\n`;
          this.ctx.dedent();
          bodyStr += `${this.ctx.pre}}`;
          ctxIndent = false;
        }

        return {
          code: stitch`${forHeaderStr} ${bodyStr.trim() || '{}'}`,
          definesInNearestScope: false,
        };
      } finally {
        if (ctxIndent) {
          this.ctx.dedent();
        }
        this.#unrollingChain = prevUnrollingChain;
        this.ctx.popBlockScope();
      }
    }

    if (statement[0] === NODE.switch) {
      // Switch statement
      const [_, discriminant, cases] = statement;
      let discriminantExpr = this._expression(discriminant);

      let caseExprs: [test: Snippet, consequent: readonly tinyest.Statement[]][] = cases.map(
        ([test, consequent]) => {
          const testExpr = test === null ? switchDefault : this._expression(test);
          return [testExpr, consequent];
        },
      );

      // comptime folding
      let matchedCaseWasNotLast = false;
      const knownDiscriminant = asComptime(discriminantExpr);
      const knownTests = knownDiscriminant && caseExprs.map(([test]) => asComptime(test));
      if (knownDiscriminant && knownTests?.every((test) => test !== undefined)) {
        let matchedCaseIndex = knownTests.findIndex(
          (test) => test !== switchDefault && test?.value === knownDiscriminant.value,
        );
        if (matchedCaseIndex === -1) {
          matchedCaseIndex = caseExprs.findIndex(([test]) => test === switchDefault);
        }

        if (matchedCaseIndex === -1) {
          return { code: '', definesInNearestScope: false };
        }

        const matchedConsequent = caseExprs
          .slice(matchedCaseIndex)
          .find(([, consequent]) => consequent.length !== 0)?.[1];

        if (matchedConsequent === undefined) {
          return { code: '', definesInNearestScope: false };
        }

        if (matchedConsequent !== caseExprs.at(-1)?.[1]) {
          // The JS behavior will be different if this case does not end with control flow.
          matchedCaseWasNotLast = true;
        }

        discriminantExpr = snip(0, u32, 'constant', false);
        caseExprs = [[switchDefault, matchedConsequent]];
      }

      // type concretization
      discriminantExpr = tryConvertSnippet(this.ctx, discriminantExpr, [i32, u32]);
      const switchType = discriminantExpr.dataType;
      invariant(switchType !== UnknownData);
      caseExprs = caseExprs.map(([test, consequent]) => {
        // TODO(#3148): Remove this throw.
        if (test !== switchDefault && test.dataType === UnknownData) {
          throw new Error(`Failed to convert one of the switch tests to '${switchType.type}'`);
        }
        const convertedTest =
          test === switchDefault ? test : tryConvertSnippet(this.ctx, test, [switchType]);

        return [convertedTest, consequent];
      });

      // consequent resolution
      const resolvedCaseExprs: [test: Snippet, consequent: ResolvedStatement[]][] = caseExprs.map(
        ([test, consequent]) => {
          // In WGSL, each case is a different block. This block scope forbids scope leaking.
          // TODO(#3001): Consider using NODE.block here
          this.ctx.pushBlockScope();
          this.ctx.indent();
          this.ctx.indent();
          try {
            const consequentStmts = consequent.map((s) => this._statement(s));
            return [test, consequentStmts];
          } finally {
            this.ctx.dedent();
            this.ctx.dedent();
            this.ctx.popBlockScope();
          }
        },
      );

      const groupedCaseExprs: [tests: Snippet[], consequent: ResolvedStatement[]][] = [];
      let currentGroup = [];
      for (const [index, [test, consequent]] of resolvedCaseExprs.entries()) {
        currentGroup.push(test);
        if (consequent.length > 0 || index === caseExprs.length - 1) {
          groupedCaseExprs.push([currentGroup, consequent]);
          currentGroup = [];
        }
      }

      // Validation
      {
        // Tests should be constant
        caseExprs.forEach(([testExpr], i) => {
          if (!isConstant(testExpr)) {
            const testNode = cases[i]?.[0];
            invariant(testNode, `Expected node to be not nullish.`);
            throw new Error(`All of switch tests must be constant.
Test '${stringifyNode(testNode)}' is not constant, making the following switch statement invalid.
This error may be caused by an implicit conversion.
${stringifyNode(statement)}`);
          }
        });

        // Tests should not have duplicates.
        // We skip this check, because WGSL errors are readable,
        // and we cannot easily access non-comptime known constants.

        // Tests should not have non-trivial fallthrough
        resolvedCaseExprs
          .slice(0, matchedCaseWasNotLast ? undefined : -1)
          .forEach(([_, consequent]) => {
            const last = consequent.at(-1);
            if (last && !last.endsWithControlFlow) {
              throw new Error(`Switch statement cannot have non-trivial fallthrough.
The following switch statement is invalid:
${stringifyNode(statement)}`);
            }
          });
      }

      return {
        code: this._emitSwitchStatement(discriminantExpr, groupedCaseExprs),
        definesInNearestScope: false,
      };
    }

    if (statement[0] === NODE.assignmentExpr) {
      const assignment = setSourceNode(this._binaryOrAssignmentExpression(statement), statement);
      const assignmentStr = this.ctx.resolveSnippet(assignment).value;
      return { code: `${this.ctx.pre}${assignmentStr};`, definesInNearestScope: false };
    }

    if (statement[0] === NODE.postUpdate) {
      // Post-update statement
      const [_, op, arg] = statement;
      const argExpr = this._expression(arg);
      const argStr = this.ctx.resolveSnippet(argExpr).value;

      this.validateSnippetMutation(argExpr, statement);
      this.tryMarkModified(arg);

      return { code: `${this.ctx.pre}${argStr}${op};`, definesInNearestScope: false };
    }

    if (statement[0] === NODE.continue) {
      if (this.#unrollingChain.length > 0) {
        throw new WgslTypeError('Cannot unroll loop containing `continue`');
      }
      return {
        code: `${this.ctx.pre}continue;`,
        endsWithControlFlow: 'continue',
        definesInNearestScope: false,
      };
    }

    if (statement[0] === NODE.break) {
      if (this.#unrollingChain.length > 0) {
        throw new WgslTypeError('Cannot unroll loop containing `break`');
      }
      return {
        code: `${this.ctx.pre}break;`,
        endsWithControlFlow: 'break',
        definesInNearestScope: false,
      };
    }

    if (
      statement[0] === NODE.numericLiteral ||
      statement[0] === NODE.binaryExpr ||
      statement[0] === NODE.unaryExpr ||
      statement[0] === NODE.logicalExpr ||
      statement[0] === NODE.arrayExpr ||
      statement[0] === NODE.objectExpr ||
      statement[0] === NODE.nullLiteral
    ) {
      // `memberAccess` is allowed for raw code snippets, `indexAccess` is allowed for consistency.
      // `stringLiteral` is forbidden by our injection prevention anyway.
      throw new WgslForbiddenStatementError(statement);
    }

    const expr = this._expression(statement);
    const resolved =
      expr.value !== undefined && expr.value !== null ? this.ctx.resolveSnippet(expr).value : '';
    return { code: resolved ? `${this.ctx.pre}${resolved};` : '', definesInNearestScope: false };
  }

  /**
   * Resolves the key of an object property. Handles both computed and non-computed keys.
   */
  protected _resolveObjectPropertyKey(property: tinyest.ObjectProperty) {
    const computed = property[2];
    if (!computed) {
      return property[0];
    }

    const key = asComptime(this._expression(property[0]));

    if (!key) {
      throw new WgslTypeError(
        `Computed object property key '${stringifyObjectProperty(property)}' must be known at comptime.`,
      );
    }

    if (typeof key.value !== 'string') {
      throw new WgslTypeError('Object property keys must be strings in TypeGPU functions.');
    }

    return key.value;
  }

  /**
   * Attempts a member access lookup to mark a variable as modified.
   * @example
   * // given `let a; a = 1;`
   * tryMarkModified('a') // `a` is marked in the function scope
   *
   * // given `const obj; obj.prop = 1;`
   * tryMarkModified('obj.prop') // `obj` is marked in the function scope
   *
   * // given `this.buffer.$;`
   * tryMarkModified('this.buffer.$') // `this` is not marked, since there is no placeholder for it
   */
  private tryMarkModified(expr?: tinyest.Expression) {
    if (!expr) {
      return;
    }
    const maybeObject = extractObject(expr);
    if (maybeObject !== undefined) {
      const snippet = this.ctx.getById(maybeObject);
      const scope = this.ctx.topFunctionScope;
      if (snippet && scope && scope.placeholderForVariable.has(snippet)) {
        scope.modifiedVariables.add(snippet);
      }
    }
  }

  private validateSnippetMutation(mutated: Snippet, expr: tinyest.AnyNode) {
    if (mutated.value instanceof Swizzle) {
      if (mutated.value.base.value instanceof Swizzle) {
        throw new Error(
          `'${stringifyNode(expr)}' is invalid. Nested swizzle mutation is disallowed for JS consistency.`,
        );
      }
      throwIfImmutable(
        mutated.value.base.origin,
        expr,
        asComptime(mutated.value.base) !== undefined,
      );
    } else {
      throwIfImmutable(mutated.origin, expr, asComptime(mutated) !== undefined);
    }
  }
}

function isUndefinedSnippet(snippet: Snippet): boolean {
  const known = asComptime(snippet);
  return known !== undefined && known.value === undefined;
}

function assertBufferScope(dataType: WgslBuffer, scope: VariableDefinitionOptions['scope']) {
  if (scope === 'readonly' || scope === 'mutable') {
    return;
  }
  if (scope !== 'uniform' && scope !== 'workgroup') {
    throw new Error(
      `d.${dataType} cannot be used in the '${scope}' address space, only in storage, uniform and workgroup variables.`,
    );
  }
  if (dataType.byteSize === 0) {
    throw new Error(
      `d.${dataType} needs a size in the '${scope}' address space, only storage allows runtime-sized buffers. Give it a size, e.g. d.buffer(256).`,
    );
  }
}

const immutabilityReasons: Partial<Record<Origin, string>> = {
  constant: 'the left side is a constant',
  'constant-immutable-def': 'the left side is a constant',
  'runtime-immutable-def': 'the left side is immutable',
  uniform: 'uniform buffers cannot be mutated',
  readonly: 'readonly buffers cannot be mutated',
  immediate: 'immediate variables cannot be mutated',
  argument: 'non-pointer arguments cannot be mutated',
  handle: 'textures and samplers cannot be mutated',
};

function throwIfImmutable(origin: Origin, expr: tinyest.AnyNode, knownAtComptime: boolean) {
  if (isMutableOrigin(origin)) {
    return;
  }

  const reason = knownAtComptime
    ? 'the left side is immutable during shader execution. Try using tgpu.privateVar or buffers'
    : (immutabilityReasons[origin] ?? 'the left side is not a reference to an existing value');

  throw new WgslTypeError(`'${stringifyNode(expr)}' is invalid, because ${reason}.`);
}

function assertExhaustive(value: never): never {
  throw new Error(`'${safeStringify(value)}' was not handled by the WGSL generator.`);
}

function parseNumericString(str: string): number {
  // Hex literals
  if (/^0x[0-9a-f]+$/i.test(str)) {
    return Number.parseInt(str);
  }

  // Binary literals
  if (/^0b[01]+$/i.test(str)) {
    return Number.parseInt(str.slice(2), 2);
  }

  return Number.parseFloat(str);
}

function blockifySingleStatement(statement: tinyest.Statement): tinyest.Block {
  return typeof statement !== 'object' || statement[0] !== NODE.block
    ? [NODE.block, [statement]]
    : statement;
}

function extractObject(expr: tinyest.Expression): string | undefined {
  let object = expr;
  while (
    Array.isArray(object) &&
    (object[0] === NODE.memberAccess || object[0] === NODE.indexAccess)
  ) {
    object = object[1];
  }
  if (isId(object)) {
    return tinyest.unwrapId(object);
  }
}

function isId(expr: unknown): expr is tinyest.Identifier {
  return typeof expr === 'string' || (Array.isArray(expr) && expr[0] === NODE.identifier);
}

function isBool(expr: unknown): expr is tinyest.Bool {
  return typeof expr === 'boolean' || (Array.isArray(expr) && expr[0] === NODE.booleanLiteral);
}

function extractBool(ident: tinyest.Bool): boolean {
  if (typeof ident === 'boolean') {
    return ident;
  }
  return ident[1];
}
