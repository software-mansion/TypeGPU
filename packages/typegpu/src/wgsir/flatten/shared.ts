import * as ir from '../index.ts';
import { eachChild } from './children.ts';
import { sourceOf } from '../source.ts';
import { tokenize } from '../tokenize.ts';
import { createStandaloneState, type FlattenState, LayeredFlattenState } from './state.ts';

/**
 * The one pass every text target shares: discovery from the roots, names, declaration order and
 * the transaction around them. A target only prints declarations (see `Printer`).
 *
 * 1. Discovery walks the declarations reachable from the roots, dependencies first, with an
 *    explicit stack (a chain of 10,000 calls is fine). It records each declaration's direct
 *    references, the identifiers the IR spells itself, and the extensions it needs. Each
 *    declaration is walked on its own: a node two functions share (a parameter, a `let` and its
 *    initializer) counts for both.
 * 2. Fixed identifiers (external names and values, identifiers in raw text) are reserved before
 *    any name is generated. Global names come from one counter per base name: `foo`, `foo_1`, ...
 * 3. Each declaration is printed in order. Locals are named per function, and avoid only the
 *    globals and fixed identifiers that function references.
 * 4. Everything is staged in a layer of the state, committed when printing succeeded.
 */

/** A module-scope declaration as printed by a flattening. */
export interface FlattenedDeclaration {
  readonly node: ir.RootNode;
  /** The identifier it declares, `undefined` when it declares none (`const_assert`, templates) */
  readonly name: string | undefined;
  readonly code: string;
  /**
   * The declarations it needs directly, including ones earlier flattenings into the same state
   * emitted: every declaration its node reaches without passing through another declaration
   * (references, calls, struct types, attributes, array counts, `use`), in first-reference order,
   * then the earlier declarations whose generated name its raw text spells. A linker turns these
   * into the `deps` of its records.
   */
  readonly deps: readonly ir.RootNode[];
  /** Struct types in deps present only as inferred types, neither printed nor explicitly used. */
  readonly inferredTypes?: ReadonlySet<ir.StructTypeNode> | undefined;
  /** Extensions its code needs, e.g. 'f16' */
  readonly enables: readonly string[];
}

export interface FlattenResult {
  /** The directives and declarations this flattening emitted, as one piece of code */
  readonly code: string;
  /** Directives this flattening printed, e.g. 'enable f16;'. Ones printed before are left out. */
  readonly directives: readonly string[];
  /** Declarations this flattening emitted, dependencies first */
  readonly declarations: readonly FlattenedDeclaration[];
}

/** What a target tells the shared pass about identifiers. */
export interface NamingRules {
  /** Keywords, reserved words, predeclared names: never generated, neither globally nor locally */
  isReserved(name: string): boolean;
  /** A valid identifier made from a name hint, before suffixes */
  base(hint: string | undefined): string;
}

/** Handed to a printer while it prints one declaration. */
export interface PrintContext {
  readonly module: ir.Module;
  /** The declaration being printed */
  readonly decl: ir.RootNode;
  /**
   * The identifier of a declaration: a global one (recorded as a dependency of the declaration
   * being printed), or a parameter or local of the function being printed. Locals are named the
   * first time they're asked for, so a printer asks at the declaration.
   */
  name(this: void, decl: ir.DeclNode | ir.StructTypeNode): string;
  /** The index of a `@group` or `@binding` attribute */
  bindingIndex(attribute: ir.GroupAttributeNode | ir.BindingAttributeNode): ir.AttributeValue;
}

export interface Printer {
  readonly rules: NamingRules;
  /** The code of one module-scope declaration, without a trailing newline */
  declaration(decl: ir.RootNode, ctx: PrintContext): string;
  /** The spelling of a directive, e.g. `enable f16;` */
  directive(directive: ir.DirectiveNode): string;
}

/**
 * **NOTE: This is an unstable API and may change in the future.**
 *
 * A language that the IR can be flattened to.
 */
export interface Target {
  /** e.g. 'wgsl' or 'glsl' */
  readonly languageKey: string;
  /**
   * Prints what `module` needs and `state` hasn't emitted yet. Commits to `state` only when it
   * succeeds, a flattening that throws leaves `state` as it was.
   */
  flatten(module: ir.Module, state: FlattenState): FlattenResult;
}

const randomNames = Symbol('randomNames');

/** A state that layers its changes, for a linker that keeps it across calls (see `LayeredFlattenState`) */
export function createFlattenState(names?: 'strict' | 'random'): LayeredFlattenState {
  const state = new LayeredFlattenState();
  if (names === 'random') state.setData(randomNames, true);
  return state;
}

