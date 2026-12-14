import {
  getName,
  WgslGenerator,
  type Snippet,
  type FunctionDefinitionOptions,
} from 'typegpu/~internal';
import {
  CrossShaderStageState,
  GlslGenerator,
} from '../../../../../packages/typegpu-gl/src/glslGenerator.ts';

import { NodeTypeCatalog } from '../../../../../packages/tinyest/src/index.ts';
import type { LocatedFunction, Range } from './sourcePositions.ts';
import {
  attributesOf,
  isStructSchema,
  TypeCatalog,
  typeText,
  type TraceStruct,
  type TypeToken,
} from './types.ts';

const nodeNames = Object.fromEntries(
  Object.entries(NodeTypeCatalog).map(([name, id]) => [id, name]),
);

export type Target = 'wgsl' | 'glsl';
export interface TraceNode {
  id: number;
  parent: number | null;
  kind: 'function' | 'parameter' | 'block' | 'statement' | 'expression';
  label: string;
  node: string;
  output: string;
  /** The snippet's type in WGSL syntax, with struct names inline. */
  dataType?: string;
  /** The same type, with structs as references into `TraceResult.structs`. */
  type?: TypeToken[];
  origin?: string;
  possibleSideEffects?: boolean;
  /** Set when the snippet's value is a struct schema itself, e.g. a constructor reference. */
  structRef?: number;
  /**
   * The loop iterations this node was generated in, outermost first. Unrolled loops generate
   * their body once per iteration, so the same source is visited several times.
   */
  iterations?: Iteration[];
  step: number;
  /** The function this node was generated within, if its source could be located. */
  fn?: number;
  /** Characters of the function's source that this node was transpiled from. */
  range?: Range;
  /** Set on identifiers that refer to something outside the function, e.g. `std.sin`. */
  external?: string;
  /**
   * On externals: names of global declarations (functions, structs, bindings...) this use
   * resolved to. Lets the UI tell whether generated code still refers to the resource.
   */
  references?: string[];
}
export interface Iteration {
  /** The `for...of` statement node. */
  loop: number;
  /** Which of the loop body's generations this is, starting at 0. */
  index: number;
}

/** A user-authored function, with source positions for the nodes generated within it. */
export interface TraceFunction {
  id: number;
  /** The function's identifier in the generated code. */
  name: string;
  source: string;
  /** Set when the source has no name for the function, but the build plugin gave it one. */
  assignedName?: string;
}
export interface TraceResult {
  code: string;
  nodes: TraceNode[];
  functions: TraceFunction[];
  structs: TraceStruct[];
  /** Everything declared in the shader, in the order it was added. */
  declarations: TraceDeclaration[];
  exports: string[];
}

/** A piece of the shader's global scope: a struct, function, binding, constant... */
export interface TraceDeclaration {
  id: number;
  name?: string;
  code: string;
  /** The step during which it was declared. */
  step: number;
}

const { identifier, booleanLiteral } = NodeTypeCatalog;
const isVerbose = (node: unknown): node is readonly [number, string | boolean] =>
  Array.isArray(node) &&
  node.length === 2 &&
  (node[0] === identifier || node[0] === booleanLiteral);

/** Shows verbose identifier and boolean nodes the way the plugin emits them. */
const plainJson = (node: unknown) =>
  JSON.stringify(node, (_, value: unknown) => (isVerbose(value) ? value[1] : value));

