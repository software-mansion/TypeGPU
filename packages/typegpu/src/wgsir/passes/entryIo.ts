import * as ir from '../index.ts';
import { entryPointOf, type EntryIo, type EntryPoint } from '../entryIo.ts';
import { sourceOf, withSource } from '../source.ts';
import { isGlobalDecl, Rewriter } from './rewrite.ts';

export type Stage = 'vertex' | 'fragment' | 'compute';
export type Direction = 'in' | 'out';

/** A module-scope variable that carries one input or output of the entry points */
export interface IoVariable {
  readonly type: ir.TypeNode;
  /**
   * `@location`, `@builtin`, `@interpolate`, ... A vertex output and the fragment input it feeds
   * are one variable, with the attributes of the output.
   */
  readonly attributes: readonly ir.AttributeNode[];
  /** The stage that writes it, if an entry point of the module outputs it */
  readonly output: Stage | undefined;
  /** The stage that reads it, if an entry point of the module takes it as input */
  readonly input: Stage | undefined;
}

export interface EntryIoOptions {
  /** Supply a per-invocation input or output place instead of a stage variable. */
  access?(io: EntryIo, stage: Stage, direction: Direction): ir.ExprNode;
  /**
   * What the target has in place of a builtin input or output, e.g. GLSL's `gl_Position`. Called
   * once per entry point and builtin. `undefined` makes it a variable like any other.
   */
  builtin?(
    name: string,
    stage: Stage,
    direction: Direction,
    type: ir.TypeNode,
  ): ir.ExprNode | undefined;
  /** The name hint of a variable, by default the struct member or the parameter */
  hint?(io: EntryIo, stage: Stage, direction: Direction): string | undefined;
}

export interface LoweredEntryIo {
  readonly module: ir.Module;
  /** Entry functions after lowering (no parameters, no result) and their stages */
  readonly entries: ReadonlyMap<ir.FnDecl, Stage>;
  readonly variables: ReadonlyMap<ir.GlobalVarDecl, IoVariable>;
  /** The entry functions this pass replaced, original to lowered */
  readonly copies: ReadonlyMap<ir.RootNode, ir.RootNode>;
}

const stages: Record<ir.StageAttributeNode, Stage> = {
  [ir.vertex]: 'vertex',
  [ir.fragment]: 'fragment',
  [ir.compute]: 'compute',
};

function attributeValue(attributes: readonly ir.AttributeNode[], kind: number): unknown {
  for (const attribute of attributes) {
    if (typeof attribute === 'object' && attribute[0] === kind) {
      return attribute[1];
    }
  }
  return undefined;
}

interface IoRecord {
  type: ir.TypeNode;
  attributes: readonly ir.AttributeNode[];
  output: Stage | undefined;
  input: Stage | undefined;
}

/**
 * Turns the inputs and outputs of entry functions into module-scope variables, for targets that
 * have no entry-point parameters and results (GLSL `in`/`out` variables, a CPU harness that sets
 * globals and calls `main`).
 *
 * - An entry function loses its parameters and result. A parameter that is one input becomes the
 *   input's variable (or what `options.builtin` gives); a struct parameter becomes a `let` of the
 *   struct, constructed from the variables of its members, at the top of the body.
 * - `return e` assigns the outputs and returns. A struct constructed in place assigns its
 *   arguments directly (they're in member order, which is evaluation order); any other struct value
 *   goes through a `let` first. The last statement of the body doesn't need the `return`.
 * - A vertex output and the fragment input at the same `@location` are one variable when the
 *   module has one vertex entry point, so that a target that declares both stages of a program
 *   names them the same.
 *
 * Builtins are left to the target: `options.builtin` gives the expression a target has for them.
 */
