import { addRoots, generate, GenerationMemo, ResolutionCtxImpl } from '../../resolutionCtx.ts';
import * as ir from '../../wgsir/index.ts';
import { forEachChild } from '../../wgsir/meta.ts';
import { checkEnable, createFlattenState, type Target } from '../../wgsir/flatten/shared.ts';
import { wgslPrinter, wgslTarget } from '../../wgsir/flatten/wgsl.ts';
import { moduleBindings } from '../../tgsl/gen/moduleResources.ts';
import { rawTemplate } from '../../tgsl/gen/raw.ts';
import { onModule } from './moduleHook.ts';
import type { ProbeSets } from './probe.ts';
import {
  directiveProbe,
  disabledExtensionProbe,
  explicitRootProbe,
  immediateUseProbe,
  layoutUseProbe,
  type LogUse,
  logUseProbe,
  rawScopeProbe,
} from './effects.ts';
import { getName } from '../../shared/meta.ts';
import { $internal } from '../../shared/symbols.ts';
import {
  isBindGroupLayout,
  type TgpuBindGroup,
  type TgpuBindGroupLayout,
} from '../../tgpuBindGroupLayout.ts';
import { LogGeneratorImpl } from '../../tgsl/consoleLog/logGenerator.ts';
import type { LogGenerator, LogResources } from '../../tgsl/consoleLog/types.ts';
import type { ResolvableObject } from '../../types.ts';
import type { WgslEnableExtension } from '../../wgslExtensions.ts';
import type { TgpuImmediateVar } from '../immediate/immediateVar.ts';
import type { Configurable, ExperimentalTgpuRoot } from '../root/rootTypes.ts';
import {
  type BindingTable,
  catchallGroup,
  catchallOf,
  type ModuleGroups,
  numberOnTable,
} from './bindingTable.ts';
import { bindingUseProbe, type FixedBindingConfig } from './bindingUse.ts';
import { externalValues, tryFindRoot } from './tgpuResolve.ts';

/**
 * **NOTE: This is an unstable API and may change in the future.**
 *
 * One module-scope declaration of a link.
 */
export interface DeclarationRecord {
  /** Stable for the life of the link or linker */
  readonly id: object;
  /** The identifier it declares, `undefined` for declarations that don't declare one */
  readonly name: string | undefined;
  /** The declaration alone. Never contains directives (see `header`). */
  readonly code: string;
  /** Leading raw directives for hosts installing records individually. Also included in `header`. */
  readonly directives?: string;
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
  /**
   * **NOTE: This is an unstable API and may change in the future.**
   *
   * The link's flattening target. Defaults to WGSL.
   */
  unstable_target?: Target | undefined;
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
   * Pass this array to `output` to include the template's own directives. Two templates can
   * reference the same declarations and choose different diagnostic settings.
   */
  readonly roots: readonly DeclarationRecord[];
  /** Declarations this request was the first to name, dependencies first */
  readonly fresh: readonly DeclarationRecord[];
  /** The substituted template body. Leading directives are in the linker's header. */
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
  /** Distinct directives committed so far. Use output(roots) for one module’s header. */
  readonly header: string;
  /** Every layout committed so far, at its group index, plus the catch-all layout */
  readonly usedBindGroupLayouts: TgpuBindGroupLayout[];
  /** The catch-all group with every automatic binding committed so far */
  readonly catchall: [number, TgpuBindGroup] | undefined;
}

export interface TgpuLink extends LinkOutput {
  /** Every declaration of the link, dependencies first. `code` joins them all. */
  readonly records: readonly DeclarationRecord[];
  /** The directives of the entire link */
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
    const node = record.id as ir.RootNode;
    const attr =
      node[0] === ir.fnKind
        ? node[5].find(ir.isStageAttribute)
        : node[0] === ir.rawDeclKind &&
          node[4].find((part) => typeof part === 'number' && ir.isStageAttribute(part));
    const stage =
      attr === ir.vertex
        ? 'vertex'
        : attr === ir.fragment
          ? 'fragment'
          : attr === ir.compute
            ? 'compute'
            : undefined;
    if (stage) result.push({ stage, record });
  }
  return result;
}

