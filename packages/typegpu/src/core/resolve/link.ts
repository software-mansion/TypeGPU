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
import { type BindingTable, numberOnTable } from './bindingTable.ts';
import { bindingUseProbe, immediateUseProbe, layoutUseProbe } from './bindingUse.ts';
import { replaceExternalsInWgsl } from './externals.ts';
import { collectDeclarations, explicitRootProbe, rootsSnippet } from './moduleRoots.ts';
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
  /** The declarations its code references directly */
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
}

/** A complete, self-contained module produced from a link */
export interface LinkOutput {
  readonly code: string;
  /** The declarations in `code`, dependencies first */
  readonly declarations: readonly DeclarationRecord[];
  /** Indexed by group, with the link's group indices (holes for groups this output doesn't use) */
  readonly usedBindGroupLayouts: TgpuBindGroupLayout[];
  /** The link's catch-all group (shared by every output that uses it), preceded by its index */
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
  /** Layouts this request uses, at the linker's group indices */
  readonly usedBindGroupLayouts: TgpuBindGroupLayout[];
  /** The linker's catch-all group as of this request, if this request uses it */
  readonly catchall: [number, TgpuBindGroup] | undefined;
}

/**
 * **NOTE: This is an unstable API and may change in the future.**
 *
 * An append-only catalogue of linked declarations, for hosts that learn what they need over time
 * (and may assemble one shader out of pieces themselves).
 *
 * - A declaration is named the first time a request that reaches it commits, and keeps that name.
 * - `@group` indices and automatic `@binding` numbers are given the same way, and never change.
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
   * linker. Items must have been described. Their requirements (layouts, automatic bindings, the
   * immediate, logs) are the ones reported while generating them. For records, they're read off
   * the declarations of the output instead.
   */
  output(roots: readonly LinkRoot[]): LinkOutput;
  /** The declarations `item` (described earlier) resolved to */
  rootsOf(item: ResolvableObject): readonly DeclarationRecord[];
  recordOf(id: object): DeclarationRecord | undefined;
  /** Every record committed so far, in commit order (dependencies first) */
  readonly records: readonly DeclarationRecord[];
  /** The extensions the linker was created with. They never change. */
  readonly enables: readonly string[];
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

interface Generated {
  readonly roots: wgsir.GlobalDecl[];
  readonly probes: ProbeSets;
}

const declarationKeywords = new Set(['fn', 'struct', 'var', 'const', 'override', 'alias']);

