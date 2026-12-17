import { type ResolvedSnippet, snip } from '../../data/snippet.ts';
import { Void } from '../../data/wgslTypes.ts';
import { ResolutionCtxImpl } from '../../resolutionCtx.ts';
import { getName } from '../../shared/meta.ts';
import { $internal, $resolve } from '../../shared/symbols.ts';
import {
  isBindGroupLayout,
  type TgpuBindGroup,
  type TgpuBindGroupLayout,
} from '../../tgpuBindGroupLayout.ts';
import { LogGeneratorImpl, LogGeneratorNullImpl } from '../../tgsl/consoleLog/logGenerator.ts';
import type { LogGenerator, LogResources } from '../../tgsl/consoleLog/types.ts';
import type { ShaderGenerator } from '../../tgsl/shaderGenerator.ts';
import type { ResolvableObject, SelfResolvable } from '../../types.ts';
import type { WgslEnableExtension } from '../../wgslExtensions.ts';
import type { TgpuImmediateVar } from '../immediate/immediateVar.ts';
import { ConfigurableImpl } from '../root/configurableImpl.ts';
import type { Configurable, ExperimentalTgpuRoot } from '../root/rootTypes.ts';
import {
  type BindingTable,
  catchallGroup,
  catchallOf,
  type ModuleGroups,
  numberOnTable,
} from './bindingTable.ts';
import { bindingUseProbe, type FixedBindingConfig } from './bindingUse.ts';
import { resolveRaw } from './externals.ts';
import {
  type Captured,
  type CaptureFrame,
  CaptureState,
  isDirectiveCode,
  LinkRequest,
  type PendingDeclaration,
  stageOfCode,
} from './linkCapture.ts';
import { tryFindRoot } from './tgpuResolve.ts';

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
   * Creates the code generator of each request of the link (a generator serves one resolution),
   * e.g. a GLSL one from `@typegpu/gl`. WGSL by default.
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
const lexer = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|([\p{XID_Start}_]\p{XID_Continue}*)|(\d[\w.]*)|(\S)/gu;

/**
 * Identifiers that raw text declares at module scope: `fn helper(`, `var<private> x` in WGSL. In
 * other languages (C-like ones), a word that follows another word, and is followed by what ends
 * a declarator: `float helper(`, `uniform sampler2D tex;`.
 */