/** Canonical spelling is the key so a raw comment doesn't cause a duplicate enable. */
interface Directive {
  key: string;
  text: string;
  rule?: string | undefined;
  extension?: string | undefined;
}

function printed(node: ir.DirectiveNode, module?: ir.Module): Directive {
  const key = wgslPrinter.directive(node);
  return {
    key,
    text: (module?.directiveComments?.get(node) ?? '') + key,
    extension: node[0] === ir.enableKind ? node[1] : undefined,
    rule: node[0] === ir.diagnosticKind ? node[2] : undefined,
  };
}

function header(directives: Iterable<Directive>, catalogue = false): string {
  const seen = new Set<string>();
  const rules = new Set<string>();
  let result = '';
  for (const { key, text, rule } of directives) {
    if (seen.has(key)) continue;
    seen.add(key);
    if (rule && !catalogue) {
      if (rules.has(rule))
        throw new Error(`Conflicting severities for diagnostic rule '${rule}' in one output.`);
      rules.add(rule);
    }
    result += text + '\n';
  }
  return result;
}

/** What a set of records needs */
interface Requirements {
  readonly usedBindGroupLayouts: TgpuBindGroupLayout[];
  readonly catchall: [number, TgpuBindGroup] | undefined;
  readonly immediates: Set<TgpuImmediateVar>;
  readonly logs: Set<LogUse>;
  readonly disabledExtensions: Set<string>;
}

class LinkerImpl implements TgpuLinker {
  readonly enables: readonly WgslEnableExtension[];
  readonly records: DeclarationRecord[] = [];

  readonly #options: TgpuLinkOptions;
  readonly #state;
  readonly #declared = new Set<string>();
  readonly #memo = new GenerationMemo();
  readonly #effects = new WeakMap<ir.RootNode, ProbeSets>();
  #generating: ResolutionCtxImpl | undefined;
  /** The `@group` and `@binding` numbers committed so far */
  #table: BindingTable | undefined;
  /** Catch-all groups by the automatic bindings they hold, and what makes those visible */
  readonly #catchalls = new Map<string, [number, TgpuBindGroup] | undefined>();
  readonly #byId = new Map<object, DeclarationRecord>();
  readonly #order = new Map<DeclarationRecord, number>();
  readonly #reserved = new Set<string>();
  readonly #base: Directive[];
  readonly #catalogue = new Map<string, Directive>();
  /** Template settings belong to a description, never to its shared dependencies. */
  readonly #directives = new WeakMap<
    DeclarationRecord | readonly LinkRoot[],
    readonly Directive[]
  >();
  /** The declarations each described item resolved to */
  readonly #items = new WeakMap<object, readonly DeclarationRecord[]>();
  #root: ExperimentalTgpuRoot | undefined;
  // Nested requests can reach the same root before the outer request commits.
  readonly #logGenerators = new WeakMap<ExperimentalTgpuRoot, LogGenerator>();
  readonly #logUses = new WeakMap<ir.RootNode, LogUse>();

  constructor(options: TgpuLinkOptions) {
    this.#options = { ...options };
    this.#state = createFlattenState(options.names);
    // A copy: the caller's array is theirs to change
    this.enables = [...new Set(options.enableExtensions)];
    this.#base =
      (options.unstable_target ?? wgslTarget).languageKey === 'wgsl'
        ? this.enables.map((name) => printed([ir.enableKind, name]))
        : [];
    for (const directive of this.#base) this.#catalogue.set(directive.key, directive);
    for (const name of options.reservedNames ?? []) {
      this.#state.fix(name);
      this.#reserved.add(name);
    }
  }

  #assertRoot(root: ExperimentalTgpuRoot | undefined) {
    if (root && this.#root && root !== this.#root) {
      throw new Error('A linker can only link the resources of one root.');
    }
  }

