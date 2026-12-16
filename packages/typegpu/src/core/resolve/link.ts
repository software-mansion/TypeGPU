import type { ResolvedSnippet } from '../../data/snippet.ts';
import {
  catchallGroup,
  generate,
  layoutGroups,
  type ResolutionCtxImpl,
} from '../../resolutionCtx.ts';
import { getName } from '../../shared/meta.ts';
import { $internal, $resolve } from '../../shared/symbols.ts';
import {
  isBindGroupLayout,
  type TgpuBindGroup,
  type TgpuBindGroupLayout,
} from '../../tgpuBindGroupLayout.ts';
import { logUseProbe } from '../../tgsl/consoleLog/logGenerator.ts';
import type { LogResources, LogUse } from '../../tgsl/consoleLog/types.ts';
import type { ResolvableObject, SelfResolvable } from '../../types.ts';
import { wgslTarget } from '../../wgsir/flattenWgsl.ts';
import * as wgsir from '../../wgsir/index.ts';
import { rawTokens } from '../../wgsir/rawTokens.ts';
import type { FlattenedDeclaration, ShaderTarget } from '../../wgsir/target.ts';
import type { WgslEnableExtension } from '../../wgslExtensions.ts';
import type { TgpuImmediateVar } from '../immediate/immediateVar.ts';
import type { Configurable, ExperimentalTgpuRoot } from '../root/rootTypes.ts';
import { type BindingTable, catchallOf, numberOnTable } from './bindingTable.ts';
import {
  bindingUseProbe,
  type FixedBindingConfig,
  immediateUseProbe,
  layoutUseProbe,
} from './bindingUse.ts';
import { replaceExternalsInWgsl } from './externals.ts';
import {
  collectDeclarations,
  explicitRootProbe,
  includedWith,
  rootsSnippet,
} from './moduleRoots.ts';
import { namespace, type Namespace, type SharedNames } from './namespace.ts';
import { ProbeFrame, type ProbeSets } from './probe.ts';
import { tryFindRoot } from './tgpuResolve.ts';

/**
 * **NOTE: This is an unstable API and may change in the future.**
 *
 * One module-scope declaration of a link, in the link's target language.
 */
export interface DeclarationRecord {
  /** The declaration's IR node. Stable for the life of the link or linker. */
  readonly id: object;
  /** The identifier it declares, `undefined` for declarations that don't declare one */
  readonly name: string | undefined;
  /** The declaration alone. Never contains directives (see `header`). */
  readonly code: string;
  /**
   * The declarations its code references directly, and the ones its generation asked to include
   * without a reference (`tgpu['~unstable'].declare`, a name it asked a linker for)
   */
  readonly deps: readonly DeclarationRecord[];
}

export interface TgpuLinkOptions {
  names?: 'strict' | 'random' | undefined;
  enableExtensions?: WgslEnableExtension[] | undefined;
  config?: ((cfg: Configurable) => Configurable) | undefined;
  /**
   * The language of the records. One per link, since a declaration has one spelling.
   * @default WGSL
   */
  target?: ShaderTarget | undefined;
  /**
   * Which bind group layouts need group indices of their own.
   * - `'link'`: all of them, so that any set of declarations can go into one module (a host
   *   that assembles one shader out of what it asks for).
   * - `'item'`: the ones used by the same item (and the catch-all group, if the item uses it).
   *   Layouts that no item uses together can share an index, which keeps every item within
   *   `maxBindGroups`, however many layouts the link has (one module per pipeline). An output
   *   that brings two such layouts together throws.
   * @default 'link'
   */
  groupsPer?: 'link' | 'item' | undefined;
  /** Identifiers the host declares itself in the modules it builds out of the records */
  reservedNames?: Iterable<string> | undefined;
}

