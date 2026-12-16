import { snip, type ResolvedSnippet } from '../../data/snippet.ts';
import { Void } from '../../data/wgslTypes.ts';
import { ResolutionCtxImpl } from '../../resolutionCtx.ts';
import { getName } from '../../shared/meta.ts';
import { $internal, $resolve } from '../../shared/symbols.ts';
import {
  bindGroupLayout,
  isBindGroupLayout,
  type TgpuBindGroup,
  TgpuBindGroupImpl,
  type TgpuBindGroupLayout,
} from '../../tgpuBindGroupLayout.ts';
import { LogGeneratorImpl } from '../../tgsl/consoleLog/logGenerator.ts';
import type { LogResources } from '../../tgsl/consoleLog/types.ts';
import type { ShaderGenerator } from '../../tgsl/shaderGenerator.ts';
import type { ResolvableObject, SelfResolvable } from '../../types.ts';
import type { WgslEnableExtension } from '../../wgslExtensions.ts';
import type { TgpuImmediateVar } from '../immediate/immediateVar.ts';
import { ConfigurableImpl } from '../root/configurableImpl.ts';
import type { Configurable, ExperimentalTgpuRoot } from '../root/rootTypes.ts';
import {
  type BindingUse,
  bindingUseProbe,
  type FixedBindingConfig,
  layoutEntryForUses,
} from './bindingUse.ts';
import { replaceExternalsInWgsl } from './externals.ts';
import {
  type CapturedDeclaration,
  type EntryFrame,
  explicitRootProbe,
  type LinkEntry,
  type LinkHooks,
  type LinkJournal,
  layoutUseProbe,
} from './linkCapture.ts';
import { namespace, type Namespace } from './namespace.ts';
import type { ProbeSets } from './probe.ts';
import { tryFindRoot } from './tgpuResolve.ts';

/**
 * **NOTE: This is an unstable API and may change in the future.**
 *
 * One module-scope declaration of a link, in WGSL.
 */
export interface DeclarationRecord {
  /** Stable for the life of the link or linker (on the string generator: the captured declaration) */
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
   * Creates the code generator of each request (a generator serves one resolution). On the
   * string generator this is what decides the language, e.g. GLSL with `@typegpu/gl`.
   */
  unstable_shaderGenerator?: (() => ShaderGenerator) | undefined;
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
   * What the request's items and template reference directly, and everything described while
   * the items were being generated (so code that spells out a name it asked for gets the
   * declaration too).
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
  describe(items: readonly ResolvableObject[], request?: LinkerRequest): LinkDescription;
  output(roots: readonly LinkRoot[]): LinkOutput;
  rootsOf(item: ResolvableObject): readonly DeclarationRecord[];
  recordOf(id: object): DeclarationRecord | undefined;
  readonly records: readonly DeclarationRecord[];
  readonly enables: readonly string[];
  readonly header: string;
  readonly usedBindGroupLayouts: TgpuBindGroupLayout[];
  readonly catchall: [number, TgpuBindGroup] | undefined;
}

export interface TgpuLink extends LinkOutput {
  readonly records: readonly DeclarationRecord[];
  readonly header: string;
  /** Entry functions, by stage */
  readonly entryPoints: readonly {
    stage: 'vertex' | 'fragment' | 'compute';
    record: DeclarationRecord;
  }[];
  rootsOf(item: ResolvableObject): readonly DeclarationRecord[];
  recordOf(id: object): DeclarationRecord | undefined;
  output(roots: readonly LinkRoot[]): LinkOutput;
}

/** What a record needs from the module, read off its text when it was committed */
interface RecordFacts {
  readonly layouts: readonly TgpuBindGroupLayout[];
  readonly fixed: readonly FixedBindingConfig[];
  readonly immediate: TgpuImmediateVar | undefined;
}

const catchallKey = Symbol('catchall');
const groupPlaceholder = /#LINK_GROUP_(\d+)#/g;
const bindingPlaceholder = /#LINK_BINDING_(\d+)#/g;
const catchallPlaceholder = '#CATCHALL#';