/** The name a declaration introduces, when `addDeclaration` isn't given one. */
function declaredName(code: string): string | undefined {
  const stripped = code
    .replace(/@\w+(\([^)]*\))?\s*/g, '')
    .replace(/layout\([^)]*\)\s*/g, '')
    .trimStart();
  return (
    /^(?:struct|fn|var(?:<[^>]*>)?|const|override|alias)\s+(\w+)/.exec(stripped)?.[1] ??
    // GLSL declarations put the type first: `uniform vec4 name;`, `vec3 name(...) {`.
    /^(?:(?:uniform|in|out|const|flat|smooth|highp|mediump|lowp)\s+)*\w+\s+(\w+)\s*[;=([{]/.exec(
      stripped,
    )?.[1]
  );
}

type ResolutionCtx = Parameters<WgslGenerator['initGenerator']>[0];

interface FunctionFrame {
  id: number;
  located: LocatedFunction | undefined;
}

// Use a zero-argument adapter so both backends share exactly the same instrumentation.
class NeutralGlslGenerator extends GlslGenerator {
  constructor() {
    super('neutral', new CrossShaderStageState());
  }
}

function inspectable(Base: typeof WgslGenerator) {
  return class extends Base {
    readonly nodes: TraceNode[] = [];
    readonly functions: TraceFunction[] = [];
    readonly types = new TypeCatalog();
    #stack: number[] = [];
    #frames: FunctionFrame[] = [];
    #step = 0;
    #source = '';
    #located = new Map<string, LocatedFunction>();
    /** Trace nodes whose snippet held a given object, so resolving it can be attributed. */
    #producers = new Map<unknown, number[]>();
    #references = new Map<number, Set<string>>();
    #declared = new Set<string>();
    readonly declarations: TraceDeclaration[] = [];
    /** How many times each `for...of` statement has generated its body so far. */
    #loopBodies = new Map<number, number>();
    #instrumented = new WeakSet<ResolutionCtx>();
    /** Items being resolved, innermost last. A function's definition happens within its own. */
    #resolving: unknown[] = [];

    override initGenerator(ctx: ResolutionCtx) {
      super.initGenerator(ctx);
      if (this.#instrumented.has(ctx)) return;
      this.#instrumented.add(ctx);
      // Observe, without changing, what the context resolves and declares.
      const resolve = ctx.resolve.bind(ctx);
      const addDeclaration = ctx.addDeclaration.bind(ctx);
      ctx.resolve = (item, schema) => {
        this.#resolving.push(item);
        let result: ReturnType<typeof resolve>;
        try {
          result = resolve(item, schema);
        } finally {
          this.#resolving.pop();
        }
        this.types.noteDeclaredName(item, result.value);
        if (/^\w+$/.test(result.value)) {
          // Attribute the name to nodes whose value was this item, and to the node being
          // generated, since some values (e.g. 'use gpu' functions) get wrapped before resolving.
          const current = this.#stack.at(-1);
          const ids = [
            ...(this.#producers.get(item) ?? []),
            ...(current === undefined ? [] : [current]),
          ];
          for (const id of ids) {
            const names = this.#references.get(id) ?? new Set();
            names.add(result.value);
            this.#references.set(id, names);
          }
        }
        return result;
      };
      ctx.addDeclaration = (code, name) => {
        const declared = name ?? declaredName(code);
        if (declared) this.#declared.add(declared);
        this.declarations.push({
          id: this.declarations.length,
          ...(declared && { name: declared }),
          code,
          // Declared while working towards the next step, e.g. a function once a call to it
          // has resolved it.
          step: this.#step + 1,
        });
        addDeclaration(code, name);
      };
    }

    /** Fills in data that's only known once resolution is complete. */
    finish() {
      // What's declared after the last step, like the entry point, shows with that step.
      for (const declaration of this.declarations) {
        declaration.step = Math.min(declaration.step, this.#step);
      }
      // Struct names are only final once they're declared.
      for (const node of this.nodes) {
        if (node.type) node.dataType = typeText(node.type, this.types.structs);
      }
      const parentOf = (node: TraceNode) =>
        node.parent === null ? undefined : this.nodes[node.parent];
      const firstChild = new Map<number, number>();
      for (const node of this.nodes) {
        if (node.parent !== null && !firstChild.has(node.parent))
          firstChild.set(node.parent, node.id);
      }
      for (const node of this.nodes) {
        if (!node.external) continue;
        // An external like `layout` is used through accesses (`layout.$.data`) and calls
        // (`square(x)`), which is where the resource actually gets resolved.
        const sources = [node];
        let top = node;
        for (
          let parent = parentOf(top);
          parent?.kind === 'expression' &&
          (parent.label === 'memberAccess' || parent.label === 'indexAccess');
          parent = parentOf(top)
        ) {
          sources.push(parent);
          top = parent;
        }
        const call = parentOf(top);
        if (call?.label === 'call' && firstChild.get(call.id) === top.id) sources.push(call);
        const references = new Set(
          sources.flatMap((source) => [...(this.#references.get(source.id) ?? [])]),
        );
        const declared = [...references].filter((name) => this.#declared.has(name));
        if (declared.length) node.references = declared;
      }
    }

    /**
     * Swaps the plugin's function bodies for equivalent ones that carry source positions,
     * so that generated nodes can be traced back to the characters they came from.
     */
    useSource(source: string, functions: LocatedFunction[]) {
      this.#source = source;
      for (const fn of functions) {
        if (!this.#located.has(fn.key)) this.#located.set(fn.key, fn);
      }
    }

    /**
     * Arguments are settled before the body is generated, so each parameter gets a step of its
     * own up front, turning its TypeScript into the WGSL parameter it became.
     */
    #parameters(fnId: number, located: LocatedFunction, options: FunctionDefinitionOptions) {
      const offset = located.range[0];
      const ids: number[] = [];
      located.params.forEach(([start, end], index) => {
        const arg = options.args[index];
        if (!arg) return;
        ids.push(this.nodes.length);
        const type = this.types.describe(arg.decoratedType);
        const attributes = attributesOf(arg.decoratedType);
        this.nodes.push({
          id: this.nodes.length,
          parent: fnId,
          kind: 'parameter',
          label: arg.name,
          node: this.#source.slice(start, end),
          output: `${attributes ? `${attributes} ` : ''}${arg.name}: ${typeText(type, this.types.structs)}`,
          type,
          step: ++this.#step,
          fn: fnId,
          range: [start - offset, end - offset],
        });
      });
      return ids;
    }

    /**
     * Swaps the parameters' provisional text for how the generated function actually declares
     * them, which is only known once it's done, and is spelled differently in each language.
     */
    #settleParameters(ids: number[], code: string, name: string) {
      const declared = parametersOf(code, name);
      if (declared?.length !== ids.length) return;
      ids.forEach((id, index) => {
        this.nodes[id].output = declared[index];
      });
    }

    /** The name the build plugin gave whatever is being resolved, found from the inside out. */
    #assignedName() {
      for (let index = this.#resolving.length - 1; index >= 0; index--) {
        const item = this.#resolving[index];
        if (item !== null && (typeof item === 'object' || typeof item === 'function')) {
          const name = getName(item);
          if (name) return name;
        }
      }
      return undefined;
    }

    #capture<T>(
      kind: TraceNode['kind'],
      node: unknown,
      run: () => T,
      describe: (
        value: T,
      ) => Pick<TraceNode, 'output' | 'type' | 'origin' | 'possibleSideEffects' | 'structRef'>,
      label?: string,
    ): T {
      if (this.nodes.length >= 5000)
        throw new Error('Trace exceeds 5,000 nodes. Try a smaller snippet.');
      const entry: TraceNode = {
        id: this.nodes.length,
        parent: this.#stack.at(-1) ?? null,
        kind,
        label:
          label ??
          (isVerbose(node)
            ? String(node[1])
            : Array.isArray(node)
              ? (nodeNames[node[0]] ?? String(node[0]))
              : String(node)),
        node: plainJson(node),
        output: '',
        step: 0,
      };
      const parent = entry.parent === null ? undefined : this.nodes[entry.parent];
      // Iterations don't carry over into called functions, which are traced on their own.
      if (kind !== 'function' && parent) {
        if (kind === 'block' && parent.kind === 'statement' && parent.label === 'forOf') {
          const index = this.#loopBodies.get(parent.id) ?? 0;
          this.#loopBodies.set(parent.id, index + 1);
          entry.iterations = [...(parent.iterations ?? []), { loop: parent.id, index }];
        } else if (parent.iterations) {
          entry.iterations = parent.iterations;
        }
      }
      const frame = this.#frames.at(-1);
      const range = frame?.located?.ranges.get(node);
      if (frame?.located && range) {
        const offset = frame.located.range[0];
        entry.fn = frame.id;
        entry.range = [range[0] - offset, range[1] - offset];
        if (
          isVerbose(node) &&
          node[0] === identifier &&
          frame.located.externalNames.has(String(node[1]))
        ) {
          entry.external = String(node[1]);
        }
      }
      this.nodes.push(entry);
      this.#stack.push(entry.id);
      try {
        const value = run();
        Object.assign(entry, describe(value));
        entry.step = ++this.#step;
        return value;
      } finally {
        this.#stack.pop();
      }
    }

    override functionDefinition(options: FunctionDefinitionOptions): string {
      const located = this.#located.get(JSON.stringify(options.body));
      return this.#capture(
        'function',
        options.body,
        () => {
          // oxlint-disable-next-line typescript/no-non-null-assertion -- #capture pushed this node.
          const id = this.#stack.at(-1)!;
          if (located) {
            const [start, end] = located.range;
            Object.assign(this.nodes[id], { fn: id, range: [0, end - start] });
            const assignedName = located.anonymous ? this.#assignedName() : undefined;
            this.functions.push({
              id,
              name: options.name,
              source: this.#source.slice(start, end),
              ...(assignedName && { assignedName }),
            });
          }
          const params = located ? this.#parameters(id, located, options) : [];
          this.#frames.push({ id, located });
          try {
            const code = super.functionDefinition(
              located ? { ...options, body: located.body } : options,
            );
            this.#settleParameters(params, code, options.name);
            return code;
          } finally {
            this.#frames.pop();
          }
        },
        (output) => ({ output }),
        options.name,
      );
    }

    protected override _block(...args: Parameters<WgslGenerator['_block']>) {
      // Blocks the generator makes up, e.g. around an `else if`, have no source to show, and
      // would only add a step where nothing visibly happens.
      const located = this.#frames.at(-1)?.located;
      if (located && !located.ranges.has(args[0])) return super._block(...args);
      return this.#capture(
        'block',
        args[0],
        () => super._block(...args),
        (value) => ({ output: value.code }),
      );
    }

    protected override _statement(...args: Parameters<WgslGenerator['_statement']>) {
      return this.#capture(
        'statement',
        args[0],
        () => super._statement(...args),
        (value) => ({ output: value.code }),
      );
    }

    protected override _expression(...args: Parameters<WgslGenerator['_expression']>): Snippet {
      return this.#capture(
        'expression',
        args[0],
        () => {
          // oxlint-disable-next-line typescript/no-non-null-assertion -- #capture pushed this node.
          const id = this.#stack.at(-1)!;
          const snippet = super._expression(...args);
          const value: unknown = snippet.value;
          if (value !== null && (typeof value === 'object' || typeof value === 'function')) {
            this.#producers.set(value, [...(this.#producers.get(value) ?? []), id]);
          }
          return snippet;
        },
        (value) => ({
          // Do not resolve values for inspection: doing so would alter the trace and
          // can register dependencies that the generator would otherwise prune.
          // Generated code always has a WGSL type. A string without one is a JS string
          // constant, so it's quoted to tell it apart from code.
          output:
            typeof value.value === 'string' && typeof value.dataType === 'symbol'
              ? JSON.stringify(value.value)
              : displayValue(value.value),
          type: this.types.describe(value.dataType),
          origin: value.origin,
          possibleSideEffects: value.possibleSideEffects,
          structRef: isStructSchema(value.value) ? this.types.structId(value.value) : undefined,
        }),
      );
    }
  };
}

/**
 * The parameters in a generated function's header, as declared, e.g. `p: vec2f` in WGSL or
 * `vec2 p` in GLSL. Undefined when the header can't be found.
 */
function parametersOf(code: string, name: string): string[] | undefined {
  const open = code.search(new RegExp(`\\b${name.replace(/[$]/g, '\\$&')}\\s*\\(`));
  if (open === -1) return undefined;
  const params: string[] = [];
  let depth = 0;
  let current = '';
  for (let index = code.indexOf('(', open); index < code.length; index++) {
    const char = code[index];
    if (char === '(') depth++;
    if (char === ')') depth--;
    if (depth === 0) {
      if (current.trim()) params.push(current.trim());
      return params;
    }
    if (depth === 1 && (char === ',' || char === '(')) {
      if (char === ',') params.push(current.trim());
      current = '';
    } else {
      current += char;
    }
  }
  return undefined;
}

/**
 * Swaps placeholders that are only settled once the whole shader is done, like the group of a
 * binding (`@group(#BIND_GROUP_LAYOUT_0#)`), for what they became in the final `code`.
 */
export function settleDeclarations(declarations: TraceDeclaration[], code: string) {
  for (const declaration of declarations) {
    if (!/#\w+#/.test(declaration.code)) continue;
    const pattern = declaration.code
      .trim()
      .split(/(#\w+#)/)
      .map((part, index) => (index % 2 ? '\\w+' : part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
      .join('');
    const settled = new RegExp(pattern).exec(code)?.[0];
    if (settled) declaration.code = settled;
  }
}

function displayValue(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean' || value == null)
    return String(value);
  if (typeof value === 'function') return `[function ${value.name || 'anonymous'}]`;
  // These are compile-time objects, not necessarily shader text.
  return '[compile-time object]';
}

export const InspectableWgslGenerator = inspectable(WgslGenerator);
export const InspectableGlslGenerator = inspectable(NeutralGlslGenerator);