/** A complete, self-contained module produced from a link */
export interface LinkOutput {
  readonly code: string;
  /** The declarations in `code`, dependencies first */
  readonly declarations: readonly DeclarationRecord[];
  /** Indexed by group, with the link's group indices (holes for groups this output doesn't use) */
  readonly usedBindGroupLayouts: TgpuBindGroupLayout[];
  /**
   * The automatic bindings of this output at the link's binding numbers, preceded by the index of
   * the link's catch-all group. Outputs with the same automatic bindings get the same group.
   */
  readonly catchall: [number, TgpuBindGroup] | undefined;
  readonly logResources: LogResources | undefined;
  readonly usedImmediate: TgpuImmediateVar | undefined;
}

export type LinkRoot = ResolvableObject | DeclarationRecord;

export interface LinkerRequest {
  /** Text of the host's, in which the names of `externals` are replaced with the linker's names */
  readonly template: string;
  readonly externals: Record<string, unknown>;
}

export interface LinkDescription {
  /**
   * The declaration the first item itself resolved to: a function's declaration, a variable's,
   * a struct's. `undefined` if it doesn't resolve to one (e.g. a numeric literal).
   */
  readonly entry: DeclarationRecord | undefined;
  /**
   * What the request's items and template reference directly, and what generation asked to
   * include: `tgpu['~unstable'].declare`, and everything described while the items were being
   * generated (so code that spells out a name it asked for gets the declaration too).
   */
  readonly roots: readonly DeclarationRecord[];
  /** Declarations this request was the first to name, dependencies first */
  readonly fresh: readonly DeclarationRecord[];
  /** The request's template with the linker's names substituted (empty without a template) */
  readonly tail: string;
  /** The layouts of the variables that `roots` reach, at the linker's group indices */
  readonly usedBindGroupLayouts: TgpuBindGroupLayout[];
  /** The automatic bindings that `roots` reach, see {@link LinkOutput.catchall} */
  readonly catchall: [number, TgpuBindGroup] | undefined;
}

/**
 * **NOTE: This is an unstable API and may change in the future.**
 *
 * An append-only catalogue of linked declarations, for hosts that learn what they need over time
 * (and may assemble one shader out of pieces themselves).
 *
 * - A declaration is named the first time a request that reaches it commits, and keeps that name.
 * - `@group` indices and automatic `@binding` numbers are given the same way, to the variables
 *   that end up declared (code that is folded away takes no number), and never change.
 * - Asking again changes nothing: there's no record of what has been "emitted". What is installed
 *   where belongs to the host.
 * - A request that throws commits nothing.
 * - A request that starts while another one is generating completes and commits first.
 */
export interface TgpuLinker {
  readonly target: ShaderTarget;
  /**
   * Generates and names whatever `items` (and `request.template`) need that the linker hasn't
   * named yet, and returns their records.
   */
  describe(items: readonly ResolvableObject[], request?: LinkerRequest): LinkDescription;
  /**
   * A complete module with exactly the closure of `roots`, with the names and numbers of the
   * linker. Items must have been described. What the module needs (layouts, the catch-all group,
   * the immediate, logs) is read off the declarations it contains, so it's the same whether a
   * declaration was asked for as an item or as a record.
   */
  output(roots: readonly LinkRoot[]): LinkOutput;
  /** The declarations `item` (described earlier) resolved to */
  rootsOf(item: ResolvableObject): readonly DeclarationRecord[];
  recordOf(id: object): DeclarationRecord | undefined;
  /** Every record committed so far, in commit order (dependencies first) */
  readonly records: readonly DeclarationRecord[];
  /** The extensions the linker was created with. They never change. */
  readonly enables: readonly WgslEnableExtension[];
  /** The directives of everything committed so far, which every output starts with */
  readonly header: string;
  /** Every layout committed so far, at its group index, plus the catch-all layout */
  readonly usedBindGroupLayouts: TgpuBindGroupLayout[];
  /** The catch-all group with every automatic binding committed so far */
  readonly catchall: [number, TgpuBindGroup] | undefined;
}