/** A state for one flattening that nothing else shares (see `createStandaloneState`) */
export function createResolveState(names?: 'strict' | 'random'): FlattenState {
  const state = createStandaloneState();
  if (names === 'random') state.setData(randomNames, true);
  return state;
}

// ---------------------------------------------------------------------------------------------
// Discovery
// ---------------------------------------------------------------------------------------------

/** Kinds that are module-scope declarations when they're reached through a reference */
function isGlobalDecl(node: ir.IRNode): node is ir.RootNode {
  if (typeof node !== 'object') {
    return false;
  }
  const kind = node[0];
  return (
    (kind >= ir.overrideKind && kind <= ir.globalConstKind) ||
    (kind >= ir.fnKind && kind <= ir.aliasKind) ||
    kind === ir.structKind
  );
}

/** What discovery learned about a declaration */
interface Scanned {
  /** Global declarations it references directly, in first-reference order */
  readonly edges: ir.RootNode[];
  /** Identifiers it spells itself */
  readonly fixed: string[];
  readonly enables: string[];
  inferredTypes?: Set<ir.StructTypeNode>;
  /** Whether a raw declaration spells its own name */
  selfNamed: boolean;
}

/** Extensions implied by a builtin value */
const builtinEnables: Record<string, string> = {
  clip_distances: 'clip_distances',
  primitive_index: 'primitive_index',
  subgroup_invocation_id: 'subgroups',
  subgroup_size: 'subgroups',
  subgroup_id: 'subgroups',
  num_subgroups: 'subgroups',
};

function builtinFnEnable(name: string): string | undefined {
  return name.startsWith('subgroup') || name.startsWith('quad') ? 'subgroups' : undefined;
}

function addOnce<T>(list: T[], item: T) {
  if (!list.includes(item)) {
    list.push(item);
  }
}

/**
 * Collects the identifiers spelled in the text of raw parts, with the one WGSL lexer. Member names
 * (`a.b`) aren't collected. Conservative otherwise: a keyword or a local of the raw code is
 * reserved too, which only costs a suffix on a generated name.
 */
function rawIdentifiers(
  parts: ir.RawParts,
  decl: ir.RootNode,
  out: string[],
  module: ir.Module,
): void {
  const known = module.rawNames?.get(parts);
  if (known) {
    for (const name of known) out.push(name);
    return;
  }
  // A hole separates tokens. Comments can span holes, so the text is lexed as one piece.
  let text = '';
  for (const part of parts) {
    text += typeof part === 'string' ? part : ' ';
  }
  let afterDot = false;
  for (const token of tokenize(text, () => {
    throw new Error(`Raw code in ${describe(decl)} ends inside a block comment`);
  })) {
    if (token.kind === 'ident' && !afterDot) {
      out.push(token.text);
    }
    afterDot = token.text === '.';
  }
}

class Discovery {
  /** New declarations, dependencies first */
  readonly order: ir.RootNode[] = [];
  readonly scanned = new Map<ir.RootNode, Scanned>();
  /** Value declarations of the declaration being scanned, so that each is scanned once */
  readonly #locals = new Set<object>();
  readonly #stack: ir.IRNode[] = [];
  readonly #state: FlattenState;

  readonly #module: ir.Module;
  constructor(state: FlattenState, module: ir.Module) {
    this.#module = module;
    this.#state = state;
  }

  #f16 = false;
  #selfNamed = false;