  /** Follow only reachable variables. A folded expression can report unused bindings. */
  #groups(roots: Iterable<ir.RootNode>, fixed: Set<FixedBindingConfig>): ModuleGroups {
    const layouts = new Set<TgpuBindGroupLayout>();
    const stack: ir.Node[] = [...roots];
    const seen = new Set<ir.Node>();
    let catchall = false;
    while (stack.length) {
      const node = stack.pop() as ir.Node;
      if (typeof node === 'number' || seen.has(node)) continue;
      seen.add(node);
      if (node[0] === ir.globalVarKind) {
        const effects = this.#effects.get(node);
        for (const layout of effects?.get(layoutUseProbe) ?? []) layouts.add(layout);
        for (const { binding } of effects?.get(bindingUseProbe) ?? []) {
          fixed.add(binding);
          catchall = true;
        }
      }
      forEachChild(node, (child) => stack.push(child));
      if (ir.isRoot(node)) {
        for (const extra of this.#effects.get(node)?.get(explicitRootProbe) ?? [])
          stack.push(extra);
      }
    }
    return { layouts, catchall };
  }

  describe(input: readonly ResolvableObject[], request?: LinkerRequest): LinkDescription {
    const items = [...input];
    const outer = this.#generating;
    let root = tryFindRoot([...items, ...externalValues(request?.externals ?? {})]);
    this.#assertRoot(root);
    const target = this.#options.unstable_target ?? wgslTarget;
    const logRoot = root ?? this.#root;
    let logGenerator = logRoot && this.#logGenerators.get(logRoot);
    if (!logGenerator && logRoot && target.languageKey === 'wgsl') {
      logGenerator = new LogGeneratorImpl(logRoot);
      this.#logGenerators.set(logRoot, logGenerator);
    }
    const ctx = new ResolutionCtxImpl(this.#memo, this.#effects);
    const itemRoots = new Map<ResolvableObject, Set<ir.RootNode>>();
    let template: ir.RawDecl | undefined;
    let generated: ir.Module;
    this.#generating = ctx;
    try {
      generated = generate(
        ctx,
        {
          root: root ?? this.#root,
          logGenerator,
          enableExtensions: this.enables,
          languageKey: target.languageKey,
          config: this.#options.config,
        },
        (roots) => {
          for (const item of items) {
            const own = new Set<ir.RootNode>();
            const [, effects] = ctx.collect(() => {
              if (isBindGroupLayout(item)) {
                for (const binding of Object.values(item[$internal]))
                  addRoots(own, ctx.resolve(binding));
              } else addRoots(own, ctx.resolve(item));
            });
            for (const node of effects.get(explicitRootProbe)) own.add(node);
            itemRoots.set(item, own);
            for (const node of own) roots.add(node);
          }
          if (request) {
            template = rawTemplate(ctx, request.template, request.externals);
            roots.add(template);
          }
        },
      );
    } finally {
      this.#generating = outer;
    }

    // Nested requests have committed. Number against that table, in first-use order.
    const fixed = new Set<FixedBindingConfig>();
    const all = this.#groups(generated.roots, fixed);
    const effects = ctx.rootEffects;
    const uses = [...effects.get(bindingUseProbe)].filter((use) => fixed.has(use.binding));
    const captured = tryFindRoot([...fixed].map((binding) => binding.resource));
    if (root && captured && root !== captured)
      throw new Error('A linker can only link the resources of one root.');
    root ??= captured;
    this.#assertRoot(root);
    const layouts = new Set(
      [...effects.get(layoutUseProbe)].filter((layout) => all.layouts.has(layout)),
    );
    for (const layout of all.layouts) layouts.add(layout);
    const table = numberOnTable(
      {
        layouts: [...layouts],
        fixed: uses.map((use) => use.binding),
        uses,
        modules:
          this.#options.groupsPer === 'item'
            ? request
              ? [all]
              : [...itemRoots.values()].map((roots) => this.#groups(roots, fixed))
            : undefined,
      },
      this.#table,
    );

    const state = this.#state.begin();
    const literals = new Set<string>();
    const prefixes = new Map<ir.RawDecl, Directive[]>();
    const owned = new Set<ir.DirectiveNode>();
    for (const { node, declared, directives } of effects.get(rawScopeProbe)) {
      if (node[0] === ir.rawDeclKind && directives?.length) {
        prefixes.set(
          node,
          directives.map((directive) => printed(directive, generated)),
        );
        for (const directive of directives) owned.add(directive);
      }
      if (node[0] !== ir.rawDeclKind || this.#byId.has(node)) continue;
      for (const name of declared) {
        if (this.#reserved.has(name)) {
          throw new Error(
            `${node === template ? 'The template' : 'A raw declaration'} declares '${name}', which is reserved by the host.`,
          );
        }
        if (state.isTaken(name) || this.#declared.has(name) || literals.has(name)) {
          throw new Error(
            `${node === template ? 'The template' : 'A raw declaration'} declares '${name}', which this linker already gave to another declaration.`,
          );
        }
        state.fix(name);
        literals.add(name);
      }
    }
    const module = { ...generated, namePriority: generated.roots, bindings: moduleBindings(table) };
    onModule?.(module, target.languageKey);
    const flat = target.flatten(module, state);
    // A non-WGSL target owns its directive syntax and may require a language preamble.
    const preamble =
      target.languageKey !== 'wgsl' && flat.directives.map((text) => ({ key: text, text }));
    const pending = new Map<ir.RootNode, DeclarationRecord>();
    const local = new Map<ir.RootNode, Directive[]>();
    let tail = '';
    const roots = new Set(generated.roots);
    for (const { node, name, code, deps, enables } of flat.declarations) {
      const prefix = node[0] === ir.rawDeclKind && prefixes.get(node);
      const directives: Directive[] = preamble || (prefix ? [...prefix] : []);
      // Inline snippets have no declaration. Their directives belong to the enclosing record.
      const inline = preamble ? undefined : node === template ? effects : this.#effects.get(node);
      for (const directive of inline?.get(directiveProbe) ?? []) {
        if (!owned.has(directive)) directives.push(printed(directive, generated));
      }
      if (target.languageKey === 'wgsl') {
        for (const extension of enables) directives.push(printed([ir.enableKind, extension]));
      }
      if (directives.length) local.set(node, directives);
      if (node === template) {
        roots.delete(node);
        tail = code;
        for (const dep of deps) roots.add(dep);
      } else {
        pending.set(node, {
          id: node,
          name,
          code,
          deps: [],
          ...(prefix && { directives: header(prefix).trimEnd() }),
        });
      }
    }
    const recordsOf = (nodes: Iterable<ir.RootNode>) => {
      const records: DeclarationRecord[] = [];
      for (const node of nodes) {
        const record = this.#byId.get(node) ?? pending.get(node);
        if (!record)
          throw new Error('The target did not return a record for a generated declaration');
        records.push(record);
      }
      return records;
    };
    for (const { node, deps, inferredTypes } of flat.declarations) {
      const record = pending.get(node);
      if (!record) continue;
      const direct = new Set(deps);
      // The IR includes a call's result type. Only the callee spells that type in WGSL.
      if (inferredTypes?.size) {
        for (const dep of recordsOf(deps)) {
          for (const child of dep.deps) {
            const type = child.id as ir.RootNode;
            if (type[0] === ir.structKind && inferredTypes.has(type)) direct.delete(type);
          }
        }
      }
      for (const extra of this.#effects.get(node)?.get(explicitRootProbe) ?? []) {
        if (
          extra !== node &&
          !deps.some((dep) => this.#effects.get(dep)?.get(explicitRootProbe).has(extra))
        )
          direct.add(extra);
      }
      (record.deps as DeclarationRecord[]).push(...recordsOf(direct));
    }

    const described = recordsOf(roots);
    const resolved = new Map<ResolvableObject, DeclarationRecord[]>();
    for (const [item, nodes] of itemRoots) resolved.set(item, recordsOf(nodes));
    const fresh = [...pending.values()];
    state.commit({ directives: false });
    for (const name of literals) this.#declared.add(name);
    this.#table = table;
    this.#root ??= root;
    for (const use of effects.get(logUseProbe)) this.#logUses.set(use.decl, use);
    for (const [node, directives] of local) {
      const owner = node === template ? described : pending.get(node);
      if (owner) this.#directives.set(owner, directives);
      for (const directive of directives) {
        if (directive.text !== directive.key || !this.#catalogue.has(directive.key))
          this.#catalogue.set(directive.key, directive);
      }
    }
    for (const record of fresh) {
      this.#byId.set(record.id, record);
      this.#order.set(record, this.records.length);
      this.records.push(record);
    }
    for (const record of fresh) {
      (record.deps as DeclarationRecord[]).sort(
        (a, b) => (this.#order.get(a) as number) - (this.#order.get(b) as number),
      );
    }
    for (const [item, records] of resolved) this.#items.set(item, records);
    for (const record of described) outer?.report(explicitRootProbe, record.id as ir.RootNode);

    let needs: Requirements | undefined;
    // A later request can widen visibility before this description is first read.
    const requirements = () => (needs ??= this.#requirementsOf(this.#closureOf(described), table));
    return {
      entry: items[0] && resolved.get(items[0])?.[0],
      roots: described,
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

  /** Every record `roots` reach, dependencies first */
  #closureOf(roots: readonly DeclarationRecord[]): DeclarationRecord[] {
    const seen = new Set<DeclarationRecord>();
    const stack = [...roots];
    while (stack.length > 0) {
      const record = stack.pop() as DeclarationRecord;
      if (seen.has(record)) continue;
      seen.add(record);
      stack.push(...record.deps);
    }
    return [...seen].toSorted(
      (a, b) => (this.#order.get(a) as number) - (this.#order.get(b) as number),
    );
  }

  /** Read off the declarations: the groups of their variables, their immediates, their logs */
  #requirementsOf(records: readonly DeclarationRecord[], table = this.#table): Requirements {
    const layouts = new Set<TgpuBindGroupLayout>();
    const fixed = new Set<FixedBindingConfig>();
    const immediates = new Set<TgpuImmediateVar>();
    const logs = new Set<LogUse>();
    const disabledExtensions = new Set<string>();
    for (const record of records) {
      const node = record.id as ir.RootNode;
      const effects = this.#effects.get(node);
      if (node[0] === ir.globalVarKind) {
        for (const layout of effects?.get(layoutUseProbe) ?? []) layouts.add(layout);
        for (const use of effects?.get(bindingUseProbe) ?? []) fixed.add(use.binding);
        for (const immediate of effects?.get(immediateUseProbe) ?? []) immediates.add(immediate);
      }
      for (const extension of effects?.get(disabledExtensionProbe) ?? []) {
        disabledExtensions.add(extension);
      }
      const log = this.#logUses.get(node);
      if (log) logs.add(log);
    }
    const usedBindGroupLayouts: TgpuBindGroupLayout[] = [];
    let catchall: [number, TgpuBindGroup] | undefined;
    if (table) {
      if (fixed.size > 0) {
        catchall = this.#catchallOf(table, (binding) => fixed.has(binding));
      }
      const entries: [TgpuBindGroupLayout, number][] = [...layouts].map((layout) => [
        layout,
        table.groups.get(layout) as number,
      ]);
      if (catchall) entries.unshift([catchall[1].layout, catchall[0]]);
      for (const [layout, idx] of entries) {
        const other = usedBindGroupLayouts[idx];
        if (other !== undefined) {
          // Only with `groupsPer: 'item'`
          throw new Error(
            `Bind group layouts '${getName(other) ?? '<unnamed>'}' and '${getName(layout) ?? '<unnamed>'}' both have the group index ${idx} in this link, and cannot be used by the same module. They were numbered for items that don't use both (see 'groupsPer').`,
          );
        }
        usedBindGroupLayouts[idx] = layout;
      }
    }
    return { usedBindGroupLayouts, catchall, immediates, logs, disabledExtensions };
  }

  /** The same group object for as long as its bindings and their visibility stay the same */
  #catchallOf(
    table = this.#table,
    include?: (binding: FixedBindingConfig) => boolean,
  ): [number, TgpuBindGroup] | undefined {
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
        rootRecords.push(...item);
      } else if (this.#order.has(root as DeclarationRecord)) {
        rootRecords.push(root as DeclarationRecord);
      } else {
        throw new Error(`${getName(root) ?? '<unnamed>'} is not part of this link`);
      }
    }
    const closure = this.#closureOf(rootRecords);
    const declarations = closure.filter((record) => record.code);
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

    const directives = [...this.#base, ...(this.#directives.get(roots) ?? [])];
    for (const record of closure) directives.push(...(this.#directives.get(record) ?? []));
    for (const { extension } of directives) {
      if (extension) checkEnable(needs.disabledExtensions, extension);
    }
    return {
      code: joinCode(header(directives), declarations),
      declarations,
      usedBindGroupLayouts: needs.usedBindGroupLayouts,
      catchall: needs.catchall,
      logResources: this.#root && this.#logGenerators.get(this.#root)?.resourcesFor(needs.logs),
      usedImmediate: [...needs.immediates][0],
    };
  }

  rootsOf(item: ResolvableObject): readonly DeclarationRecord[] {
    return this.#items.get(item) ?? [];
  }

  recordOf(id: object): DeclarationRecord | undefined {
    return this.#byId.get(id);
  }

  static recordDirectives(
    this: void,
    linker: TgpuLinker,
    record: DeclarationRecord,
  ): readonly Readonly<Directive>[] {
    const impl = linker as LinkerImpl;
    return impl.#directives.get(record) ?? [];
  }

  get header(): string {
    return header(this.#catalogue.values(), true);
  }

  get usedBindGroupLayouts(): TgpuBindGroupLayout[] {
    const layouts: TgpuBindGroupLayout[] = [];
    const catchall = this.catchall;
    for (const [key, idx] of this.#table?.groups ?? []) {
      if (key !== catchallGroup) layouts[idx] = key;
    }
    if (catchall) layouts[catchall[0]] = catchall[1].layout;
    return layouts;
  }

  get catchall(): [number, TgpuBindGroup] | undefined {
    return this.#catchallOf();
  }
}

/** Three's WGSL parser requires an explicit return type even on void functions. */
export function recordReturnsVoid(record: DeclarationRecord): boolean {
  const node = record.id as ir.RootNode;
  return (node[0] === ir.fnKind || node[0] === ir.rawDeclKind) && node[1] === ir.voidType;
}

/** For hosts that install individual declarations and assemble their own stage headers. */
export const recordDirectives = LinkerImpl.recordDirectives;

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
  const { roots } = impl.describe(items);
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
    // A render pipeline exposes its vertex stage first even if the fragment sorts before it.
    entryPoints: entryPointsOf([...new Set([...roots, ...records])]),
    rootsOf: (item) => impl.rootsOf(item),
    recordOf: (id) => impl.recordOf(id),
    output: (roots) => impl.output(roots),
  };
}
