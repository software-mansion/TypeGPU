/**
 * How a linker gets declarations out of the string generator.
 *
 * Everything in this file exists because the string generator prints names and numbers into its
 * output while it generates, and can't tell what it printed apart afterwards. It is replaced by
 * the IR, whose flattener names, numbers and lists declarations itself:
 * - placeholders (tokens) for names, group and binding indices, substituted when a request commits,
 * - the capture of each cache entry's declarations and of the entries it reached,
 * - the per-request layer of the generation cache, dropped when a request fails.
 */
import type { ResolvedSnippet, Snippet } from '../../data/snippet.ts';
import type { MemoizedLazy, MemoizedResolve, ResolutionCtxImpl } from '../../resolutionCtx.ts';
import { bannedTokens, builtins, templateEnumerants } from '../../nameUtils.ts';
import { $internal } from '../../shared/symbols.ts';
import type { TgpuBindGroupLayout } from '../../tgpuBindGroupLayout.ts';
import type { LogGenerator, SupportedLogOp } from '../../tgsl/consoleLog/types.ts';
import { ShelllessRepository } from '../../tgsl/shellless.ts';
import type { TgpuImmediateVar } from '../immediate/immediateVar.ts';
import type { TgpuLazy } from '../slot/slotTypes.ts';
import type { FixedBindingConfig } from './bindingUse.ts';

const tokenPattern = /(\d+)/g;
const tokenOf = (index: number) => `${index}`;

type Token =
  | { readonly kind: 'name'; readonly tentative: string; readonly base: string; final?: string }
  | { readonly kind: 'group'; readonly layout: TgpuBindGroupLayout }
  | { readonly kind: 'binding'; readonly config: FixedBindingConfig }
  | { readonly kind: 'catchall' };

/** One `addDeclaration` call: the text of one module-scope declaration, with tokens */
export interface Captured {
  readonly code: string;
  readonly directives: string;
  readonly declared: ReadonlySet<string> | undefined;
  /** The token of the identifier it declares */
  readonly name: string | undefined;
  /** Capture order across the linker. Dependencies are captured first. */
  readonly seq: number;
  immediate: TgpuImmediateVar | undefined;
  readonly logs: number[];
}

/** What is captured while one item is generated */
export interface CaptureFrame {
  readonly item: object;
  readonly own: Captured[];
  readonly reached: LinkEntry[];
  /** Declarations that nested requests described while this frame was generating */
  readonly includes: Captured[];
  /** The same, for what this frame reached */
  readonly bubbled: Captured[];
  immediate: TgpuImmediateVar | undefined;
  readonly logs: number[];
}

/** The link facts of one cache entry (one specialization of one item) */
interface LinkEntry {
  readonly item: object;
  readonly instance: LinkedResolve;
  readonly own: readonly Captured[];
  readonly reached: readonly LinkEntry[];
  readonly includes: readonly Captured[];
  readonly allIncludes: readonly Captured[];
  /** The request whose generation cache holds the entry until it's committed */
  readonly owner: LinkRequest;
  committed: boolean;
}

interface LinkedResolve extends MemoizedResolve {
  link: LinkEntry;
}

interface LinkedLazy extends MemoizedLazy {
  includes: readonly Captured[];
}

/** What a context resolving for a linker reports to it */
export interface LinkSession {
  readonly shelllessRepo: ShelllessRepository;
  readonly logGenerator: LogGenerator;
  readonly catchallToken: string;
  isTaken(name: string): boolean;
  nameToken(name: string, base: string): string;
  /** `text` with the names it would have without a linker */
  plain(text: string): string;
  groupToken(layout: TgpuBindGroupLayout): string;
  bindingToken(config: FixedBindingConfig): string;
  resolved(item: object): readonly MemoizedResolve[];
  lazies(lazy: TgpuLazy<unknown>): readonly MemoizedLazy[];
  reach(instance: MemoizedResolve): void;
  reachLazy(instance: MemoizedLazy): void;
  open(item: object): unknown;
  close(frame: unknown, merge: boolean): void;
  store(
    item: object,
    instance: MemoizedResolve,
    frame: unknown,
    matches: (other: MemoizedResolve) => boolean,
  ): ResolvedSnippet;
  storeLazy(lazy: TgpuLazy<unknown>, instance: MemoizedLazy, frame: unknown): void;
  declare(
    code: string,
    name: string | undefined,
    directives: string,
    declared?: ReadonlySet<string>,
  ): void;
  immediate(immediate: TgpuImmediateVar): void;
  generateLog(ctx: ResolutionCtxImpl, op: SupportedLogOp, args: readonly Snippet[]): Snippet;
}