  // Leaf numbers are checked here, so that the walk doesn't push and pop them
  #push = (child: ir.Node) => {
    if (typeof child !== 'number') {
      this.#stack.push(child);
    } else if (child === ir.f16) {
      this.#f16 = true;
    } else if (child === ir.rawSelf) {
      this.#selfNamed = true;
    }
  };

  /** Pushes the children of `node` so that they are popped in tuple order */
  #pushChildren(node: ir.IRNode) {
    const stack = this.#stack;
    const start = stack.length;
    eachChild(node, this.#push);
    for (let lo = start, hi = stack.length - 1; lo < hi; lo++, hi--) {
      const tmp = stack[lo] as ir.IRNode;
      stack[lo] = stack[hi] as ir.IRNode;
      stack[hi] = tmp;
    }
  }

  scan(decl: ir.RootNode): Scanned {
    const result: Scanned = { edges: [], fixed: [], enables: [], selfNamed: false };
    const { edges, fixed, enables } = result;
    let explicitTypes: Set<ir.StructTypeNode> | undefined;
    const stack = this.#stack;
    const base = stack.length;
    const locals = this.#locals;
    locals.clear();
    this.#f16 = false;
    this.#selfNamed = false;
    if (decl[0] === ir.rawDeclKind) {
      rawIdentifiers(decl[4], decl, fixed, this.#module);
    }
    this.#pushChildren(decl);
    while (stack.length > base) {
      const node = stack.pop() as Exclude<ir.IRNode, number>;
      const kind = node[0];
      if (isGlobalDecl(node)) {
        addOnce(edges, node);
        if (node[0] === ir.structKind && !explicitTypes?.has(node)) {
          (result.inferredTypes ??= new Set()).add(node);
        }
        continue;
      }
      switch (kind) {
        case ir.paramKind:
        case ir.letKind:
        case ir.varKind:
        case ir.constKind:
          // Declared once, referenced many times
          if (locals.has(node)) {
            continue;
          }
          locals.add(node);
          break;
        case ir.intrinsicTypeKind:
          // Part of the language, never declared
          continue;
        case ir.useKind: {
          const used = node[1] as ir.RootNode;
          if (used[0] === ir.structKind) {
            (explicitTypes ??= new Set()).add(used);
            result.inferredTypes?.delete(used);
          }
          addOnce(edges, used);
          continue;
        }
        case ir.externalNameKind:
          addOnce(fixed, node[1] as string);
          continue;
        case ir.externalValueKind:
          addOnce(fixed, node[2] as string);
          break;
        case ir.rawExprKind:
        case ir.rawStmtKind:
        case ir.rawDeclKind: {
          rawIdentifiers(
            node[kind === ir.rawStmtKind ? 2 : kind === ir.rawExprKind ? 3 : 4] as ir.RawParts,
            decl,
            fixed,
            this.#module,
          );
          break;
        }
        case ir.builtinKind: {
          const extension = builtinEnables[node[1] as string];
          if (extension) addOnce(enables, extension);
          continue;
        }
        case ir.builtinCallKind: {
          const extension = builtinFnEnable(node[2] as string);
          if (extension) addOnce(enables, extension);
          break;
        }
        case ir.subgroupSizeKind:
          addOnce(enables, 'subgroup_size_control');
          break;
        case ir.blendSrcKind:
          addOnce(enables, 'dual_source_blending');
          break;
      }
      this.#pushChildren(node);
    }
    if (this.#f16) {
      enables.unshift('f16');
    }
    result.selfNamed = this.#selfNamed;
    return result;
  }

  /** Depth-first from `seeds`, every declaration after the ones it references. */
  run(seeds: readonly ir.RootNode[]) {
    const state = this.#state;
    const scanned = this.scanned;
    // Declarations on the active path, so that a cycle is reported instead of looping
    const active = new Set<object>();
    const stack: (ir.RootNode | typeof EXIT)[] = [];
    for (let i = seeds.length - 1; i >= 0; i--) {
      stack.push(seeds[i] as ir.RootNode);
    }
    while (stack.length > 0) {
      const top = stack.pop() as ir.RootNode | typeof EXIT;
      if (top === EXIT) {
        const decl = stack.pop() as ir.RootNode;
        active.delete(decl);
        this.order.push(decl);
        continue;
      }
      if (scanned.has(top) || state.names.get(top) !== undefined) {
        if (active.has(top)) {
          throw new Error(`${describe(top)} depends on itself`);
        }
        continue;
      }
      const result = this.scan(top);
      scanned.set(top, result);
      active.add(top);
      stack.push(top, EXIT);
      // Visit shared helpers and resources before stage-specific IO. Removing one entry
      // from a link then leaves its siblings in standalone order. Keep deps in tuple order.
      const edges =
        top[0] === ir.fnKind && top[5].some(ir.isStageAttribute)
          ? result.edges.toSorted(
              (a, b) => Number(a[0] === ir.structKind) - Number(b[0] === ir.structKind),
            )
          : result.edges;
      for (let i = edges.length - 1; i >= 0; i--) {
        const edge = edges[i] as ir.RootNode;
        if (active.has(edge)) {
          throw new Error(`${describe(top)} depends on itself`);
        }
        if (!scanned.has(edge)) {
          stack.push(edge);
        }
      }
    }
  }
}

const EXIT = Symbol('exit');

const severities: readonly ir.DiagnosticSeverity[] = ['error', 'warning', 'info', 'off'];

export function describe(node: ir.IRNode): string {
  const source = sourceOf(node);
  const hint = typeof node === 'object' && typeof node[1] === 'string' ? node[1] : undefined;
  const name = typeof node === 'object' && typeof node[2] === 'string' ? node[2] : hint;
  const label = source ? ` (${source.label})` : '';
  return `'${name ?? `kind ${ir.kindOf(node)}`}'${label}`;
}