/** Identifiers that raw text declares at module scope (`fn helper(`, `var<private> x`, ...) */
export function literalDeclarations(code: string): string[] {
  const names: string[] = [];
  let depth = 0;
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

function entryPointsOf(records: readonly DeclarationRecord[]): TgpuLink['entryPoints'] {
  const result: { stage: 'vertex' | 'fragment' | 'compute'; record: DeclarationRecord }[] = [];
  for (const record of records) {
    const decl = record.id as wgsir.GlobalDecl;
    if (decl[0] !== wgsir.fnKind) continue;
    const attributes = decl[5];
    if (attributes.includes(wgsir.vertex)) result.push({ stage: 'vertex', record });
    else if (attributes.includes(wgsir.fragment)) result.push({ stage: 'fragment', record });
    else if (
      attributes.some((a) => a === wgsir.compute || (a as readonly unknown[])[0] === wgsir.compute)
    )
      result.push({ stage: 'compute', record });
  }
  return result;
}

class LinkerImpl implements TgpuLinker {
  readonly target: ShaderTarget;
  readonly enables: readonly string[];
  readonly records: DeclarationRecord[] = [];

  readonly #options: TgpuLinkOptions;
  /** The generation cache of the linker, and the names its requests share */
  readonly #namespace: Namespace;
  readonly #shared: SharedNames;
  /** The `@group` and `@binding` numbers committed so far */
  #table: BindingTable | undefined;
  /** Everything in `#table` (see `usedBindGroupLayouts` and `catchall`), until it changes */
  #whole: ReturnType<typeof numberOnTable> | undefined;
  readonly #byId = new Map<object, DeclarationRecord>();
  readonly #order = new Map<DeclarationRecord, number>();
  /** Directives hoisted out of raw code. They aren't records, every output gets them. */
  readonly #directives: string[] = [];
  /** What each described item resolved to, and what its generation reported */
  readonly #items = new WeakMap<object, Generated>();
  readonly #immediates = new Map<object, TgpuImmediateVar>();
  readonly #logUses = new Set<LogUse>();
  /** The contexts of this linker's requests that are generating, outermost first */
  readonly #generating: ResolutionCtxImpl[] = [];
  #root: ExperimentalTgpuRoot | undefined;

  constructor(options: TgpuLinkOptions) {
    this.#options = options;
    this.target = options.target ?? wgslTarget;
    if (this.target.lowerRaw) {
      throw new Error('Targets that lower raw code are not supported by links yet.');
    }
    this.enables = [...new Set(options.enableExtensions)];
    this.#namespace = namespace({ names: options.names });
    this.#shared = this.#namespace[$internal].sharedNames as SharedNames;
  }

  /**
   * The item a request generates: every requested item in a probe frame of its own, so that the
   * requirements of each one can be told apart, followed by an optional template.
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
            for (const immediate of probes.get(immediateUseProbe)) {
              // A cache hit, which gives the variable's declaration
              collectDeclarations(ctx.resolve(immediate).value, (decl) =>
                immediates.set(decl, immediate),
              );
            }
            nodes.push(...itemNodes);
          }
          return rootsSnippet(
            nodes,
            request && replaceExternalsInWgsl(ctx, request.externals, request.template),
          );
        } finally {
          generating.pop();
        }
      },
      toString: () => '<root>',
    };
  }

  describe(items: readonly ResolvableObject[], request?: LinkerRequest): LinkDescription {
    const options = this.#options;
    const shared = this.#shared;
    // The request that is generating while this one runs, if any (e.g. a callback of the host
    // asked for a name). This one completes and commits first.
    const outer = this.#generating.at(-1);

    const root = tryFindRoot([...items, ...Object.values(request?.externals ?? {})]);
    if (root && this.#root && root !== this.#root) {
      throw new Error('A linker can only link the resources of one root.');
    }
    const generated = new Map<ResolvableObject, Generated>();
    const immediates = new Map<object, TgpuImmediateVar>();
    let numbered: BindingTable | undefined;
    const result = generate(
      this.#requestItem(items, request, generated, immediates),
      {
        namespace: this.#namespace,
        minify: false,
        enableExtensions: options.enableExtensions,
        config: options.config,
        target: this.target,
        root: root ?? this.#root,
        // Checked for each output instead
        manyImmediates: true,
      },
      shared.state,
      // Called once generation is done, so after every nested request has committed. A pin
      // that conflicts with a committed number throws here, before anything is committed.
      (probes, ownRoot) => {
        const result = numberOnTable(probes, ownRoot, this.#table);
        numbered = result.table;
        return result;
      },
    );

    const transaction = shared.begin();
    const state = transaction.state;
    // Identifiers spelled out by the host's own text are the host's. They're taken before the
    // generated names are given, and a clash with a name given earlier is an error.
    if (request) {
      const literal = literalDeclarations(request.template);
      for (const name of literal) {
        if (state.takenGlobalNames.has(name)) {
          throw new Error(
            `The template declares '${name}', which this linker already gave to another declaration.`,
          );
        }
      }
      for (const name of literal) state.takenGlobalNames.add(name);
    }
    const emitted: [decl: object, entry: FlattenedDeclaration, deps: readonly object[]][] = [];
    let tail = '';
    let rootDeps: readonly object[] = [];
    state.record = (decl, entry, deps) => {
      if (decl === undefined) {
        tail = entry.code;
        rootDeps = deps;
      } else {
        emitted.push([decl, entry, deps]);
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
    for (const [decl, entry] of emitted) {
      entries.add(entry);
      const record: DeclarationRecord = { id: decl, name: entry.name, code: entry.code, deps: [] };
      byId.set(decl, record);
      fresh.push(record);
    }
    for (let i = 0; i < fresh.length; i++) {
      const [decl, , deps] = emitted[i] as (typeof emitted)[number];
      const record = fresh[i] as DeclarationRecord;
      (record.deps as DeclarationRecord[]).push(...recordsOf(deps, decl));
      this.#order.set(record, this.records.length);
      this.records.push(record);
    }
    if (this.target.languageKey === 'wgsl') {
      for (const entry of flat.declarations) {
        if (!entries.has(entry) && !this.#directives.includes(entry.code)) {
          this.#directives.push(entry.code);
        }
      }
    }
    for (const [item, facts] of generated) {
      this.#items.set(item, facts);
      for (const use of facts.probes.get(logUseProbe)) this.#logUses.add(use);
    }
    for (const [decl, immediate] of immediates) this.#immediates.set(decl, immediate);

    const roots = recordsOf(rootDeps);
    if (outer) {
      // Whatever asked may spell the name out in its own code, where no reference tells that
      // the declaration is needed. It's needed wherever that code ends up, cached or not.
      for (const record of roots) {
        outer.report(explicitRootProbe, record.id as wgsir.GlobalDecl);
      }
    }
    const first = items[0] && generated.get(items[0])?.roots[0];
    return {
      entry: first && byId.get(first),
      roots,
      fresh,
      tail,
      usedBindGroupLayouts: result.usedBindGroupLayouts,
      catchall: result.catchall,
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

  output(roots: readonly LinkRoot[]): LinkOutput {
    const rootRecords: DeclarationRecord[] = [];
    const fromRecords: DeclarationRecord[] = [];
    const probes = new ProbeFrame();
    for (const root of roots) {
      const item = this.#items.get(root);
      if (item) {
        for (const decl of item.roots) {
          const record = this.#byId.get(decl);
          if (record) rootRecords.push(record);
        }
        for (const [probe, payloads] of item.probes.entries()) {
          for (const payload of payloads) probes.report(probe, payload);
        }
      } else if (this.#order.has(root as DeclarationRecord)) {
        rootRecords.push(root as DeclarationRecord);
        fromRecords.push(root as DeclarationRecord);
      } else {
        throw new Error(`${getName(root) ?? '<unnamed>'} is not part of this link`);
      }
    }
    const closure = this.#closureOf(rootRecords);
    const declarations = closure.filter((record) => !isDirective(record));

    const table = this.#table;
    const logGenerator = this.#root && this.#namespace[$internal].logGenerators.get(this.#root);
    const allLogs = logGenerator?.resourcesFor(this.#logUses);

    // What the variables of the records that were asked for directly are bound to
    const groupNodes = new Set<unknown>();
    const bindingNodes = new Set<unknown>();
    for (const record of this.#closureOf(fromRecords)) {
      const decl = record.id as wgsir.GlobalDecl;
      if (decl[0] !== wgsir.globalVarKind) continue;
      for (const attribute of decl[6]) {
        if (typeof attribute !== 'object') continue;
        if (attribute[0] === wgsir.groupKind) groupNodes.add(attribute);
        if (attribute[0] === wgsir.bindingKind) bindingNodes.add(attribute);
      }
    }
    const layouts = new Set(probes.get(layoutUseProbe));
    let logs = false;
    if (table) {
      for (const key of table.groups.keys()) {
        if (key !== catchallGroup && groupNodes.has(layoutGroups.get(key as TgpuBindGroupLayout))) {
          layouts.add(key as TgpuBindGroupLayout);
        }
      }
      for (const binding of table.fixed.keys()) {
        if (
          allLogs &&
          bindingNodes.has(binding.attribute) &&
          (binding.resource === allLogs.dataBuffer.buffer ||
            binding.resource === allLogs.indexBuffer.buffer)
        ) {
          logs = true;
        }
      }
    }
    const usedBindGroupLayouts: TgpuBindGroupLayout[] = [];
    for (const layout of layouts) {
      usedBindGroupLayouts[table?.groups.get(layout) as number] = layout;
    }
    const catchall =
      probes.get(bindingUseProbe).size > 0 || groupNodes.has(catchallGroup)
        ? this.#bindings().catchall
        : undefined;
    if (catchall) usedBindGroupLayouts[catchall[0]] = catchall[1].layout;

    // At most one immediate per module, so per output
    const usedImmediates = new Set(probes.get(immediateUseProbe));
    for (const record of closure) {
      const immediate = this.#immediates.get(record.id);
      if (immediate) usedImmediates.add(immediate);
    }
    if (usedImmediates.size > 1) {
      const [first, second] = [...usedImmediates] as [TgpuImmediateVar, TgpuImmediateVar];
      throw new Error(
        `Cannot use both immediate variables '${getName(first) ?? '<unnamed>'}' and '${
          getName(second) ?? '<unnamed>'
        }' in a single shader. At most one immediate variable is allowed per output.`,
      );
    }

    return {
      code: joinCode(this.header, declarations),
      declarations,
      usedBindGroupLayouts,
      catchall,
      logResources:
        logGenerator?.resourcesFor(probes.get(logUseProbe)) ?? (logs ? allLogs : undefined),
      usedImmediate: [...usedImmediates][0],
    };
  }

  rootsOf(item: ResolvableObject): readonly DeclarationRecord[] {
    const roots = this.#items.get(item)?.roots ?? [];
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

  /** One catch-all group object for as long as nothing is added to it */
  #bindings() {
    if (!this.#whole || this.#whole.table !== this.#table) {
      this.#whole = numberOnTable(new ProbeFrame(), this.#root, this.#table, true);
      // `numberOnTable` returns the table it was given when it adds nothing to it
      this.#table ??= this.#whole.table;
    }
    return this.#whole;
  }

  get usedBindGroupLayouts(): TgpuBindGroupLayout[] {
    return this.#bindings().usedBindGroupLayouts;
  }

  get catchall(): [number, TgpuBindGroup] | undefined {
    return this.#bindings().catchall;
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
export function link(items: ResolvableObject[], options: TgpuLinkOptions = {}): TgpuLink {
  const impl = new LinkerImpl(options);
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