export interface TgpuLink extends LinkOutput {
  /** Every declaration of the link, dependencies first. `code` joins them all. */
  readonly records: readonly DeclarationRecord[];
  /** The directives every output of the link starts with */
  readonly header: string;
  /** Entry functions generated by TypeGPU, by stage */
  readonly entryPoints: readonly {
    stage: 'vertex' | 'fragment' | 'compute';
    record: DeclarationRecord;
  }[];
  /** The declarations `item` (one of the linked items) resolved to */
  rootsOf(item: ResolvableObject): readonly DeclarationRecord[];
  recordOf(id: object): DeclarationRecord | undefined;
  /** See {@link TgpuLinker.output} */
  output(roots: readonly LinkRoot[]): LinkOutput;
}

const declarationKeywords = new Set(['fn', 'struct', 'var', 'const', 'override', 'alias']);

/**
 * Identifiers that raw text declares at module scope: `fn helper(`, `var<private> x` in WGSL. In
 * other languages (C-like ones), a word that follows another word or `struct`, and is followed
 * by what ends a declarator: `float helper(`, `uniform sampler2D tex;`.
 */
export function literalDeclarations(code: string, languageKey = 'wgsl'): string[] {
  const names: string[] = [];
  let depth = 0;
  if (languageKey !== 'wgsl') {
    const word = /^[\p{XID_Start}_]/u;
    let previous = '';
    let candidate: string | undefined;
    for (const token of rawTokens(code)) {
      const text = token[0];
      if (depth === 0 && candidate !== undefined && /^[(;=,[{]$/.test(text)) {
        names.push(candidate);
      }
      candidate =
        depth === 0 && text !== '$' && word.test(text) && word.test(previous) ? text : undefined;
      if (text === '{' || text === '(' || text === '[') depth++;
      else if (text === '}' || text === ')' || text === ']') depth--;
      previous = text;
    }
    return names;
  }
  let pending = false;
  let angle = 0;
  for (const token of rawTokens(code)) {
    const text = token[0];
    if (text === '{' || text === '(' || text === '[') depth++;
    else if (text === '}' || text === ')' || text === ']') depth--;
    else if (depth === 0 && pending) {
      if (text === '<') angle++;
      else if (text === '>') angle--;
      else if (angle === 0 && text !== '$' && /^[\p{XID_Start}_]/u.test(text)) {
        names.push(text);
        pending = false;
      }
    } else if (depth === 0 && declarationKeywords.has(text)) {
      pending = true;
    }
  }
  return names;
}

function isDirective(record: DeclarationRecord) {
  return (record.id as wgsir.GlobalDecl)[0] === wgsir.directiveKind;
}

function joinCode(header: string, records: readonly DeclarationRecord[]): string {
  let code = '';
  for (const record of records) {
    if (record.code === '') continue;
    code += `${code === '' ? '' : '\n\n'}${record.code}`;
  }
  return header === '' ? code : `${header}\n${code}`;
}

type Stage = 'vertex' | 'fragment' | 'compute';

function stageOf(decl: wgsir.GlobalDecl): Stage | undefined {
  if (decl[0] === wgsir.fnKind) {
    for (const attribute of decl[5]) {
      const kind = typeof attribute === 'object' ? attribute[0] : attribute;
      if (kind === wgsir.vertex) return 'vertex';
      if (kind === wgsir.fragment) return 'fragment';
      if (kind === wgsir.compute) return 'compute';
    }
  } else if (decl[0] === wgsir.rawDeclKind) {
    // An entry function with a body written in WGSL. Its attributes are text before its name.
    for (const part of decl[3]) {
      if (part === decl) break;
      const stage = typeof part === 'string' && /@(vertex|fragment|compute)\b/.exec(part);
      if (stage) return stage[1] as Stage;
    }
  }
  return undefined;
}

function entryPointsOf(records: readonly DeclarationRecord[]): TgpuLink['entryPoints'] {
  const result: { stage: Stage; record: DeclarationRecord }[] = [];
  for (const record of records) {
    const stage = stageOf(record.id as wgsir.GlobalDecl);
    if (stage) result.push({ stage, record });
  }
  return result;
}

/** What a set of records needs from whoever compiles and binds them */
interface Requirements {
  readonly usedBindGroupLayouts: TgpuBindGroupLayout[];
  readonly catchall: [number, TgpuBindGroup] | undefined;
  readonly immediates: Set<TgpuImmediateVar>;
  readonly logs: LogUse[];
}

interface Generated {
  readonly roots: wgsir.GlobalDecl[];
  readonly probes: ProbeSets;
}

class LinkerImpl implements TgpuLinker {
  readonly target: ShaderTarget;
  readonly enables: readonly WgslEnableExtension[];
  readonly records: DeclarationRecord[] = [];

  readonly #options: TgpuLinkOptions;
  /** The generation cache of the linker, and the names its requests share */
  readonly #namespace: Namespace;
  readonly #shared: SharedNames;
  /** The `@group` and `@binding` numbers committed so far */
  #table: BindingTable | undefined;
  /** Catch-all groups by the automatic bindings they hold, and what makes those visible */
  readonly #catchalls = new Map<string, [number, TgpuBindGroup] | undefined>();
  /** By declaration, and by the declaration of the module that a target rewrote into it */
  readonly #byId = new Map<object, DeclarationRecord>();
  readonly #order = new Map<DeclarationRecord, number>();
  /** Directives hoisted out of raw code. They aren't records, every output gets them. */
  readonly #directives: string[] = [];
  /** The declarations each described item resolved to */
  readonly #items = new WeakMap<object, readonly object[]>();
  /** What a module has to provide when it contains a declaration */
  readonly #immediates = new Map<object, TgpuImmediateVar>();
  readonly #logs = new Map<object, LogUse>();
  /** The contexts of this linker's requests that are generating, outermost first */
  readonly #generating: ResolutionCtxImpl[] = [];
  #root: ExperimentalTgpuRoot | undefined;

  constructor(options: TgpuLinkOptions) {
    this.#options = options;
    this.target = options.target ?? wgslTarget;
    if (this.target.lowerRaw) {
      throw new Error('Targets that lower raw code are not supported by links yet.');
    }
    // A copy: the caller's array is theirs to change
    this.enables = [...new Set(options.enableExtensions)];
    this.#namespace = namespace({ names: options.names });
    this.#shared = this.#namespace[$internal].sharedNames as SharedNames;
    for (const name of options.reservedNames ?? []) {
      this.#shared.state.takenGlobalNames.add(name);
    }
  }

  /**
   * The item a request generates: every requested item in a probe frame of its own, so that the
   * declarations each one asked to include can be told apart, followed by an optional template.
   */
  #requestItem(
    items: readonly ResolvableObject[],
    request: LinkerRequest | undefined,
    generated: Map<ResolvableObject, Generated>,
    immediates: Map<object, TgpuImmediateVar>,
  ): SelfResolvable {
    const generating = this.#generating;
    return {
      [$internal]: true,
      [$resolve](ctx): ResolvedSnippet {
        const impl = ctx as ResolutionCtxImpl;
        generating.push(impl);
        try {
          const nodes: wgsir.Node[] = [];
          const [snippet, all] = impl.withOwnProbes(() => {
            for (const item of items) {
              const [itemNodes, probes] = impl.withOwnProbes(() =>
                // Support for: describe(layout)
                isBindGroupLayout(item)
                  ? Object.values(item[$internal]).map((binding) => ctx.resolve(binding).value)
                  : [ctx.resolve(item).value],
              );
              const roots: wgsir.GlobalDecl[] = [];
              const visit = (decl: wgsir.GlobalDecl) => {
                if (!roots.includes(decl)) roots.push(decl);
              };
              collectDeclarations(itemNodes, visit);
              for (const decl of probes.get(explicitRootProbe)) visit(decl);
              generated.set(item, { roots, probes });
              nodes.push(...itemNodes);
            }
            return rootsSnippet(
              nodes,
              request && replaceExternalsInWgsl(ctx, request.externals, request.template),
            );
          });
          for (const immediate of all.get(immediateUseProbe)) {
            // A cache hit, which gives the variable's declaration
            collectDeclarations(ctx.resolve(immediate).value, (decl) =>
              immediates.set(decl, immediate),
            );
          }
          return snippet;
        } finally {
          generating.pop();
        }
      },
      toString: () => '<root>',
    };
  }

  #assertRoot(root: ExperimentalTgpuRoot | undefined) {
    if (root && this.#root && root !== this.#root) {
      throw new Error('A linker can only link the resources of one root.');
    }
  }

  /**
   * Gives the probes of a request without what its module doesn't reach (code that was folded
   * away), so that only the bindings of declared variables are numbered. Declarations committed
   * earlier are numbered already.
   */
  #reached(module: Omit<wgsir.Module, 'bindings'>): (probes: ProbeSets) => ProbeFrame {
    const seen = new Set<unknown>();
    const stack: unknown[] = [module.roots, module.template];
    while (stack.length > 0) {
      const node = stack.pop();
      if (!Array.isArray(node) || seen.has(node) || this.#byId.has(node)) continue;
      seen.add(node);
      for (const child of node) stack.push(child);
    }
    // What has a number already is passed on: a pin is checked against it, and a binding
    // becomes visible to the stage that uses it now
    const table = this.#table;
    return (probes) => {
      const reached = new ProbeFrame();
      for (const layout of probes.get(layoutUseProbe)) {
        if (seen.has(layoutGroups.get(layout)) || table?.groups.has(layout)) {
          reached.report(layoutUseProbe, layout);
        }
      }
      for (const use of probes.get(bindingUseProbe)) {
        if (seen.has(use.binding.attribute) || table?.fixed.has(use.binding)) {
          reached.report(bindingUseProbe, use);
        }
      }
      return reached;
    };
  }

  describe(items: readonly ResolvableObject[], request?: LinkerRequest): LinkDescription {
    const options = this.#options;
    const shared = this.#shared;
    const languageKey = this.target.languageKey;
    // The request that is generating while this one runs, if any (e.g. a callback of the host
    // asked for a name). This one completes and commits first.
    const outer = this.#generating.at(-1);

    let root = tryFindRoot([...items, ...Object.values(request?.externals ?? {})]);
    this.#assertRoot(root);
    const generated = new Map<ResolvableObject, Generated>();
    const immediates = new Map<object, TgpuImmediateVar>();
    let numbered: BindingTable | undefined;
    let reported: ProbeSets = new ProbeFrame();
    const result = generate(
      this.#requestItem(items, request, generated, immediates),
      {
        namespace: this.#namespace,
        minify: false,
        enableExtensions: this.enables as WgslEnableExtension[],
        config: options.config,
        target: this.target,
        root: root ?? this.#root,
        // Checked for each output instead
        manyImmediates: true,
      },
      shared.state,
      // Called once generation is done, so after every nested request has committed. Whatever
      // throws here (another root, a pin that conflicts with a committed number) does so before
      // anything is committed.
      (probes, _root, module) => {
        reported = probes;
        // Resources captured by code aren't among the items
        root ??= tryFindRoot([...probes.get(bindingUseProbe)].map((use) => use.binding.resource));
        this.#assertRoot(root);
        const reached = this.#reached(module);
        const all = reached(probes);
        const numbering = numberOnTable(
          all,
          this.#table,
          options.groupsPer === 'item'
            ? // A template can reference anything, so it makes one module out of the request
              request
              ? [all]
              : [...generated.values()].map((item) => reached(item.probes))
            : undefined,
        );
        numbered = numbering.table;
        // The link reports what its records need itself
        return { bindings: numbering.bindings, usedBindGroupLayouts: [], catchall: undefined };
      },
    );

    const transaction = shared.begin();
    const state = transaction.state;
    // Identifiers spelled out by the host's own text are the host's, and so are the ones of
    // `tgpu['~unstable'].declare`. They're taken before the generated names are given, and a
    // clash with a name given earlier is an error.
    const literal = request ? literalDeclarations(request.template, languageKey) : [];
    const declares: string[] = [];
    for (const decl of reported.get(explicitRootProbe)) {
      if (decl[0] === wgsir.rawDeclKind && !decl[3].includes(decl) && !this.#byId.has(decl)) {
        const text = decl[3].map((part) => (typeof part === 'string' ? part : ' $ ')).join('');
        declares.push(...literalDeclarations(text, languageKey));
      }
    }
    for (const name of [...literal, ...declares]) {
      if (state.takenGlobalNames.has(name)) {
        throw new Error(
          `${literal.includes(name) ? 'The template' : 'A raw declaration'} declares '${name}', which this linker already gave to another declaration.`,
        );
      }
    }
    for (const name of [...literal, ...declares]) state.takenGlobalNames.add(name);

    const emitted: [
      decl: object,
      entry: FlattenedDeclaration,
      deps: readonly object[],
      source: object | undefined,
    ][] = [];
    let tail = '';
    let rootDeps: readonly object[] = [];
    state.record = (decl, entry, deps, source) => {
      if (decl === undefined) {
        tail = entry.code;
        rootDeps = deps;
      } else {
        emitted.push([decl, entry, deps, source]);
      }
    };
    const flat = this.target.flatten(result.module, state);
    transaction.commit();

    // Published: from here on, nothing throws
    this.#table = numbered;
    this.#root ??= root;
    const byId = this.#byId;
    const recordsOf = (decls: readonly object[], self?: object) => {
      const records: DeclarationRecord[] = [];
      for (const decl of decls) {
        const record = byId.get(decl);
        if (decl !== self && record && !records.includes(record)) records.push(record);
      }
      return records;
    };
    const fresh: DeclarationRecord[] = [];
    const entries = new Set<FlattenedDeclaration>();
    for (const [decl, entry, , source] of emitted) {
      entries.add(entry);
      const record: DeclarationRecord = { id: decl, name: entry.name, code: entry.code, deps: [] };
      byId.set(decl, record);
      if (source) byId.set(source, record);
      fresh.push(record);
    }
    for (let i = 0; i < fresh.length; i++) {
      const [decl, , deps, source] = emitted[i] as (typeof emitted)[number];
      const record = fresh[i] as DeclarationRecord;
      // With what its generation asked to include, which nothing in its code references
      const included = includedWith.get(source ?? decl);
      (record.deps as DeclarationRecord[]).push(
        ...recordsOf(included ? [...deps, ...included] : deps, decl).filter(
          (dep) => dep !== record,
        ),
      );
      this.#order.set(record, this.records.length);
      this.records.push(record);
    }
    if (languageKey === 'wgsl') {
      for (const entry of flat.declarations) {
        if (!entries.has(entry) && !this.#directives.includes(entry.code)) {
          this.#directives.push(entry.code);
        }
      }
    }
    for (const [item, { roots }] of generated) this.#items.set(item, roots);
    for (const [decl, immediate] of immediates) this.#immediates.set(decl, immediate);
    for (const use of reported.get(logUseProbe)) {
      if (use.decl) this.#logs.set(use.decl, use);
    }

    const roots = recordsOf(rootDeps);
    if (outer) {
      // Whatever asked may spell the name out in its own code, where no reference tells that
      // the declaration is needed. It's needed wherever that code ends up, cached or not.
      for (const record of roots) {
        outer.report(explicitRootProbe, record.id as wgsir.GlobalDecl);
      }
    }
    const first = items[0] && generated.get(items[0])?.roots[0];
    // Read off on demand: a host that binds nothing itself never asks
    let needs: Requirements | undefined;
    const requirements = () => (needs ??= this.#requirementsOf(this.#closureOf(roots)));
    return {
      entry: first && byId.get(first),
      roots,
      fresh,
      tail,
      get usedBindGroupLayouts() {
        return requirements().usedBindGroupLayouts;
      },
      get catchall() {
        return requirements().catchall;
      },
    };
  }

  /** Every record `roots` reach, in commit order (dependencies first) */
  #closureOf(roots: readonly DeclarationRecord[]): DeclarationRecord[] {
    const order = this.#order;
    const seen = new Set<DeclarationRecord>();
    const stack = [...roots];
    while (stack.length > 0) {
      const record = stack.pop() as DeclarationRecord;
      if (seen.has(record)) continue;
      seen.add(record);
      stack.push(...record.deps);
    }
    return [...seen].toSorted((a, b) => (order.get(a) as number) - (order.get(b) as number));
  }

  /** Read off the declarations: the groups of their variables, their immediates, their logs */
  #requirementsOf(records: readonly DeclarationRecord[]): Requirements {
    const table = this.#table;
    const attributes = new Set<unknown>();
    const immediates = new Set<TgpuImmediateVar>();
    const logs: LogUse[] = [];
    for (const record of records) {
      const decl = record.id as wgsir.GlobalDecl;
      const immediate = this.#immediates.get(decl);
      if (immediate) immediates.add(immediate);
      const log = this.#logs.get(decl);
      if (log) logs.push(log);
      if (decl[0] === wgsir.globalVarKind) {
        for (const attribute of decl[6]) attributes.add(attribute);
      }
    }
    const usedBindGroupLayouts: TgpuBindGroupLayout[] = [];
    let catchall: [number, TgpuBindGroup] | undefined;
    if (table) {
      for (const [key, idx] of table.groups) {
        if (!attributes.has(key === catchallGroup ? key : layoutGroups.get(key as never))) {
          continue;
        }
        if (key === catchallGroup) {
          catchall = this.#catchallOf((binding) => attributes.has(binding.attribute));
        }
        const layout = key === catchallGroup ? catchall?.[1].layout : key;
        const other = usedBindGroupLayouts[idx];
        if (other !== undefined) {
          // Only with `groupsPer: 'item'`
          throw new Error(
            `Bind group layouts '${getName(other) ?? '<unnamed>'}' and '${getName(layout) ?? '<unnamed>'}' both have the group index ${idx} in this link, and cannot be used by the same module. They were numbered for items that don't use both (see 'groupsPer').`,
          );
        }
        usedBindGroupLayouts[idx] = layout as TgpuBindGroupLayout;
      }
    }
    return { usedBindGroupLayouts, catchall, immediates, logs };
  }

  /** The same group object for as long as its bindings and their visibility stay the same */
  #catchallOf(
    include?: (binding: FixedBindingConfig) => boolean,
  ): [number, TgpuBindGroup] | undefined {
    const table = this.#table;
    if (!table) return undefined;
    let key = '';
    for (const [binding, idx] of table.fixed) {
      if (include && !include(binding)) continue;
      let uses = 0;
      for (const use of table.uses) if (use.binding === binding) uses++;
      key += `${idx}:${uses},`;
    }
    if (!this.#catchalls.has(key)) {
      this.#catchalls.set(key, key === '' ? undefined : catchallOf(table, this.#root, include));
    }
    return this.#catchalls.get(key);
  }

  output(roots: readonly LinkRoot[]): LinkOutput {
    const rootRecords: DeclarationRecord[] = [];
    for (const root of roots) {
      const item = this.#items.get(root);
      if (item) {
        for (const decl of item) {
          const record = this.#byId.get(decl);
          if (record) rootRecords.push(record);
        }
      } else if (this.#order.has(root as DeclarationRecord)) {
        rootRecords.push(root as DeclarationRecord);
      } else {
        throw new Error(`${getName(root) ?? '<unnamed>'} is not part of this link`);
      }
    }
    const closure = this.#closureOf(rootRecords);
    const declarations = closure.filter((record) => !isDirective(record));
    const needs = this.#requirementsOf(closure);

    // At most one immediate per module, so per output
    if (needs.immediates.size > 1) {
      const [first, second] = [...needs.immediates] as [TgpuImmediateVar, TgpuImmediateVar];
      throw new Error(
        `Cannot use both immediate variables '${getName(first) ?? '<unnamed>'}' and '${
          getName(second) ?? '<unnamed>'
        }' in a single shader. At most one immediate variable is allowed per output.`,
      );
    }

    const logGenerator = this.#root && this.#namespace[$internal].logGenerators.get(this.#root);
    return {
      code: joinCode(this.header, declarations),
      declarations,
      usedBindGroupLayouts: needs.usedBindGroupLayouts,
      catchall: needs.catchall,
      logResources: logGenerator?.resourcesFor(needs.logs),
      usedImmediate: [...needs.immediates][0],
    };
  }

  rootsOf(item: ResolvableObject): readonly DeclarationRecord[] {
    const roots = this.#items.get(item) ?? [];
    return roots.map((decl) => this.#byId.get(decl)).filter((record) => record !== undefined);
  }

  recordOf(id: object): DeclarationRecord | undefined {
    return this.#byId.get(id);
  }

  get header(): string {
    let header = '';
    for (const extension of this.enables) header += `enable ${extension};\n`;
    for (const directive of this.#directives) header += `${directive}\n`;
    for (const record of this.records) {
      if (isDirective(record)) header += `${record.code}\n`;
    }
    return header;
  }

  get usedBindGroupLayouts(): TgpuBindGroupLayout[] {
    const layouts: TgpuBindGroupLayout[] = [];
    const catchall = this.catchall;
    for (const [key, idx] of this.#table?.groups ?? []) {
      if (key !== catchallGroup) layouts[idx] = key as TgpuBindGroupLayout;
    }
    if (catchall) layouts[catchall[0]] = catchall[1].layout;
    return layouts;
  }

  get catchall(): [number, TgpuBindGroup] | undefined {
    return this.#catchallOf();
  }
}

/**
 * **NOTE: This is an unstable API and may change in the future.**
 *
 * Creates a {@link TgpuLinker}: a link that grows over time, for hosts that learn what they need
 * as they go.
 */
export function linker(options: TgpuLinkOptions = {}): TgpuLinker {
  return new LinkerImpl(options);
}

/**
 * **NOTE: This is an unstable API and may change in the future.**
 *
 * Generates `items` and links them in one naming and numbering pass. Every output of the link
 * ({@link TgpuLink.output}) is a complete module that agrees with every other on names and
 * `@group`/`@binding` numbers, so pipelines can share bind groups, and outputs can be compiled
 * separately (e.g. one per pipeline, or one per stage).
 */
export function link(input: ResolvableObject[], options: TgpuLinkOptions = {}): TgpuLink {
  const impl = new LinkerImpl(options);
  // A copy: the outputs are computed when they're first read
  const items = [...input];
  impl.describe(items);
  const records = impl.records;
  // Everything at once. It may not be a valid module (e.g. two outputs with an immediate each).
  let all: LinkOutput | undefined;
  const whole = () => (all ??= impl.output(items));
  return {
    get code() {
      return whole().code;
    },
    get declarations() {
      return whole().declarations;
    },
    get usedBindGroupLayouts() {
      return whole().usedBindGroupLayouts;
    },
    get catchall() {
      return whole().catchall;
    },
    get logResources() {
      return whole().logResources;
    },
    get usedImmediate() {
      return whole().usedImmediate;
    },
    records,
    header: impl.header,
    entryPoints: entryPointsOf(records),
    rootsOf: (item) => impl.rootsOf(item),
    recordOf: (id) => impl.recordOf(id),
    output: (roots) => impl.output(roots),
  };
}