/** Whether a root keeps its place among the roots (see `orderRoots`) */
function isBarrier(root: ir.RootNode, module: ir.Module): boolean {
  const kind = root[0];
  return (
    kind === ir.rawDeclKind || kind === ir.constAssertKind || hintOf(root, module) === undefined
  );
}

function hintOf(decl: ir.RootNode, module: ir.Module): string | undefined {
  const hint = decl[0] === ir.structKind ? (module.structNames?.get(decl) ?? decl[1]) : decl[2];
  // A named provider supplies the hint of this specialization only.
  return module.externalHints?.get(decl) ?? hint;
}

/**
 * Sorts every run of named, structured roots by hint (stable), so that the order in which roots
 * were given doesn't change names. Raw declarations, `const_assert` and nameless roots keep their
 * place, since their position can matter.
 */
function orderRoots(module: ir.Module): readonly ir.RootNode[] {
  const { roots } = module;
  let sorted: ir.RootNode[] | undefined;
  let runStart = 0;
  for (let i = 0; i <= roots.length; i++) {
    if (i < roots.length && !isBarrier(roots[i] as ir.RootNode, module)) {
      continue;
    }
    if (i - runStart > 1) {
      sorted ??= roots.slice();
      const run = sorted.slice(runStart, i);
      run.sort((a, b) => {
        const ha = hintOf(a, module) as string;
        const hb = hintOf(b, module) as string;
        return ha < hb ? -1 : ha > hb ? 1 : 0;
      });
      for (let k = 0; k < run.length; k++) {
        sorted[runStart + k] = run[k] as ir.RootNode;
      }
    }
    runStart = i + 1;
  }
  return sorted ?? roots;
}

// ---------------------------------------------------------------------------------------------
// Naming and printing
// ---------------------------------------------------------------------------------------------

function needsName(decl: ir.RootNode, scanned: Scanned): boolean {
  const kind = decl[0];
  return kind === ir.rawDeclKind ? scanned.selfNamed : kind !== ir.constAssertKind;
}

function isLocal(node: ir.IRNode): boolean {
  return typeof node === 'object' && (node[0] === ir.paramKind || ir.isLocalDecl(node));
}

/** Names the locals of one function, see `PrintContext.name` */
class Locals {
  readonly names = new Map<object, string>();
  readonly #used = new Set<string>();
  readonly #next = new Map<string, number>();
  readonly #avoid: Set<string>;
  readonly #rules: NamingRules;

  constructor(rules: NamingRules, avoid: Set<string>) {
    this.#rules = rules;
    this.#avoid = avoid;
  }

  name(decl: ir.ValueDecl): string {
    const base = this.#rules.base(decl[2]);
    let i = this.#next.get(base) ?? 0;
    let name = i === 0 ? base : `${base}_${i}`;
    while (this.#used.has(name) || this.#avoid.has(name) || this.#rules.isReserved(name)) {
      name = `${base}_${++i}`;
    }
    this.#next.set(base, i + 1);
    this.#used.add(name);
    this.names.set(decl, name);
    return name;
  }
}

export function checkEnable(disabled: ReadonlySet<string> | undefined, extension: string): void {
  if (disabled?.has(extension)) {
    throw new Error(
      `This shader requires '${extension}', but std.extensionEnabled('${extension}') returned false. Add '${extension}' to enableExtensions or guard every use of the feature.`,
    );
  }
}

/**
 * Flattens `module` into `state` with `printer`: discovery, names, order and printing. Commits
 * to `state` only when every declaration printed.
 */