export function literalDeclarations(code: string, languageKey = 'wgsl'): string[] {
  const tokens: [text: string, word: boolean][] = [];
  for (const match of code.matchAll(lexer)) {
    if (match[1] !== undefined) tokens.push([match[1], true]);
    else if (match[2] !== undefined || match[3] !== undefined) tokens.push([match[0], false]);
  }
  const names: string[] = [];
  let depth = 0;
  let previous: [string, boolean] = ['', false];
  let candidate: string | undefined;
  for (let i = 0; i < tokens.length; i++) {
    const [text, word] = tokens[i] as [string, boolean];
    if (languageKey !== 'wgsl') {
      if (depth === 0 && candidate !== undefined && /^[(;=,[{]$/.test(text)) {
        names.push(candidate);
      }
      candidate = depth === 0 && word && previous[1] ? text : undefined;
      previous = [text, word];
    } else if (depth === 0 && word && declarationKeywords.has(text)) {
      let next = i + 1;
      if (tokens[next]?.[0] === '<') {
        for (let angle = 0; next < tokens.length; next++) {
          const part = tokens[next]?.[0];
          if (part === '<') angle++;
          else if (part === '>' && --angle === 0) break;
        }
        next++;
      }
      const name = tokens[next];
      if (name?.[1]) names.push(name[0]);
    }
    if (text === '{' || text === '(' || text === '[') depth++;
    else if (text === '}' || text === ')' || text === ']') depth--;
  }
  return names;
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
    const stage = stageOfCode(record.code);
    if (stage) result.push({ stage, record });
  }
  return result;
}

/** What a declaration needs from whoever compiles and binds the module it's in */
interface Facts {
  readonly layouts: readonly TgpuBindGroupLayout[];
  readonly fixed: readonly FixedBindingConfig[];
  readonly immediate: TgpuImmediateVar | undefined;
  readonly logs: readonly number[];
}

/** What a set of records needs */
interface Requirements {
  readonly usedBindGroupLayouts: TgpuBindGroupLayout[];
  readonly catchall: [number, TgpuBindGroup] | undefined;
  readonly immediates: Set<TgpuImmediateVar>;
  readonly logs: Set<number>;
}

class LinkerImpl implements TgpuLinker {
  readonly enables: readonly WgslEnableExtension[];
  readonly records: DeclarationRecord[] = [];

  readonly #options: TgpuLinkOptions;
  readonly #capture = new CaptureState();
  /** The `@group` and `@binding` numbers committed so far */
  #table: BindingTable | undefined;
  /** Catch-all groups by the automatic bindings they hold, and what makes those visible */
  readonly #catchalls = new Map<string, [number, TgpuBindGroup] | undefined>();
  readonly #byId = new Map<object, DeclarationRecord>();
  readonly #published = new Set<DeclarationRecord>();
  readonly #facts = new Map<DeclarationRecord, Facts>();
  readonly #directives = new Set<DeclarationRecord>();
  /** The declarations each described item resolved to */
  readonly #items = new WeakMap<object, readonly object[]>();
  #root: ExperimentalTgpuRoot | undefined;
  #logGenerator: LogGenerator | undefined;

  constructor(options: TgpuLinkOptions) {
    this.#options = options;
    // A copy: the caller's array is theirs to change
    this.enables = [...new Set(options.enableExtensions)];
    for (const name of options.reservedNames ?? []) {
      this.#capture.taken.add(name);
    }
  }

  #assertRoot(root: ExperimentalTgpuRoot | undefined) {
    if (root && this.#root && root !== this.#root) {
      throw new Error('A linker can only link the resources of one root.');
    }
  }

  /** One for the whole linker, so that log IDs are unique in it */
  #logGeneratorFor(root: ExperimentalTgpuRoot | undefined): LogGenerator {
    if (!root) return new LogGeneratorNullImpl();
    this.#logGenerator ??= new LogGeneratorImpl(root);
    return this.#logGenerator;
  }

  describe(input: readonly ResolvableObject[], request?: LinkerRequest): LinkDescription {
    const items = [...input];
    const capture = this.#capture;
    // The request that is generating while this one runs, if any (e.g. a callback of the host
    // asked for a name). This one completes and commits first.
    const outer = capture.active.at(-1);

    let root = tryFindRoot([...items, ...Object.values(request?.externals ?? {})]);
    this.#assertRoot(root);
    const generator = this.#options.unstable_shaderGenerator?.();
    const languageKey = generator?.languageKey ?? 'wgsl';

    // Identifiers spelled out by the host's own text are the host's. They're taken before the
    // generated names are given, and a clash with a name given earlier is an error.
    const literal = request ? literalDeclarations(request.template, languageKey) : [];
    for (const name of literal) {
      if (capture.taken.has(name)) {
        throw new Error(
          `The template declares '${name}', which this linker already gave to another declaration.`,
        );
      }
    }
    for (const name of literal) capture.taken.add(name);

    try {
      const linkRequest = new LinkRequest(capture, this.#logGeneratorFor(root ?? this.#root));
      const ctx = new ResolutionCtxImpl({
        names: this.#options.names,
        minify: false,
        enableExtensions: [...this.enables],
        root: root ?? this.#root,
        shaderGenerator: generator,
        link: linkRequest,
      });
      linkRequest.ctx = ctx;

      const frames = new Map<object, CaptureFrame>();
      let template: { frame: CaptureFrame; text: string } | undefined;
      const requestItem: SelfResolvable = {
        [$internal]: true,
        [$resolve](c): ResolvedSnippet {
          for (const item of items) {
            const { frame } = linkRequest.capture(item, () => {
              // Support for: describe([layout])
              if (isBindGroupLayout(item)) {
                for (const binding of Object.values(item[$internal])) c.resolve(binding);
              } else {
                c.resolve(item);
              }
            });
            frames.set(item, frame);
          }
          if (request) {
            const { frame, value } = linkRequest.capture(request, () => {
              const { directives, body } = resolveRaw(c, request.template, request.externals);
              return directives + body;
            });
            template = { frame, text: value };
          }
          return snip('', Void, /* origin */ 'runtime');
        },
        toString: () => '<root>',
      };

      capture.active.push(linkRequest);
      try {
        const config = this.#options.config;
        if (config) {
          ctx.withSlots(config(new ConfigurableImpl([])).bindings, () => ctx.resolve(requestItem));
        } else {
          ctx.resolve(requestItem);
        }
      } finally {
        capture.active.splice(capture.active.indexOf(linkRequest), 1);
      }

      // What the request commits. Whatever throws from here on does so before anything is
      // committed. Nested requests have committed already.
      const prepared = linkRequest.prepare(frames, template, (code) =>
        literalDeclarations(code, languageKey),
      );
      for (const name of prepared.literals) {
        if (capture.taken.has(name) && !literal.includes(name)) {
          throw new Error(
            `A raw declaration declares '${name}', which this linker already gave to another declaration.`,
          );
        }
      }
      const freshById = new Map<object, PendingDeclaration>(
        prepared.fresh.map((decl) => [decl.id, decl]),
      );
      const depsOf = (id: object): readonly object[] =>
        freshById.get(id)?.deps ??
        (this.#byId.get(id) as DeclarationRecord).deps.map((dep) => dep.id);
      const factsOf = (id: object): Facts =>
        freshById.get(id) ?? (this.#facts.get(this.#byId.get(id) as DeclarationRecord) as Facts);
      const closureOf = (roots: readonly object[]) => {
        const seen = new Set<object>();
        const stack = [...roots];
        while (stack.length > 0) {
          const id = stack.pop() as object;
          if (seen.has(id)) continue;
          seen.add(id);
          stack.push(...depsOf(id));
        }
        // In capture order, which is the order they were first used in
        return [...seen].toSorted((a, b) => (a as Captured).seq - (b as Captured).seq);
      };
      const groupsOf = (ids: Iterable<object>): ModuleGroups => {
        const layouts = new Set<TgpuBindGroupLayout>();
        let catchall = false;
        for (const id of ids) {
          const facts = factsOf(id);
          for (const layout of facts.layouts) layouts.add(layout);
          if (facts.fixed.length > 0) catchall = true;
        }
        return { layouts, catchall };
      };

      const allRoots = [...[...prepared.itemRoots.values()].flat(), ...prepared.templateRoots];
      const reached = closureOf(allRoots);
      // Resources captured by code aren't among the items
      const resources = prepared.fresh.flatMap((decl) => decl.fixed.map((b) => b.resource));
      const captured = tryFindRoot(resources);
      if (captured && root && captured !== root) {
        throw new Error('A linker can only link the resources of one root.');
      }
      root ??= captured;
      this.#assertRoot(root);

      const layouts: TgpuBindGroupLayout[] = [];
      const fixed: FixedBindingConfig[] = [];
      for (const decl of prepared.fresh) {
        for (const layout of decl.layouts) if (!layouts.includes(layout)) layouts.push(layout);
        for (const binding of decl.fixed) fixed.push(binding);
      }
      // Committed ones too, for their pins
      for (const layout of groupsOf(reached).layouts) {
        if (!layouts.includes(layout)) layouts.push(layout);
      }
      const known = new Set<FixedBindingConfig>(fixed);
      const uses = [...ctx.rootProbes.get(bindingUseProbe)].filter(
        (use) => known.has(use.binding) || this.#table?.fixed.has(use.binding),
      );
      const table = numberOnTable(
        {
          layouts,
          fixed,
          uses,
          modules:
            this.#options.groupsPer === 'item'
              ? // A template can reference anything, so it makes one module out of the request
                request
                ? [groupsOf(reached)]
                : [...prepared.itemRoots.values()].map((roots) => groupsOf(closureOf(roots)))
              : undefined,
        },
        this.#table,
      );

      const finished = linkRequest.finish(
        prepared,
        {
          group: (layout) => table.groups.get(layout) as number,
          binding: (binding) => table.fixed.get(binding) as number,
          catchall: table.groups.get(catchallGroup),
        },
        template?.text,
      );

      // Published: from here on, nothing throws
      this.#table = table;
      this.#root ??= root;
      const fresh: DeclarationRecord[] = [];
      for (const decl of prepared.fresh) {
        const code = finished.codes.get(decl.id) as string;
        const record: DeclarationRecord = {
          id: decl.id,
          name: finished.names.get(decl.id),
          code,
          deps: [],
        };
        this.#byId.set(decl.id, record);
        this.#published.add(record);
        this.#facts.set(record, decl);
        if (isDirectiveCode(code)) this.#directives.add(record);
        this.records.push(record);
        fresh.push(record);
      }
      for (const record of fresh) {
        const deps = (freshById.get(record.id) as PendingDeclaration).deps.map(
          (id) => this.#byId.get(id) as DeclarationRecord,
        );
        (record.deps as DeclarationRecord[]).push(...this.#sorted(deps));
      }
      linkRequest.commit(prepared, finished.assigned);

      const recordsOf = (ids: readonly object[]) =>
        ids.map((id) => this.#byId.get(id) as DeclarationRecord);
      for (const [item, ids] of prepared.itemRoots) this.#items.set(item, ids);
      const roots: DeclarationRecord[] = [];
      for (const record of recordsOf(allRoots)) {
        if (!roots.includes(record)) roots.push(record);
      }
      // Whatever asked may spell the names out in its own code, where no reference tells that
      // the declarations are needed. They're needed wherever that code ends up, cached or not.
      outer?.include(roots.map((record) => record.id as Captured));

      const first = items[0] && prepared.itemRoots.get(items[0])?.[0];
      // Read off on demand: a host that binds nothing itself never asks
      let needs: Requirements | undefined;
      const requirements = () => (needs ??= this.#requirementsOf(this.#closureOf(roots)));
      return {
        entry: first && this.#byId.get(first),
        roots,
        fresh,
        tail: finished.tail,
        get usedBindGroupLayouts() {
          return requirements().usedBindGroupLayouts;
        },
        get catchall() {
          return requirements().catchall;
        },
      };
    } catch (error) {
      for (const name of literal) capture.taken.delete(name);
      throw error;
    }
  }

  /**
   * In the order they were generated, which puts dependencies first (a nested request commits
   * before the request around it, but generates while it does)
   */
  #sorted(records: Iterable<DeclarationRecord>): DeclarationRecord[] {
    return [...records].toSorted((a, b) => (a.id as Captured).seq - (b.id as Captured).seq);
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
    return this.#sorted(seen);
  }

  /** Read off the declarations: the groups of their variables, their immediates, their logs */
  #requirementsOf(records: readonly DeclarationRecord[]): Requirements {
    const table = this.#table;
    const layouts = new Set<TgpuBindGroupLayout>();
    const fixed = new Set<FixedBindingConfig>();
    const immediates = new Set<TgpuImmediateVar>();
    const logs = new Set<number>();
    for (const record of records) {
      const facts = this.#facts.get(record) as Facts;
      for (const layout of facts.layouts) layouts.add(layout);
      for (const binding of facts.fixed) fixed.add(binding);
      if (facts.immediate) immediates.add(facts.immediate);
      for (const log of facts.logs) logs.add(log);
    }
    const usedBindGroupLayouts: TgpuBindGroupLayout[] = [];
    let catchall: [number, TgpuBindGroup] | undefined;
    if (table) {
      if (fixed.size > 0) {
        catchall = this.#catchallOf((binding) => fixed.has(binding));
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
        for (const id of item) rootRecords.push(this.#byId.get(id) as DeclarationRecord);
      } else if (this.#published.has(root as DeclarationRecord)) {
        rootRecords.push(root as DeclarationRecord);
      } else {
        throw new Error(`${getName(root) ?? '<unnamed>'} is not part of this link`);
      }
    }
    const closure = this.#closureOf(rootRecords);
    const declarations = closure.filter((record) => !this.#directives.has(record));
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

    return {
      code: joinCode(this.header, declarations),
      declarations,
      usedBindGroupLayouts: needs.usedBindGroupLayouts,
      catchall: needs.catchall,
      logResources: this.#logResourcesFor(needs.logs),
      usedImmediate: [...needs.immediates][0],
    };
  }

  #logResourcesFor(ids: ReadonlySet<number>): LogResources | undefined {
    const resources = this.#logGenerator?.logResources;
    if (!resources || ids.size === 0) return undefined;
    return {
      ...resources,
      logIdToMeta: new Map([...resources.logIdToMeta].filter(([id]) => ids.has(id))),
    };
  }

  rootsOf(item: ResolvableObject): readonly DeclarationRecord[] {
    const ids = this.#items.get(item) ?? [];
    return ids.map((id) => this.#byId.get(id) as DeclarationRecord);
  }

  recordOf(id: object): DeclarationRecord | undefined {
    return this.#byId.get(id);
  }

  get header(): string {
    let header = '';
    for (const extension of this.enables) header += `enable ${extension};\n`;
    for (const record of this.#directives) header += `${record.code}\n`;
    return header;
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