/** What the requests of one linker share */
export class CaptureState {
  readonly tokens: Token[] = [];
  readonly groupTokens = new Map<TgpuBindGroupLayout, string>();
  catchallToken: string | undefined;
  /** Names that can't be given: committed ones, the host's, literal ones in raw code */
  readonly taken = new Set<string>();
  readonly resolves = new WeakMap<object, LinkedResolve[]>();
  readonly lazies = new WeakMap<TgpuLazy<unknown>, LinkedLazy[]>();
  readonly shelllessRepo = new ShelllessRepository();
  /** The requests that are generating, outermost first */
  readonly active: LinkRequest[] = [];
  /** The committed declaration that declares each name token */
  readonly declarers = new Map<number, Captured>();
  /** Committed declarations that declare nothing referable (raw declarations, directives) */
  readonly hidden = new WeakSet<Captured>();
  readonly committed = new WeakSet<Captured>();
  seq = 0;

  token(info: Token): string {
    this.tokens.push(info);
    return tokenOf(this.tokens.length - 1);
  }
}

/** A declaration that a request is about to commit */
export interface PendingDeclaration {
  readonly id: Captured;
  /** Dependencies first, committed or pending */
  readonly deps: readonly Captured[];
  readonly layouts: readonly TgpuBindGroupLayout[];
  readonly fixed: readonly FixedBindingConfig[];
  readonly immediate: TgpuImmediateVar | undefined;
  readonly logs: readonly number[];
}

export interface Prepared {
  /** In capture order (dependencies first) */
  readonly fresh: readonly PendingDeclaration[];
  /** What each requested item resolved to, and what was described while it was generated */
  readonly itemRoots: ReadonlyMap<object, readonly Captured[]>;
  readonly templateRoots: readonly Captured[];
  /** Identifiers that raw declarations spell out */
  readonly literals: readonly string[];
  readonly entries: readonly LinkEntry[];
  readonly declarers: ReadonlyMap<number, Captured>;
}

export interface Numbers {
  group(layout: TgpuBindGroupLayout): number;
  binding(config: FixedBindingConfig): number;
  readonly catchall: number | undefined;
}

function tokensIn(code: string): number[] {
  const result: number[] = [];
  for (const match of code.matchAll(tokenPattern)) {
    result.push(Number(match[1]));
  }
  return result;
}

const stagePattern = /^@(vertex|fragment|compute)\b/;

/** The shader stage of an entry function, read off its attributes */
export function stageOfCode(code: string): 'vertex' | 'fragment' | 'compute' | undefined {
  return stagePattern.exec(code)?.[1] as 'vertex' | 'fragment' | 'compute' | undefined;
}

function newFrame(item: object): CaptureFrame {
  return {
    item,
    own: [],
    reached: [],
    includes: [],
    bubbled: [],
    immediate: undefined,
    logs: [],
  };
}

function pushNew<T>(target: T[], values: Iterable<T>) {
  for (const value of values) {
    if (!target.includes(value)) target.push(value);
  }
}

/**
 * One request (describe) of a linker, while it generates. Generated cache entries stay in the
 * request's own layer of the cache until they're committed, and are dropped if it fails.
 * Requests that start while this one is generating see that layer, and commit what they reach of
 * it themselves.
 */
export class LinkRequest implements LinkSession {
  readonly #state: CaptureState;
  readonly #templateLocals: ReadonlySet<string> | undefined;
  readonly #frames: CaptureFrame[] = [];
  readonly #resolves = new Map<object, LinkedResolve[]>();
  readonly #lazies = new Map<TgpuLazy<unknown>, LinkedLazy[]>();
  /** Items this request is in the middle of generating */
  readonly #open: object[] = [];
  readonly logGenerator: LogGenerator;
  ctx: ResolutionCtxImpl | undefined;

  constructor(
    state: CaptureState,
    logGenerator: LogGenerator,
    templateLocals?: ReadonlySet<string>,
  ) {
    this.#templateLocals = templateLocals;
    this.#state = state;
    this.logGenerator = logGenerator;
  }