export function flattenWith(
  printer: Printer,
  module: ir.Module,
  outer: FlattenState,
): FlattenResult {
  const state = outer.begin();
  const rules = printer.rules;

  const discovery = new Discovery(state, module);
  discovery.run(orderRoots(module));
  const { order, scanned } = discovery;

  // Fixed identifiers are reserved before any name is generated. One that an earlier flattening
  // into the same state generated is taken to mean that declaration (e.g. a template spelling a
  // name the linker returned).
  for (const decl of order) {
    for (const name of (scanned.get(decl) as Scanned).fixed) {
      state.fixed.set(name, true);
    }
  }

  const namingOrder = module.namePriority
    ? new Set([...module.namePriority.filter((node) => scanned.has(node)), ...order])
    : order;
  for (const decl of namingOrder) {
    if (!needsName(decl, scanned.get(decl) as Scanned)) {
      state.names.set(decl, '');
      continue;
    }
    const base = rules.base(hintOf(decl, module));
    let i = state.getData(randomNames)
      ? 1 + Math.floor(Math.random() * 1e9)
      : (state.counters.get(base) ?? 0);
    let name = i === 0 ? base : `${base}_${i}`;
    while (rules.isReserved(name) || state.fixed.has(name) || state.taken.has(name)) {
      name = `${base}_${++i}`;
    }
    state.counters.set(base, i + 1);
    state.taken.set(name, decl);
    state.names.set(decl, name);
  }

  // Printing
  let current: ir.RootNode = order[0] as ir.RootNode;
  let locals: Locals | undefined;
  let inferredTypes: Set<ir.StructTypeNode> | undefined;
  const ctx: PrintContext = {
    module,
    get decl() {
      return current;
    },
    name(decl) {
      if (isLocal(decl)) {
        if (!locals) {
          throw new Error(`${describe(decl)} is used outside of a function`);
        }
        return locals.names.get(decl) ?? locals.name(decl as ir.ValueDecl);
      }
      if (decl[0] === ir.structKind) inferredTypes?.delete(decl);
      const name = state.names.get(decl);
      if (name === undefined) {
        throw new Error(`Internal error: ${describe(decl)} was printed but not discovered`);
      }
      if (name === '') {
        throw new Error(`${describe(decl)} has no name to be referenced by`);
      }
      return name;
    },
    bindingIndex(attribute) {
      const index = attribute[1] ?? module.bindings?.get(attribute);
      if (index === undefined) {
        throw new Error(
          `The module has no index for @${attribute[0] === ir.groupKind ? 'group' : 'binding'} of ${describe(current)}`,
        );
      }
      return index;
    },
  };

  const declarations: FlattenedDeclaration[] = [];
  const enables: string[] = [];
  for (const decl of order) {
    const info = scanned.get(decl) as Scanned;
    current = decl;
    inferredTypes = info.inferredTypes;
    if (decl[0] === ir.fnKind || decl[0] === ir.rawDeclKind) {
      const avoid = new Set(info.fixed);
      for (const edge of info.edges) {
        const name = state.names.get(edge);
        if (name) avoid.add(name);
      }
      locals = new Locals(rules, avoid);
    } else {
      locals = undefined;
    }
    const code = printer.declaration(decl, ctx);
    const name = state.names.get(decl);
    // A generated name that raw text spells means that declaration (see the reservation above)
    const deps = info.edges;
    for (const fixed of info.fixed) {
      const owner = state.taken.get(fixed) as ir.RootNode | undefined;
      if (owner && owner !== decl) {
        addOnce(deps, owner);
        if (owner[0] === ir.structKind) inferredTypes?.delete(owner);
      }
    }
    declarations.push({
      node: decl,
      name: name === '' ? undefined : name,
      code,
      deps,
      inferredTypes,
      enables: info.enables,
    });
    for (const extension of info.enables) addOnce(enables, extension);
  }

  // Directives: the module's own, then the extensions its declarations need
  const directives: string[] = [];
  // A configured or inferred enable can precede a commented raw enable.
  // Deduplicate their spelling without losing comments from either source.
  const comments = new Map<string, string>();
  for (const [directive, comment] of module.directiveComments ?? []) {
    const text = printer.directive(directive);
    comments.set(text, (comments.get(text) ?? '') + comment);
  }
  const emit = (directive: ir.DirectiveNode) => {
    if (directive[0] === ir.enableKind) checkEnable(module.disabledExtensions, directive[1]);
    const text = printer.directive(directive);
    if (state.directives.has(text)) {
      return;
    }
    if (directive[0] === ir.diagnosticKind) {
      // One severity per rule in a module
      for (const severity of severities) {
        if (
          severity !== directive[1] &&
          state.directives.has(printer.directive([ir.diagnosticKind, severity, directive[2]]))
        ) {
          throw new Error(
            `The diagnostic rule '${directive[2]}' was already set to '${severity}', can't set it to '${directive[1]}'`,
          );
        }
      }
    }
    state.directives.set(text, true);
    directives.push((comments.get(text) ?? '') + text);
  };
  const explicit = module.directives;
  for (const directive of explicit) {
    if (ir.kindOf(directive) === ir.enableKind) emit(directive);
  }
  for (const extension of enables) emit([ir.enableKind, extension]);
  for (const directive of explicit) {
    if (ir.kindOf(directive) !== ir.enableKind) emit(directive);
  }

  let code = directives.join('\n');
  for (const declaration of declarations) {
    if (!declaration.code) continue;
    code += code === '' ? declaration.code : `\n\n${declaration.code}`;
  }
  if (code !== '') {
    code += '\n';
  }

  state.commit();
  return { code, directives, declarations };
}