const declarationKeywords = new Set(['fn', 'struct', 'var', 'const', 'override', 'alias']);
const tokenPattern =
  /\/\/[^\n]*|\/\*[\s\S]*?\*\/|([\p{XID_Start}_][\p{XID_Continue}]*)|\d[\w.]*|(\S)/gu;

/** Identifiers that raw text declares at module scope (`fn helper(`, `var<private> x`, ...) */
export function literalDeclarations(code: string): string[] {
  const names: string[] = [];
  let depth = 0;
  let pending = false;
  let angle = 0;
  for (const match of code.matchAll(tokenPattern)) {
    const text = match[1] ?? match[2];
    if (text === undefined) continue;
    if (text === '{' || text === '(' || text === '[') depth++;
    else if (text === '}' || text === ')' || text === ']') depth--;
    else if (depth === 0 && pending) {
      if (text === '<') angle++;
      else if (text === '>') angle--;
      else if (angle === 0 && match[1] !== undefined) {
        names.push(text);
        pending = false;
      }
    } else if (depth === 0 && declarationKeywords.has(text)) {
      pending = true;
    }
  }
  return names;
}

/** The declarations an entry stands for: its own, or what it passes through (slots, lazies, ...) */
function exportsOf(
  entries: readonly LinkEntry[],
  out: CapturedDeclaration[] = [],
  seen = new Set<LinkEntry>(),
): CapturedDeclaration[] {
  for (const entry of entries) {
    if (seen.has(entry)) continue;
    seen.add(entry);
    if (entry.own.length > 0) {
      for (const decl of entry.own) {
        if (!out.includes(decl)) out.push(decl);
      }
    } else {
      exportsOf(entry.reached, out, seen);
    }
  }
  return out;
}

function frameExports(frame: EntryFrame): CapturedDeclaration[] {
  return frame.own.length > 0 ? [...frame.own] : exportsOf(frame.reached);
}

function joinCode(header: string, records: readonly DeclarationRecord[]): string {
  let code = '';
  for (const record of records) {
    if (record.code === '') continue;
    code += `${code === '' ? '' : '\n\n'}${record.code}`;
  }
  return header === '' ? code : `${header}\n${code}`;
}

const stagePattern = /^@(vertex|fragment|compute)\b/;

function entryPointsOf(records: readonly DeclarationRecord[]): TgpuLink['entryPoints'] {
  const result: { stage: 'vertex' | 'fragment' | 'compute'; record: DeclarationRecord }[] = [];
  for (const record of records) {
    const stage = stagePattern.exec(record.code)?.[1] as 'vertex' | 'fragment' | 'compute';
    if (stage) result.push({ stage, record });
  }
  return result;
}

class LinkerImpl implements TgpuLinker {
  readonly enables: readonly string[];
  readonly records: DeclarationRecord[] = [];

  readonly #options: TgpuLinkOptions;
  /** The generation cache of the linker, and the names its requests share */
  readonly #namespace: Namespace;
  readonly #byId = new Map<object, DeclarationRecord>();
  readonly #order = new Map<DeclarationRecord, number>();
  readonly #facts = new Map<DeclarationRecord, RecordFacts>();
  /** The records each described item resolved to */
  readonly #items = new WeakMap<object, DeclarationRecord[]>();
  /** Names of committed records, and identifiers reserved by templates. Never given back. */
  readonly #committedNames = new Set<string>();
  /** The contexts of this linker's requests that are generating, outermost first */
  readonly #generating: ResolutionCtxImpl[] = [];
  #root: ExperimentalTgpuRoot | undefined;
  #logGenerator: LogGeneratorImpl | undefined;
  #seq = 0;

  // Placeholders, shared by every context of the linker
  readonly #layoutPlaceholders = new Map<TgpuBindGroupLayout, string>();
  readonly #placeholderLayouts: TgpuBindGroupLayout[] = [];
  readonly #placeholderBindings: FixedBindingConfig[] = [];