  get shelllessRepo() {
    return this.#state.shelllessRepo;
  }

  isTaken(name: string): boolean {
    return this.#state.taken.has(name) || !!this.#templateLocals?.has(name);
  }

  nameToken(name: string, base: string): string {
    return this.#state.token({ kind: 'name', tentative: name, base });
  }

  plain(text: string): string {
    return text.replace(tokenPattern, (_, index) => {
      const token = this.#state.tokens[Number(index)] as Token;
      return token.kind === 'name' ? (token.final ?? token.tentative) : '';
    });
  }

  groupToken(layout: TgpuBindGroupLayout): string {
    const state = this.#state;
    let token = state.groupTokens.get(layout);
    if (!token) {
      token = state.token({ kind: 'group', layout });
      state.groupTokens.set(layout, token);
    }
    return token;
  }

  bindingToken(config: FixedBindingConfig): string {
    return this.#state.token({ kind: 'binding', config });
  }

  get catchallToken(): string {
    const state = this.#state;
    state.catchallToken ??= state.token({ kind: 'catchall' });
    return state.catchallToken;
  }

  resolved(item: object): readonly LinkedResolve[] {
    const committed = this.#state.resolves.get(item) ?? [];
    let result = committed;
    for (const request of this.#state.active) {
      const pending = request.#resolves.get(item);
      if (pending) result = [...result, ...pending];
    }
    return result;
  }

  lazies(lazy: TgpuLazy<unknown>): readonly LinkedLazy[] {
    let result = this.#state.lazies.get(lazy) ?? [];
    for (const request of this.#state.active) {
      const pending = request.#lazies.get(lazy);
      if (pending) result = [...result, ...pending];
    }
    return result;
  }