export function lowerEntryIo(module: ir.Module, options: EntryIoOptions = {}): LoweredEntryIo {
  const found: [ir.FnDecl, EntryPoint][] = [];
  for (const root of module.roots) {
    if (root[0] === ir.fnKind) {
      const entry = entryPointOf(root);
      if (entry) found.push([root, entry]);
    }
  }
  const entries = new Map<ir.FnDecl, Stage>();
  const records = new Map<ir.GlobalVarDecl, IoRecord>();
  if (found.length === 0) {
    return { module, entries, variables: records, copies: new Map() };
  }

  const linkVaryings = found.filter(([, entry]) => entry.stage === ir.vertex).length === 1;
  const varyings = new Map<number, ir.GlobalVarDecl>();

  function variable(io: EntryIo, stage: Stage, direction: Direction): ir.GlobalVarDecl {
    const location = attributeValue(io.attributes, ir.locationKind);
    if (direction === 'in' && stage === 'fragment' && typeof location === 'number') {
      const shared = varyings.get(location);
      if (shared) {
        (records.get(shared) as IoRecord).input = stage;
        return shared;
      }
    }
    const hint = options.hint?.(io, stage, direction) ?? io.member ?? io.param?.[2];
    const node: ir.GlobalVarDecl = [
      ir.globalVarKind,
      io.type,
      hint,
      undefined,
      io.attributes,
      'private',
      undefined,
    ];
    records.set(node, {
      type: io.type,
      attributes: io.attributes,
      output: direction === 'out' ? stage : undefined,
      input: direction === 'in' ? stage : undefined,
    });
    if (linkVaryings && direction === 'out' && stage === 'vertex' && typeof location === 'number') {
      varyings.set(location, node);
    }
    return node;
  }

  function lower(fn: ir.FnDecl, entry: EntryPoint): ir.FnDecl {
    const stage = stages[entry.stage];
    const accesses = new Map<EntryIo, ir.ExprNode>();
    const access = (io: EntryIo, direction: Direction): ir.ExprNode => {
      let result = accesses.get(io);
      if (result === undefined) {
        const builtin = attributeValue(io.attributes, ir.builtinKind);
        result =
          options.access?.(io, stage, direction) ??
          (typeof builtin === 'string'
            ? options.builtin?.(builtin, stage, direction, io.type)
            : undefined) ??
          variable(io, stage, direction);
        accesses.set(io, result);
      }
      return result;
    };

    const outputs = (value: ir.ExprNode): ir.StmtNode[] => {
      const outs = entry.outputs;
      if (outs.length === 1 && (outs[0] as EntryIo).member === undefined) {
        return [[ir.assignKind, '=', access(outs[0] as EntryIo, 'out'), value]];
      }
      // Out() zero-initializes every member, but has no operands to distribute.
      if (value[0] === ir.constructKind && value[1] === fn[1] && value[2].length === outs.length) {
        const args = value[2];
        return outs.map((io, i) => [ir.assignKind, '=', access(io, 'out'), args[i] as ir.ExprNode]);
      }
      const result: ir.LetDecl = [ir.letKind, value[1], 'out', value];
      return [
        result,
        ...outs.map(
          (io): ir.StmtNode => [
            ir.assignKind,
            '=',
            access(io, 'out'),
            [ir.memberKind, io.type, result, io.member as string],
          ],
        ),
      ];
    };

    // Statements that replace a `return e`, spliced into the enclosing block
    const returns = new Map<ir.Node, ir.StmtNode[]>();
    const rewriter = new Rewriter({
      pre(node, self) {
        if (isGlobalDecl(node)) {
          return node;
        }
        if (node[0] === ir.returnKind && node[1] !== undefined) {
          const statements = [...outputs(self.node(node[1])), [ir.returnKind, undefined]] as const;
          const replacement: ir.BlockNode = [ir.blockKind, statements];
          returns.set(replacement, [...statements]);
          return replacement;
        }
        return undefined;
      },
      post(node, mapped) {
        if (node[0] !== ir.blockKind) {
          return mapped;
        }
        const [, statements, attributes] = mapped as ir.BlockNode;
        if (!statements.some((s) => returns.has(s))) {
          return mapped;
        }
        const flat = statements.flatMap((s) => returns.get(s) ?? [s]);
        return attributes ? [ir.blockKind, flat, attributes] : [ir.blockKind, flat];
      },
    });

    const body: ir.StmtNode[] = [];
    for (const param of fn[3]) {
      const ios = entry.inputs.filter((io) => io.param === param);
      if (ios.length === 1 && (ios[0] as EntryIo).member === undefined) {
        rewriter.set(param, access(ios[0] as EntryIo, 'in'));
        continue;
      }
      const local: ir.LetDecl = [
        ir.letKind,
        param[1],
        param[2],
        [ir.constructKind, param[1], ios.map((io) => access(io, 'in'))],
      ];
      body.push(local);
      rewriter.set(param, local);
    }

    const [, statements, attributes] = fn[4];
    for (let i = 0; i < statements.length; i++) {
      const statement = statements[i] as ir.StmtNode;
      if (
        i === statements.length - 1 &&
        typeof statement === 'object' &&
        statement[0] === ir.returnKind &&
        statement[1] !== undefined
      ) {
        body.push(...outputs(rewriter.node(statement[1])));
      } else {
        body.push(rewriter.node(statement));
      }
    }

    const lowered: ir.FnDecl = [
      ir.fnKind,
      ir.voidType,
      fn[2],
      [],
      attributes ? [ir.blockKind, body, attributes] : [ir.blockKind, body],
      fn[5],
      [],
    ];
    const source = sourceOf(fn);
    return source ? withSource(lowered, source) : lowered;
  }

  // Vertex outputs first, so that fragment inputs find them
  const order = [...found].sort(
    ([, a], [, b]) => (a.stage === ir.vertex ? 0 : 1) - (b.stage === ir.vertex ? 0 : 1),
  );
  const replaced = new Map<ir.RootNode, ir.FnDecl>();
  for (const [fn, entry] of order) {
    const lowered = lower(fn, entry);
    replaced.set(fn, lowered);
    entries.set(lowered, stages[entry.stage]);
  }

  let externalHints = module.externalHints;
  for (const [fn, lowered] of replaced) {
    const hint = externalHints?.get(fn);
    if (hint !== undefined) {
      const copy = new Map(externalHints);
      copy.set(lowered, hint);
      externalHints = copy;
    }
  }
  return {
    module: {
      ...module,
      roots: module.roots.map((root) => replaced.get(root) ?? root),
      externalHints,
    },
    entries,
    variables: records,
    copies: replaced,
  };
}