  // The committed numbering
  #groups = new Map<TgpuBindGroupLayout | typeof catchallKey, number>();
  #fixed = new Map<FixedBindingConfig, number>();
  #uses: BindingUse[] = [];
  #whole: { size: number; uses: number; catchall: [number, TgpuBindGroup] } | undefined;

  constructor(options: TgpuLinkOptions) {
    this.#options = options;
    this.enables = [...new Set(options.enableExtensions)];
    this.#namespace = namespace({ names: options.names });
  }

  #hooks(journal: LinkJournal): LinkHooks {
    return {
      journal,
      layoutPlaceholder: (layout) => {
        let placeholder = this.#layoutPlaceholders.get(layout);
        if (!placeholder) {
          placeholder = `#LINK_GROUP_${this.#placeholderLayouts.length}#`;
          this.#placeholderLayouts.push(layout);
          this.#layoutPlaceholders.set(layout, placeholder);
        }
        return placeholder;
      },
      fixedPlaceholder: (config) => {
        this.#placeholderBindings.push(config);
        return `#LINK_BINDING_${this.#placeholderBindings.length - 1}#`;
      },
      logGenerator: (root) => {
        if (!root) return undefined;
        this.#logGenerator ??= new LogGeneratorImpl(root);
        return this.#logGenerator;
      },
      nextSeq: () => this.#seq++,
    };
  }

  #rollback(journal: LinkJournal) {
    for (const undo of journal.undo.toReversed()) undo();
    const taken = this.#namespace[$internal].takenGlobalIdentifiers;
    for (const name of journal.names) {
      if (!this.#committedNames.has(name)) taken.delete(name);
    }
  }

  describe(items: readonly ResolvableObject[], request?: LinkerRequest): LinkDescription {
    // The request that is generating while this one runs, if any (e.g. a callback of the host
    // asked for a name). This one completes and commits first.
    const outer = this.#generating.at(-1);
    const root = tryFindRoot([...items, ...Object.values(request?.externals ?? {})]);
    if (root && this.#root && root !== this.#root) {
      throw new Error('A linker can only link the resources of one root.');
    }

    const journal: LinkJournal = { names: [], entries: [], undo: [] };
    const taken = this.#namespace[$internal].takenGlobalIdentifiers;
    try {
      // Identifiers spelled out by the host's own text are the host's. They're taken before the
      // generated names are given, and a clash with a name given earlier is an error.
      if (request) {
        const literal = literalDeclarations(request.template);
        for (const name of literal) {
          if (taken.has(name)) {
            throw new Error(
              `The template declares '${name}', which this linker already gave to another declaration.`,
            );
          }
        }
        for (const name of literal) {
          journal.names.push(name);
          taken.add(name);
        }
      }

      const ctx = new ResolutionCtxImpl({
        namespace: this.#namespace,
        minify: false,
        enableExtensions: this.#options.enableExtensions,
        root: root ?? this.#root,
        shaderGenerator: this.#options.unstable_shaderGenerator?.(),
        link: this.#hooks(journal),
      });
      const generated = new Map<ResolvableObject, { frame: EntryFrame; probes: ProbeSets }>();
      let template: { frame: EntryFrame; probes: ProbeSets; value: string } | undefined;
      const generating = this.#generating;
      const requestItem: SelfResolvable = {
        [$internal]: true,
        [$resolve](c): ResolvedSnippet {
          generating.push(ctx);
          try {
            for (const item of items) {
              const captured = ctx.captureLink(() => {
                // Support for: describe([layout])
                if (isBindGroupLayout(item)) {
                  for (const binding of Object.values(item[$internal])) c.resolve(binding);
                } else {
                  c.resolve(item);
                }
              });
              generated.set(item, captured);
            }
            if (request) {
              template = ctx.captureLink(() =>
                replaceExternalsInWgsl(c, request.externals, request.template),
              );
            }
            return snip('', Void, 'runtime');
          } finally {
            generating.pop();
          }
        },
        toString: () => '<root>',
      };
      const config = this.#options.config;
      if (config) {
        ctx.withSlots(config(new ConfigurableImpl([])).bindings, () => ctx.resolve(requestItem));
      } else {
        ctx.resolve(requestItem);
      }

      const fresh = this.#commit(journal, ctx.rootProbes, [
        ...[...generated.values()].map(({ frame }) => frame),
        ...(template ? [template.frame] : []),
      ]);
      this.#root ??= root;

      // Published: from here on, nothing throws
      const recordsOf = (decls: readonly CapturedDeclaration[]) =>
        decls.map((decl) => this.#byId.get(decl) as DeclarationRecord);
      const rootsOf = (frame: EntryFrame, probes: ProbeSets) => {
        const roots = recordsOf(frameExports(frame));
        for (const record of probes.get(explicitRootProbe) as ReadonlySet<DeclarationRecord>) {
          if (!roots.includes(record)) roots.push(record);
        }
        return roots;
      };
      const roots: DeclarationRecord[] = [];
      for (const [item, { frame, probes }] of generated) {
        const itemRoots = rootsOf(frame, probes);
        this.#items.set(item, itemRoots);
        for (const record of itemRoots) if (!roots.includes(record)) roots.push(record);
      }
      if (template) {
        for (const record of rootsOf(template.frame, template.probes)) {
          if (!roots.includes(record)) roots.push(record);
        }
      }
      if (outer) {
        // Whatever asked may spell the name out in its own code, where no reference tells that
        // the declaration is needed. It's needed wherever that code ends up, cached or not.
        for (const record of roots) outer.report(explicitRootProbe, record);
      }

      const first = items[0] && generated.get(items[0]);
      const requirements = this.#requirements(this.#closureOf(roots));
      return {
        entry: first && recordsOf(frameExports(first.frame))[0],
        roots,
        fresh,
        tail: template?.value ?? '',
        usedBindGroupLayouts: requirements.usedBindGroupLayouts,
        catchall: requirements.catchall,
      };
    } catch (error) {
      this.#rollback(journal);
      throw error;
    }
  }

  /**
   * Numbers and records every declaration the request generated or reached that isn't committed
   * yet (including what an outer request that is still generating made, if this one reaches it).
   * Throws before changing anything.
   */
  #commit(
    journal: LinkJournal,
    probes: ProbeSets,
    frames: readonly EntryFrame[],
  ): DeclarationRecord[] {
    const pending: LinkEntry[] = [];
    const seen = new Set<LinkEntry>();
    const visit = (entry: LinkEntry) => {
      if (entry.committed || seen.has(entry)) return;
      seen.add(entry);
      for (const reached of entry.reached) visit(reached);
      pending.push(entry);
    };
    for (const entry of journal.entries) visit(entry);
    for (const frame of frames) for (const entry of frame.reached) visit(entry);

    const ownerOf = new Map<CapturedDeclaration, LinkEntry>();
    for (const entry of pending) for (const decl of entry.own) ownerOf.set(decl, entry);
    const decls = [...ownerOf.keys()].toSorted((a, b) => a.seq - b.seq);

    // Numbering, on copies of the committed tables
    const groups = new Map(this.#groups);
    const fixed = new Map(this.#fixed);
    const layouts = [...(probes.get(layoutUseProbe) as ReadonlySet<TgpuBindGroupLayout>)];
    const placeholdersOf = (code: string) => {
      const declLayouts: TgpuBindGroupLayout[] = [];
      for (const match of code.matchAll(groupPlaceholder)) {
        const layout = this.#placeholderLayouts[Number(match[1])] as TgpuBindGroupLayout;
        if (!declLayouts.includes(layout)) declLayouts.push(layout);
      }
      const declFixed: FixedBindingConfig[] = [];
      for (const match of code.matchAll(bindingPlaceholder)) {
        declFixed.push(this.#placeholderBindings[Number(match[1])] as FixedBindingConfig);
      }
      return { layouts: declLayouts, fixed: declFixed };
    };
    const placeholders = new Map(decls.map((decl) => [decl, placeholdersOf(decl.code)]));
    for (const { layouts: declLayouts } of placeholders.values()) {
      for (const layout of declLayouts) if (!layouts.includes(layout)) layouts.push(layout);
    }

    const taken = new Set(groups.values());
    for (const layout of layouts) {
      if (layout.index === undefined || groups.has(layout)) continue;
      if (taken.has(layout.index)) {
        let other = 'the catch-all group';
        for (const [key, idx] of groups) {
          if (idx === layout.index && key !== catchallKey) other = getName(key) ?? '<unnamed>';
        }
        throw new Error(
          `Bind group layouts '${other}' and '${getName(layout) ?? '<unnamed>'}' are both used by the shader, and both have the group index ${layout.index} (set with '.$idx()').`,
        );
      }
      groups.set(layout, layout.index);
      taken.add(layout.index);
    }
    for (const { fixed: declFixed } of placeholders.values()) {
      for (const config of declFixed) if (!fixed.has(config)) fixed.set(config, fixed.size);
    }
    let next = 0;
    const nextFree = () => {
      while (taken.has(next)) next++;
      taken.add(next);
      return next;
    };
    // Retrieving the catch-all binding index first, because it's inherently
    // the least swapped bind group (fixed and cannot be swapped).
    if (fixed.size > 0 && !groups.has(catchallKey)) groups.set(catchallKey, nextFree());
    for (const layout of layouts) if (!groups.has(layout)) groups.set(layout, nextFree());

    // Published: from here on, nothing throws
    this.#groups = groups;
    this.#fixed = fixed;
    for (const use of probes.get(bindingUseProbe)) {
      if (!this.#uses.includes(use)) this.#uses.push(use);
    }
    const catchallIdx = String(groups.get(catchallKey));
    const fresh: DeclarationRecord[] = [];
    for (const decl of decls) {
      const code = decl.code
        .replace(groupPlaceholder, (_, k) =>
          String(groups.get(this.#placeholderLayouts[Number(k)] as TgpuBindGroupLayout)),
        )
        .replace(bindingPlaceholder, (_, k) =>
          String(fixed.get(this.#placeholderBindings[Number(k)] as FixedBindingConfig)),
        )
        .replaceAll(catchallPlaceholder, catchallIdx);
      const record: DeclarationRecord = { id: decl, name: decl.name, code, deps: [] };
      this.#byId.set(decl, record);
      this.#order.set(record, this.records.length);
      const { layouts: declLayouts, fixed: declFixed } = placeholders.get(decl) as {
        layouts: TgpuBindGroupLayout[];
        fixed: FixedBindingConfig[];
      };
      this.#facts.set(record, {
        layouts: declLayouts,
        fixed: declFixed,
        immediate: decl.immediate,
      });
      this.records.push(record);
      if (decl.name !== undefined) this.#committedNames.add(decl.name);
      fresh.push(record);
    }
    for (const decl of decls) {
      const owner = ownerOf.get(decl) as LinkEntry;
      const deps = [
        ...owner.own.slice(0, owner.own.indexOf(decl)),
        ...exportsOf(owner.reached),
      ];
      const record = this.#byId.get(decl) as DeclarationRecord;
      for (const dep of deps) {
        const depRecord = this.#byId.get(dep);
        if (depRecord && depRecord !== record && !record.deps.includes(depRecord)) {
          (record.deps as DeclarationRecord[]).push(depRecord);
        }
      }
    }
    for (const entry of pending) entry.committed = true;
    for (const name of journal.names) this.#committedNames.add(name);
    return fresh;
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

  /** What a set of declarations needs from the module, at the linker's numbers */
  #requirements(closure: readonly DeclarationRecord[]) {
    const usedBindGroupLayouts: TgpuBindGroupLayout[] = [];
    let usesCatchall = false;
    const immediates = new Set<TgpuImmediateVar>();
    const resources = new Set<object>();
    for (const record of closure) {
      const facts = this.#facts.get(record) as RecordFacts;
      for (const layout of facts.layouts) {
        usedBindGroupLayouts[this.#groups.get(layout) as number] = layout;
      }
      for (const config of facts.fixed) {
        usesCatchall = true;
        resources.add(config.resource);
      }
      if (facts.immediate) immediates.add(facts.immediate);
    }
    const catchall = usesCatchall ? this.catchall : undefined;
    if (catchall) usedBindGroupLayouts[catchall[0]] = catchall[1].layout;
    return { usedBindGroupLayouts, catchall, immediates, resources };
  }

  output(roots: readonly LinkRoot[]): LinkOutput {
    const rootRecords: DeclarationRecord[] = [];
    for (const root of roots) {
      const itemRoots = this.#items.get(root);
      if (itemRoots) {
        rootRecords.push(...itemRoots);
      } else if (this.#order.has(root as DeclarationRecord)) {
        rootRecords.push(root as DeclarationRecord);
      } else {
        throw new Error(`${getName(root) ?? '<unnamed>'} is not part of this link`);
      }
    }
    const declarations = this.#closureOf(rootRecords);
    const { usedBindGroupLayouts, catchall, immediates, resources } =
      this.#requirements(declarations);

    // At most one immediate per module, so per output
    if (immediates.size > 1) {
      const [first, second] = [...immediates] as [TgpuImmediateVar, TgpuImmediateVar];
      throw new Error(
        `Cannot use both immediate variables '${getName(first) ?? '<unnamed>'}' and '${
          getName(second) ?? '<unnamed>'
        }' in a single shader. At most one immediate variable is allowed per output.`,
      );
    }

    // Log IDs are unique in the linker, so the resources of all of them decode any subset
    const logs = this.#logGenerator?.logResources;
    const usesLogs =
      logs !== undefined &&
      (resources.has(logs.dataBuffer.buffer) || resources.has(logs.indexBuffer.buffer));

    return {
      code: joinCode(this.header, declarations),
      declarations,
      usedBindGroupLayouts,
      catchall,
      logResources: usesLogs ? logs : undefined,
      usedImmediate: [...immediates][0],
    };
  }

  rootsOf(item: ResolvableObject): readonly DeclarationRecord[] {
    return this.#items.get(item) ?? [];
  }

  recordOf(id: object): DeclarationRecord | undefined {
    return this.#byId.get(id);
  }

  get header(): string {
    let header = '';
    for (const extension of this.enables) header += `enable ${extension};\n`;
    return header;
  }

  get usedBindGroupLayouts(): TgpuBindGroupLayout[] {
    const layouts: TgpuBindGroupLayout[] = [];
    for (const [key, idx] of this.#groups) {
      if (key !== catchallKey) layouts[idx] = key;
    }
    const catchall = this.catchall;
    if (catchall) layouts[catchall[0]] = catchall[1].layout;
    return layouts;
  }

  /** One catch-all group object for as long as nothing is added to it */
  get catchall(): [number, TgpuBindGroup] | undefined {
    const idx = this.#groups.get(catchallKey);
    if (idx === undefined) return undefined;
    const whole = this.#whole;
    if (whole && whole.size === this.#fixed.size && whole.uses === this.#uses.length) {
      return whole.catchall;
    }
    const fixed = [...this.#fixed];
    const layout = bindGroupLayout(
      Object.fromEntries(
        fixed.map(([binding, i]) => [String(i), layoutEntryForUses(binding, this.#uses)]),
      ),
    );
    const catchall: [number, TgpuBindGroup] = [
      idx,
      new TgpuBindGroupImpl(
        // Undefined only for rootless links, where the group is never unwrapped
        this.#root as ExperimentalTgpuRoot,
        layout,
        Object.fromEntries(
          // oxlint-disable-next-line typescript/no-explicit-any -- it's fine
          fixed.map(([binding, i]) => [String(i), binding.resource] as [string, any]),
        ),
      ),
    ];
    this.#whole = { size: this.#fixed.size, uses: this.#uses.length, catchall };
    return catchall;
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
 * `@group`/`@binding` numbers.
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