  get #top(): CaptureFrame {
    const frame = this.#frames.at(-1);
    if (!frame) {
      throw new Error('Internal error, a linker request generated code outside of an item.');
    }
    return frame;
  }

  reach(instance: MemoizedResolve): void {
    const entry = (instance as LinkedResolve).link;
    const top = this.#frames.at(-1);
    if (!top) return;
    top.reached.push(entry);
    pushNew(top.bubbled, entry.allIncludes);
  }

  reachLazy(instance: MemoizedLazy): void {
    pushNew(this.#top.includes, (instance as LinkedLazy).includes);
  }

  open(item: object): CaptureFrame {
    let generating = 0;
    for (const request of this.#state.active) {
      if (request !== this && request.#open.includes(item)) generating++;
    }
    if (generating > 1) {
      // Each nested request generates what the ones around it haven't finished. A third one
      // can only be an endless recursion.
      throw new Error(
        `A linker was asked to describe an item while two of its requests were already generating it. A request that runs while an item is generated cannot keep asking for that item.`,
      );
    }
    this.#open.push(item);
    const frame = newFrame(item);
    this.#frames.push(frame);
    return frame;
  }

  close(frame: unknown, merge: boolean): void {
    if (this.#frames.pop() !== frame) {
      throw new Error('Internal error, unbalanced link frames.');
    }
    this.#open.pop();
    if (merge) {
      this.#merge(frame as CaptureFrame);
    }
  }

  /** Hands what a frame that didn't become a cache entry captured to the enclosing frame */
  #merge(frame: CaptureFrame) {
    const parent = this.#frames.at(-1);
    if (!parent) return;
    parent.own.push(...frame.own);
    parent.reached.push(...frame.reached);
    pushNew(parent.includes, frame.includes);
    pushNew(parent.bubbled, frame.bubbled);
    parent.immediate ??= frame.immediate;
    parent.logs.push(...frame.logs);
  }

  store(
    item: object,
    instance: MemoizedResolve,
    frame: unknown,
    matches: (other: MemoizedResolve) => boolean,
  ): ResolvedSnippet {
    // A nested request may have committed the same specialization while this one was generating
    // it. The committed one wins, unless its name is shadowed where this one is used.
    for (const other of this.#state.resolves.get(item) ?? []) {
      if (!this.#shadowed(other.result.value) && matches(other)) {
        this.reach(other);
        return other.result;
      }
    }

    const captured = frame as CaptureFrame;
    const linked = instance as LinkedResolve;
    if (captured.own.length > 0) {
      for (const decl of captured.own) {
        decl.immediate ??= captured.immediate;
        decl.logs.push(...captured.logs);
      }
    } else {
      const parent = this.#frames.at(-1);
      if (parent) {
        parent.immediate ??= captured.immediate;
        parent.logs.push(...captured.logs);
      }
    }
    const allIncludes = [...captured.includes];
    pushNew(allIncludes, captured.bubbled);
    linked.link = {
      item,
      instance: linked,
      own: captured.own,
      reached: captured.reached,
      includes: captured.includes,
      allIncludes,
      owner: this,
      committed: false,
    };
    const pending = this.#resolves.get(item) ?? [];
    pending.push(linked);
    this.#resolves.set(item, pending);
    this.reach(linked);
    return linked.result;
  }

  #shadowed(value: unknown): boolean {
    if (typeof value !== 'string' || !this.ctx) return false;
    const stack = this.ctx[$internal].itemStateStack;
    for (const index of tokensIn(value)) {
      const token = this.#state.tokens[index] as Token;
      if (token.kind === 'name' && token.final && stack.isIdentifierTakenInCallStack(token.final)) {
        return true;
      }
    }
    return false;
  }

  storeLazy(lazy: TgpuLazy<unknown>, instance: MemoizedLazy, frame: unknown): void {
    const linked = instance as LinkedLazy;
    linked.includes = (frame as CaptureFrame).includes;
    const pending = this.#lazies.get(lazy) ?? [];
    pending.push(linked);
    this.#lazies.set(lazy, pending);
  }

  declare(
    code: string,
    name: string | undefined,
    directives: string,
    declared?: ReadonlySet<string>,
  ): void {
    this.#top.own.push({
      code,
      name,
      directives,
      declared,
      seq: this.#state.seq++,
      immediate: undefined,
      logs: [],
    });
  }

  immediate(immediate: TgpuImmediateVar): void {
    this.#top.immediate = immediate;
  }

  generateLog(ctx: ResolutionCtxImpl, op: SupportedLogOp, args: readonly Snippet[]): Snippet {
    const generator = this.logGenerator;
    const before = generator.logResources?.logIdToMeta.size ?? 0;
    const snippet = generator.generateLog(ctx, op, args);
    const meta = generator.logResources?.logIdToMeta;
    if (meta && meta.size > before) {
      this.#top.logs.push([...meta.keys()].at(-1) as number);
    }
    return snippet;
  }

  /** Records that a nested request described, which whatever is generating now needs */
  include(ids: readonly object[]) {
    pushNew(this.#top.includes, ids as Captured[]);
  }

  /** Runs `callback` in a frame of its own, which is returned instead of being merged */
  capture<T>(item: object, callback: () => T): { value: T; frame: CaptureFrame } {
    const frame = this.open(item);
    try {
      return { value: callback(), frame };
    } finally {
      this.close(frame, false);
    }
  }

  /**
   * Works out what the request commits: the declarations its items and template need, that
   * aren't committed yet (some of them may have been generated by a request this one is nested
   * in), with their dependencies. Changes nothing.
   */
  prepare(
    items: ReadonlyMap<object, CaptureFrame>,
    template: { frame: CaptureFrame; text: string } | undefined,
  ): Prepared {
    const state = this.#state;

    // Every entry the request reached that isn't committed, with its declarations
    const entries: LinkEntry[] = [];
    const ownerOf = new Map<Captured, LinkEntry>();
    const seen = new Set<LinkEntry>();
    const visit = (entry: LinkEntry) => {
      if (entry.committed || seen.has(entry)) return;
      seen.add(entry);
      for (const reached of entry.reached) visit(reached);
      entries.push(entry);
      for (const decl of entry.own) ownerOf.set(decl, entry);
    };
    for (const frame of items.values()) frame.reached.forEach(visit);
    template?.frame.reached.forEach(visit);
    const pending = [...ownerOf.keys()].toSorted((a, b) => a.seq - b.seq);

    // Which declaration declares each name: its own name, or the first text that spells it
    const declarers = new Map<number, Captured>();
    for (const decl of pending) {
      const index = decl.name !== undefined ? tokensIn(decl.name)[0] : undefined;
      if (index !== undefined && !declarers.has(index)) declarers.set(index, decl);
    }
    for (const decl of pending) {
      for (const index of tokensIn(decl.code)) {
        const token = state.tokens[index] as Token;
        if (token.kind === 'name' && !state.declarers.has(index) && !declarers.has(index)) {
          declarers.set(index, decl);
        }
      }
    }
    const declaring = new Set(declarers.values());
    const isHidden = (decl: Captured) =>
      state.committed.has(decl) ? state.hidden.has(decl) : !declaring.has(decl);
    const declarerOf = (index: number) => state.declarers.get(index) ?? declarers.get(index);

    /**
     * What reaching `entry` brings along without a reference: raw declarations (which nothing
     * can reference), and what nested requests described while it was generated
     */
    const hiddenOf = (entry: LinkEntry, out: Captured[]) => {
      if (entry.own.length > 0) {
        for (const decl of entry.own) {
          if (decl.name === undefined && isHidden(decl)) pushNew(out, [decl]);
        }
        return;
      }
      pushNew(out, entry.includes);
      for (const reached of entry.reached) hiddenOf(reached, out);
    };
    const referenced = (code: string, out: Captured[], self?: Captured) => {
      for (const index of tokensIn(code)) {
        const declarer = declarerOf(index);
        if (declarer && declarer !== self) pushNew(out, [declarer]);
      }
    };

    const depsOfPending = new Map<Captured, Captured[]>();
    for (const decl of pending) {
      const entry = ownerOf.get(decl) as LinkEntry;
      const deps: Captured[] = [];
      referenced(decl.code, deps, decl);
      for (const reached of entry.reached) hiddenOf(reached, deps);
      pushNew(
        deps,
        entry.includes.filter((dep) => dep !== decl),
      );
      depsOfPending.set(decl, deps);
    }

    /** What an item resolved to (pass-through entries give what they reached) */
    const exportsOf = (entry: LinkEntry, out: Captured[]) => {
      if (entry.own.length > 0) {
        pushNew(out, entry.own);
        return;
      }
      pushNew(out, entry.includes);
      for (const reached of entry.reached) exportsOf(reached, out);
    };
    const rootsOfFrame = (frame: CaptureFrame) => {
      const roots: Captured[] = [...frame.own];
      for (const entry of frame.reached) exportsOf(entry, roots);
      pushNew(roots, frame.includes);
      pushNew(roots, frame.bubbled);
      return roots;
    };
    const itemRoots = new Map<object, Captured[]>();
    for (const [item, frame] of items) itemRoots.set(item, rootsOfFrame(frame));
    const templateRoots: Captured[] = [];
    if (template) {
      referenced(template.text, templateRoots);
      for (const entry of template.frame.reached) hiddenOf(entry, templateRoots);
      pushNew(templateRoots, template.frame.includes);
      pushNew(templateRoots, template.frame.bubbled);
    }

    // What the roots need, through references. Code that was folded away isn't committed.
    const needed = new Set<Captured>();
    const stack = [...itemRoots.values()].flat().concat(templateRoots);
    while (stack.length > 0) {
      const decl = stack.pop() as Captured;
      if (needed.has(decl) || state.committed.has(decl)) continue;
      needed.add(decl);
      const owner = ownerOf.get(decl);
      if (!owner) {
        throw new Error(
          'Internal error, a linker request reached a declaration it did not capture.',
        );
      }
      // An entry is committed whole
      stack.push(...owner.own);
      stack.push(...(depsOfPending.get(decl) as Captured[]));
    }

    const literals: string[] = [];
    const fresh: PendingDeclaration[] = [];
    for (const decl of pending) {
      if (!needed.has(decl)) continue;
      const layouts: TgpuBindGroupLayout[] = [];
      const fixed: FixedBindingConfig[] = [];
      for (const index of tokensIn(decl.code)) {
        const token = state.tokens[index] as Token;
        if (token.kind === 'group') pushNew(layouts, [token.layout]);
        else if (token.kind === 'binding') pushNew(fixed, [token.config]);
      }
      if (decl.declared) pushNew(literals, decl.declared);
      fresh.push({
        id: decl,
        deps: depsOfPending.get(decl) as Captured[],
        layouts,
        fixed,
        immediate: decl.immediate,
        logs: decl.logs,
      });
    }
    // Entries whose declarations all commit, and pass-through entries whose exports do
    const committing = entries.filter((entry) => {
      if (entry.own.length > 0) return entry.own.every((decl) => needed.has(decl));
      const exported: Captured[] = [];
      exportsOf(entry, exported);
      return exported.every((decl) => needed.has(decl) || state.committed.has(decl));
    });

    for (const [index, decl] of declarers) {
      if (!needed.has(decl)) declarers.delete(index);
    }
    return { fresh, itemRoots, templateRoots, literals, entries: committing, declarers };
  }

  /**
   * Gives every name of the declarations a final spelling, and substitutes the tokens. Changes
   * nothing but the names of tokens nothing else has (they are kept even if what follows throws,
   * and are only ever reachable through this request).
   */
  finish(
    prepared: Prepared,
    numbers: Numbers,
    tail: string | undefined,
  ): {
    codes: Map<Captured, string>;
    names: Map<Captured, string | undefined>;
    tail: string;
    assigned: ReadonlySet<string>;
  } {
    const state = this.#state;
    const others = state.active.filter((request) => request !== this);
    const assigned = new Set<string>();
    let spelled: Set<string> | undefined;
    const isTaken = (name: string) =>
      this.isTaken(name) ||
      prepared.literals.includes(name) ||
      assigned.has(name) ||
      others.some((request) =>
        request.ctx?.[$internal].itemStateStack.isIdentifierTakenInCallStack(name),
      );
    const finalName = (token: Token & { kind: 'name' }) => {
      if (token.final !== undefined) return token.final;
      let name = token.tentative;
      if (isTaken(name)) {
        // The identifiers spelled out in the request's code, among them every local name
        spelled ??= new Set(
          prepared.fresh.flatMap(
            ({ id }) => this.plain(id.code).match(/[\p{XID_Start}_]\p{XID_Continue}*/gu) ?? [],
          ),
        );
        let index = 0;
        do {
          name = `${token.base}_${++index}`;
        } while (
          isTaken(name) ||
          spelled.has(name) ||
          bannedTokens.has(name) ||
          builtins.has(name) ||
          templateEnumerants.has(name)
        );
      }
      assigned.add(name);
      token.final = name;
      return name;
    };
    const substitute = (code: string) =>
      code.replace(tokenPattern, (_, index) => {
        const token = state.tokens[Number(index)] as Token;
        switch (token.kind) {
          case 'name':
            return finalName(token);
          case 'group':
            return String(numbers.group(token.layout));
          case 'binding':
            return String(numbers.binding(token.config));
          case 'catchall':
            return String(numbers.catchall);
        }
      });

    // Generators that don't pass a name along with a declaration (GLSL) still declare one
    const declared = new Map<Captured, number>();
    for (const [index, decl] of prepared.declarers) {
      if (!declared.has(decl)) declared.set(decl, index);
    }
    const codes = new Map<Captured, string>();
    const names = new Map<Captured, string | undefined>();
    for (const { id } of prepared.fresh) {
      // Its own name first, so that it keeps the name it was generated with if it can
      const index = declared.get(id);
      names.set(
        id,
        id.name !== undefined
          ? substitute(id.name)
          : index !== undefined
            ? finalName(state.tokens[index] as Token & { kind: 'name' })
            : undefined,
      );
      codes.set(id, substitute(id.code));
    }
    return { codes, names, tail: tail === undefined ? '' : substitute(tail), assigned };
  }

  /** Makes what `prepared` commits part of the linker. Never throws. */
  commit(prepared: Prepared, assigned: ReadonlySet<string>) {
    const state = this.#state;
    const declaring = new Set(prepared.declarers.values());
    for (const { id } of prepared.fresh) {
      state.committed.add(id);
      if (id.name === undefined && !declaring.has(id)) state.hidden.add(id);
    }
    for (const [index, decl] of prepared.declarers) state.declarers.set(index, decl);
    for (const name of assigned) state.taken.add(name);
    for (const literal of prepared.literals) state.taken.add(literal);
    for (const entry of prepared.entries) {
      entry.committed = true;
      const pending = entry.owner.#resolves.get(entry.item);
      const at = pending?.indexOf(entry.instance) ?? -1;
      if (pending && at !== -1) pending.splice(at, 1);
      const committed = state.resolves.get(entry.item) ?? [];
      committed.push(entry.instance);
      state.resolves.set(entry.item, committed);
    }
    for (const [lazy, instances] of this.#lazies) {
      const committed = state.lazies.get(lazy) ?? [];
      committed.push(...instances);
      state.lazies.set(lazy, committed);
    }
    this.#lazies.clear();
  }
}
