/**
 * Linker sweep: runs `unstable_link` / `unstable_linker` on every pipeline an example creates and
 * compares the outputs with what the pipelines resolve on their own.
 *
 * Off by default. Enabled with `LINKER_SWEEP=1` (record only) or `LINKER_SWEEP=strict` (also
 * fail the example's test on any failed check). With `LINKER_SWEEP_OUT=<dir>`, one JSON file per
 * example is written there (every module, for validation with other compilers). Naga validation
 * runs when `naga` is on the PATH.
 */

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { tgpu, unstable_link, unstable_linker } from 'typegpu';
import { getName } from 'typegpu/~internal';

export const sweepMode = process.env.LINKER_SWEEP;

type AnyPipeline = { [key: symbol]: unknown };
type Kind = 'render' | 'compute' | 'guarded';

interface OwnResolution {
  code: string;
  usedBindGroupLayouts: unknown[];
  catchall: [number, { layout: { entries: Record<string, unknown> } }] | undefined;
  usedImmediate: unknown;
  logResources: unknown;
}

interface Captured {
  kind: Kind;
  pipeline: AnyPipeline;
  root: { nameRegistrySetting: 'strict' | 'random'; enabledFeatures: ReadonlySet<string> };
  own: OwnResolution | undefined;
}

export interface CheckResult {
  check: 1 | 2 | 3 | 4;
  pipeline?: string | undefined;
  stage?: string | undefined;
  ok: boolean;
  detail?: string | undefined;
}

export interface ModuleDump {
  /** e.g. `own:2`, `c1:2`, `c2:2`, `c3:compute:fooMain`, `c4:2` */
  key: string;
  code: string;
}

export interface SweepDump {
  example: string;
  pipelines: { index: number; kind: Kind; name: string | undefined }[];
  unattributedShaderModules: number;
  /** Labels of the `createShaderModule` calls whose code no captured pipeline produced */
  unattributedLabels: string[];
  results: CheckResult[];
  notes: string[];
  modules: ModuleDump[];
  timing: { separateMs: number; linkMs: number; pipelines: number } | undefined;
  /** The pipeline layout of each output, as `GPUBindGroupLayoutDescriptor`s (`null` for holes) */
  pipelineLayouts: { key: string; kind: Kind; layouts: (object | null)[] }[];
  error?: string | undefined;
  /** Why the example couldn't be run */
  skipped?: string | undefined;
}

export function emptyDump(example: string): SweepDump {
  return {
    example,
    pipelines: [],
    unattributedShaderModules: 0,
    unattributedLabels: [],
    results: [],
    notes: [],
    modules: [],
    timing: undefined,
    pipelineLayouts: [],
  };
}

/** The descriptors `root.unwrap(layout)` would create, without a device */
function layoutDescriptors(layouts: unknown[]): (object | null)[] {
  const unwrapper = { device: { createBindGroupLayout: (descriptor: object) => descriptor } };
  return Array.from(layouts, (layout) =>
    layout ? (layout as { unwrap(u: unknown): object }).unwrap(unwrapper) : null,
  );
}

const extensionFeatures: Record<string, string> = {
  f16: 'shader-f16',
  clip_distances: 'clip-distances',
  dual_source_blending: 'dual-source-blending',
  subgroups: 'subgroups',
  primitive_index: 'primitive-index',
};

function internalSymbol(obj: object): symbol {
  const symbol = Object.getOwnPropertySymbols(obj).find((s) =>
    s.description?.endsWith(':$internal'),
  );
  if (!symbol) throw new Error('No $internal symbol');
  return symbol;
}

function nameOf(obj: unknown): string | undefined {
  return obj === undefined ? undefined : (getName(obj) ?? '<unnamed>');
}

let hasNagaCache: boolean | undefined;
function hasNaga() {
  if (hasNagaCache === undefined) {
    try {
      execFileSync('naga', ['--version'], { stdio: 'ignore' });
      hasNagaCache = true;
    } catch {
      hasNagaCache = false;
    }
  }
  return hasNagaCache;
}

const nagaCache = new Map<string, string | null>();
/** `null` when valid, the error otherwise, `undefined` when Naga is missing */
function naga(code: string): string | null | undefined {
  if (!hasNaga()) return undefined;
  const cached = nagaCache.get(code);
  if (cached !== undefined) return cached;
  const dir = mkdtempSync(join(tmpdir(), 'tgpu-sweep-'));
  let result: string | null = null;
  try {
    const file = join(dir, 'shader.wgsl');
    writeFileSync(file, code);
    execFileSync('naga', [file], { stdio: 'pipe' });
  } catch (error) {
    const stderr = (error as { stderr?: Buffer }).stderr?.toString() ?? String(error);
    // oxlint-disable-next-line no-control-regex -- ANSI colors
    result = stderr.replace(/\u001b\[[0-9;]*m/g, '').trim();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  nagaCache.set(code, result);
  return result;
}

/** Every `@group(g) @binding(b) var... name` of a module */
function bindingsOf(code: string): Map<string, string> {
  const result = new Map<string, string>();
  const re =
    /@group\((\d+)\)\s*@binding\((\d+)\)\s*var(?:<[^>]*>)?\s+([\p{XID_Start}_][\p{XID_Continue}]*)/gu;
  for (const m of code.matchAll(re)) result.set(m[3], `${m[1]}/${m[2]}`);
  return result;
}

/**
 * Whether every `@group(g) @binding(b) var` of an output sits at an entry of the kind its
 * declaration needs, in the layout the output reports at index `g`.
 */
function layoutProblems(out: { code: string; usedBindGroupLayouts: unknown[] }): string[] {
  const problems: string[] = [];
  const re =
    /@group\((\d+)\)\s*@binding\((\d+)\)\s*var(<[^>]*>)?\s+([\p{XID_Start}_][\p{XID_Continue}]*)\s*:\s*([\w]+)/gu;
  for (const m of out.code.matchAll(re)) {
    const [, g, b, space, name, type] = m as unknown as string[];
    const layout = out.usedBindGroupLayouts[Number(g)] as
      | { entries: Record<string, Record<string, unknown> | null> }
      | undefined;
    if (!layout) {
      problems.push(`${name} is in @group(${g}), which the output reports no layout for`);
      continue;
    }
    const entry = Object.values(layout.entries)[Number(b)];
    if (!entry) {
      problems.push(`${name} is @group(${g}) @binding(${b}), an empty slot of ${nameOf(layout)}`);
      continue;
    }
    const kind = space?.startsWith('<uniform')
      ? 'uniform'
      : space?.startsWith('<storage')
        ? 'storage'
        : type?.startsWith('texture_storage')
          ? 'storageTexture'
          : type === 'texture_external'
            ? 'externalTexture'
            : type?.startsWith('texture')
              ? 'texture'
              : type?.startsWith('sampler')
                ? 'sampler'
                : 'unknown';
    if (!(kind in entry)) {
      problems.push(
        `${name} (${kind}) is @group(${g}) @binding(${b}), a [${Object.keys(entry)}] entry of ${nameOf(layout)}`,
      );
    }
  }
  return problems;
}

/** WebGPU's default limits, which every adapter supports */
const defaultLimits = {
  maxBindGroups: 4,
  maxStorageBuffersPerShaderStage: 8,
  maxUniformBuffersPerShaderStage: 12,
  maxSampledTexturesPerShaderStage: 16,
  maxSamplersPerShaderStage: 16,
  maxStorageTexturesPerShaderStage: 4,
};

/**
 * What a pipeline layout made of `layouts` exceeds of the default limits, for the stages of a
 * `kind` pipeline (entries count whether or not the shader uses them).
 */
function limitProblems(layouts: unknown[], kind: Kind): string[] {
  const problems: string[] = [];
  if (layouts.length > defaultLimits.maxBindGroups) {
    problems.push(`${layouts.length} bind group slots (max ${defaultLimits.maxBindGroups})`);
  }
  const stages = kind === 'render' ? ['vertex', 'fragment'] : ['compute'];
  for (const stage of stages) {
    const count = { storage: 0, uniform: 0, texture: 0, sampler: 0, storageTexture: 0 };
    for (const layout of layouts) {
      if (!layout) continue;
      for (const entry of Object.values(
        (layout as { entries: Record<string, Record<string, unknown> | null> }).entries,
      )) {
        if (!entry) continue;
        const writable =
          ('storage' in entry && entry.access === 'mutable') ||
          ('storageTexture' in entry &&
            (entry.storageTexture as { access?: string }).access !== 'read-only');
        const visibility =
          (entry.visibility as string[] | undefined) ??
          (writable ? ['compute', 'fragment'] : ['compute', 'vertex', 'fragment']);
        if (!visibility.includes(stage)) continue;
        if ('externalTexture' in entry) {
          count.texture += 4;
          count.sampler += 1;
          count.uniform += 1;
        }
        for (const key of Object.keys(count) as (keyof typeof count)[]) {
          if (key in entry) count[key]++;
        }
      }
    }
    const limits: [keyof typeof count, number][] = [
      ['storage', defaultLimits.maxStorageBuffersPerShaderStage],
      ['uniform', defaultLimits.maxUniformBuffersPerShaderStage],
      ['texture', defaultLimits.maxSampledTexturesPerShaderStage],
      ['sampler', defaultLimits.maxSamplersPerShaderStage],
      ['storageTexture', defaultLimits.maxStorageTexturesPerShaderStage],
    ];
    for (const [key, max] of limits) {
      if (count[key] > max) problems.push(`${stage}: ${count[key]} ${key} entries (max ${max})`);
    }
  }
  return problems;
}

/** Splits a module into its top-level declarations, with numbers and name suffixes erased */
function normalizedDecls(code: string): string[] {
  return code.split(/\n\n(?=\S)/).map((decl) =>
    decl
      .replace(/@group\(\d+\)/g, '@group(G)')
      .replace(/@binding\(\d+\)/g, '@binding(B)')
      .replace(/\b([\p{XID_Start}_][\p{XID_Continue}]*?)_\d+\b/gu, '$1'),
  );
}

function compareModulo(a: string, b: string): 'same' | 'names-or-numbers' | 'order' | 'different' {
  if (a === b) return 'same';
  const na = normalizedDecls(a);
  const nb = normalizedDecls(b);
  if (na.join('\n\n') === nb.join('\n\n')) return 'names-or-numbers';
  if ([...na].toSorted().join('\n\n') === [...nb].toSorted().join('\n\n')) return 'order';
  return 'different';
}

function firstDiff(a: string, b: string): string {
  const la = a.split('\n');
  const lb = b.split('\n');
  for (let i = 0; i < Math.max(la.length, lb.length); i++) {
    if (la[i] !== lb[i]) {
      return `line ${i + 1}:\n  - ${la[i] ?? '<eof>'}\n  + ${lb[i] ?? '<eof>'}`;
    }
  }
  return '';
}

function entriesShape(entries: Record<string, unknown>) {
  return Object.entries(entries).map(([key, entry]) => [
    key,
    Object.entries(entry as object).map(([k, v]) => [k, typeof v === 'object' ? v : String(v)]),
  ]);
}

function sameEntries(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  const sa = entriesShape(a);
  const sb = entriesShape(b);
  if (sa.length !== sb.length) return false;
  for (let i = 0; i < sa.length; i++) {
    const [ka, va] = sa[i] as [string, [string, unknown][]];
    const [kb, vb] = sb[i] as [string, [string, unknown][]];
    if (ka !== kb || va.length !== vb.length) return false;
    for (let j = 0; j < va.length; j++) {
      const [pa, xa] = va[j];
      const [pb, xb] = vb[j];
      if (pa !== pb) return false;
      // Schemas are shared objects; anything else compares by value
      if (xa !== xb && JSON.stringify(xa) !== JSON.stringify(xb)) return false;
    }
  }
  return true;
}

/** The catch-all layouts are new objects per resolve, so they're compared separately */
function compareLayouts(
  own: unknown[],
  linked: unknown[],
  ownCatchall: number | undefined,
  linkCatchall: number | undefined,
): string | undefined {
  const len = Math.max(own.length, linked.length);
  for (let i = 0; i < len; i++) {
    if (i === ownCatchall && i === linkCatchall) continue;
    const a = own[i];
    const b = linked[i];
    if (a === b) continue;
    return `usedBindGroupLayouts[${i}]: own ${a === undefined ? 'hole' : nameOf(a)}, link ${
      b === undefined ? 'hole' : nameOf(b)
    }`;
  }
  return undefined;
}

/**
 * Installs the pipeline-creation hooks. Returns the captured pipelines and an `uninstall`.
 * The hooks wrap the shared base prototype of every root (and of `root.with(...)`), so pipelines
 * made through slot bindings are captured too.
 */
export function installSweepHooks(device: GPUDevice) {
  const captured: Captured[] = [];
  const probe = tgpu.initFromDevice({ device });
  const base = Object.getPrototypeOf(Object.getPrototypeOf(probe)) as Record<string, unknown>;
  const originals = {
    createRenderPipeline: base.createRenderPipeline as (...args: unknown[]) => AnyPipeline,
    createComputePipeline: base.createComputePipeline as (...args: unknown[]) => AnyPipeline,
    createGuardedComputePipeline: base.createGuardedComputePipeline as (
      ...args: unknown[]
    ) => AnyPipeline,
  };
  let guardedDepth = 0;

  function capture(kind: Kind, pipeline: AnyPipeline, self: object) {
    const internal = pipeline[internalSymbol(pipeline)] as {
      core: Record<string, unknown>;
      root: Captured['root'];
    };
    const entry: Captured = { kind, pipeline, root: internal.root, own: undefined };
    const core = internal.core;
    const original = core.resolveAndCreateShaderModule as () => {
      resolutionResult: OwnResolution;
    };
    core.resolveAndCreateShaderModule = function (this: unknown) {
      const result = original.call(this);
      entry.own = result.resolutionResult;
      return result;
    };
    void self;
    captured.push(entry);
  }

  base.createRenderPipeline = function (this: object, ...args: unknown[]) {
    const pipeline = originals.createRenderPipeline.apply(this, args);
    capture('render', pipeline, this);
    return pipeline;
  };
  base.createComputePipeline = function (this: object, ...args: unknown[]) {
    const pipeline = originals.createComputePipeline.apply(this, args);
    capture(guardedDepth > 0 ? 'guarded' : 'compute', pipeline, this);
    return pipeline;
  };
  base.createGuardedComputePipeline = function (this: object, ...args: unknown[]) {
    guardedDepth++;
    try {
      return originals.createGuardedComputePipeline.apply(this, args);
    } finally {
      guardedDepth--;
    }
  };

  return {
    captured,
    uninstall() {
      Object.assign(base, originals);
    },
  };
}

function timed<T>(f: () => T): [T, number] {
  const start = performance.now();
  const value = f();
  return [value, performance.now() - start];
}

/** Runs the four checks on what an example created. Never throws; failures are recorded. */
export function runSweep(
  example: string,
  captured: Captured[],
  device: {
    mock?: {
      createShaderModule?: { mock?: { calls?: [{ code: string; label?: string }][] } };
    };
  },
): SweepDump {
  const dump = emptyDump(example);
  const results = dump.results;
  const modules = dump.modules;

  try {
    // Pipelines the example created but never used are resolved here
    for (const entry of captured) {
      if (!entry.own) {
        try {
          const internal = entry.pipeline[internalSymbol(entry.pipeline)] as {
            core: { unwrap(): unknown };
          };
          internal.core.unwrap();
        } catch (error) {
          dump.notes.push(`could not resolve an unused pipeline: ${String(error)}`);
        }
      }
    }
    const pipes = captured.filter((c) => c.own);
    pipes.forEach((c, index) => {
      dump.pipelines.push({ index, kind: c.kind, name: nameOf(c.pipeline) });
      modules.push({ key: `own:${index}`, code: c.own?.code ?? '' });
    });
    const calls = device.mock?.createShaderModule?.mock?.calls ?? [];
    const ownCodes = new Set(pipes.map((c) => c.own?.code));
    for (const [descriptor] of calls) {
      if (!ownCodes.has(descriptor.code)) {
        dump.unattributedShaderModules++;
        dump.unattributedLabels.push(descriptor.label ?? '<no label>');
      }
    }
    if (pipes.length === 0) return dump;

    const root = pipes[0]?.root;
    if (pipes.some((p) => p.root !== root)) dump.notes.push('pipelines of more than one root');
    const options = {
      names: root.nameRegistrySetting,
      enableExtensions: Object.entries(extensionFeatures)
        .filter(([, feature]) => root.enabledFeatures.has(feature))
        .map(([ext]) => ext) as never,
    };
    // For the links of every pipeline of an example (checks 2 to 4). `LINKER_SWEEP_GROUPS=item`
    // numbers bind groups per pipeline instead of once for the whole link.
    const shared = {
      ...options,
      groupsPer: process.env.LINKER_SWEEP_GROUPS === 'item' ? ('item' as const) : ('link' as const),
    };

    // Check 1: one pipeline, one link
    const check1: (string | undefined)[] = [];
    pipes.forEach((c, index) => {
      const own = c.own as OwnResolution;
      try {
        const out = unstable_link([c.pipeline as never], options).output([c.pipeline as never]);
        check1[index] = out.code;
        modules.push({ key: `c1:${index}`, code: out.code });
        const problems: string[] = [];
        dump.pipelineLayouts.push({
          key: `own:${index}`,
          kind: c.kind,
          layouts: layoutDescriptors(own.usedBindGroupLayouts),
        });
        for (const p of limitProblems(own.usedBindGroupLayouts, c.kind)) {
          dump.notes.push(`limits, own resolution ${index}: ${p}`);
        }
        // The checker itself, on the pipeline's own resolution (should never fire)
        for (const p of layoutProblems(own)) dump.notes.push(`own resolution ${index}: ${p}`);
        if (out.code !== own.code)
          problems.push(`code differs at ${firstDiff(own.code, out.code)}`);
        const layouts = compareLayouts(
          own.usedBindGroupLayouts,
          out.usedBindGroupLayouts,
          own.catchall?.[0],
          out.catchall?.[0],
        );
        if (layouts) problems.push(layouts);
        if ((own.catchall === undefined) !== (out.catchall === undefined)) {
          problems.push(`catchall: own ${own.catchall?.[0]}, link ${out.catchall?.[0]}`);
        } else if (own.catchall && out.catchall) {
          if (own.catchall[0] !== out.catchall[0]) {
            problems.push(`catchall index: own ${own.catchall[0]}, link ${out.catchall[0]}`);
          }
          if (
            !sameEntries(own.catchall[1].layout.entries, out.catchall[1].layout.entries as never)
          ) {
            problems.push(
              `catchall entries: own [${Object.keys(own.catchall[1].layout.entries)}], link [${Object.keys(
                out.catchall[1].layout.entries,
              )}]`,
            );
          }
        }
        if (own.usedImmediate !== out.usedImmediate) {
          problems.push(
            `usedImmediate: own ${nameOf(own.usedImmediate)}, link ${nameOf(out.usedImmediate)}`,
          );
        }
        if ((own.logResources === undefined) !== (out.logResources === undefined)) {
          problems.push(
            `logResources: own ${own.logResources ? 'defined' : 'undefined'}, link ${
              out.logResources ? 'defined' : 'undefined'
            }`,
          );
        }
        results.push({
          check: 1,
          pipeline: String(index),
          ok: problems.length === 0,
          detail: problems.join('\n') || undefined,
        });
      } catch (error) {
        results.push({
          check: 1,
          pipeline: String(index),
          ok: false,
          detail: `threw: ${String(error)}`,
        });
      }
    });

    // Timing: N separate resolves against one link plus N outputs
    if (pipes.length > 1) {
      try {
        const [, separateMs] = timed(() => {
          for (const c of pipes) tgpu.resolve([c.pipeline as never], options);
        });
        const [, linkMs] = timed(() => {
          const l = unstable_link(pipes.map((c) => c.pipeline) as never, shared);
          for (const c of pipes) l.output([c.pipeline as never]);
        });
        dump.timing = { separateMs, linkMs, pipelines: pipes.length };
      } catch (error) {
        dump.notes.push(`timing failed: ${String(error)}`);
      }
    }

    // Check 2: all pipelines in one link
    let linked: ReturnType<typeof unstable_link> | undefined;
    const check2: (string | undefined)[] = [];
    try {
      linked = unstable_link(pipes.map((c) => c.pipeline) as never, shared);
    } catch (error) {
      results.push({ check: 2, ok: false, detail: `link threw: ${String(error)}` });
    }
    if (linked) {
      const seen = new Map<string, { slot: string; from: number }>();
      const slotOwner = new Map<string, { name: string; from: number }>();
      pipes.forEach((c, index) => {
        try {
          const out = linked.output([c.pipeline as never]);
          check2[index] = out.code;
          modules.push({ key: `c2:${index}`, code: out.code });
          const problems: string[] = [];
          const nagaError = naga(out.code);
          if (nagaError) problems.push(`naga: ${nagaError.split('\n').slice(0, 6).join('\n')}`);
          problems.push(...layoutProblems(out));
          dump.pipelineLayouts.push({
            key: `c2:${index}`,
            kind: c.kind,
            layouts: layoutDescriptors(out.usedBindGroupLayouts),
          });
          const ownLimits = limitProblems((c.own as OwnResolution).usedBindGroupLayouts, c.kind);
          for (const p of limitProblems(out.usedBindGroupLayouts, c.kind)) {
            if (!ownLimits.includes(p)) problems.push(`limits: ${p}`);
          }
          for (const [name, slot] of bindingsOf(out.code)) {
            const prior = seen.get(name);
            if (prior && prior.slot !== slot) {
              problems.push(`${name} is ${slot} here, ${prior.slot} in output ${prior.from}`);
            }
            seen.set(name, prior ?? { slot, from: index });
            const owner = slotOwner.get(slot);
            if (owner && owner.name !== name) {
              dump.notes.push(
                `check 2: ${slot} is '${name}' in output ${index}, '${owner.name}' in output ${owner.from}`,
              );
            }
            if (!owner) slotOwner.set(slot, { name, from: index });
          }
          // The layouts of the output, as a set, against the pipeline's own
          const own = c.own as OwnResolution;
          const ownSet = new Set(
            own.usedBindGroupLayouts.filter((l, i) => l && i !== own.catchall?.[0]),
          );
          const linkSet = new Set<unknown>(
            out.usedBindGroupLayouts.filter((l, i) => l && i !== out.catchall?.[0]),
          );
          if (ownSet.size !== linkSet.size || [...ownSet].some((l) => !linkSet.has(l))) {
            problems.push('uses a different set of explicit layouts than the pipeline itself');
          }
          if ((own.catchall === undefined) !== (out.catchall === undefined)) {
            problems.push('catch-all use differs from the pipeline itself');
          }
          if (own.usedImmediate !== out.usedImmediate) problems.push('usedImmediate differs');
          if ((own.logResources === undefined) !== (out.logResources === undefined)) {
            problems.push('logResources defined-ness differs');
          }
          const c1 = check1[index];
          if (c1 !== undefined) {
            const cmp = compareModulo(c1, out.code);
            if (cmp === 'order' || cmp === 'different') {
              dump.notes.push(
                `check 2 vs 1, pipeline ${index}: ${cmp}${cmp === 'different' ? `\n${firstDiff(c1, out.code)}` : ''}`,
              );
            }
          }
          results.push({
            check: 2,
            pipeline: String(index),
            ok: problems.length === 0,
            detail: problems.join('\n') || undefined,
          });
        } catch (error) {
          results.push({
            check: 2,
            pipeline: String(index),
            ok: false,
            detail: `threw: ${String(error)}`,
          });
        }
      });

      // Check 3: per-stage outputs
      for (const { stage, record } of linked.entryPoints) {
        try {
          const out = linked.output([record]);
          modules.push({ key: `c3:${stage}:${record.name}`, code: out.code });
          const nagaError = naga(out.code);
          const problems = layoutProblems(out);
          if (nagaError) problems.push(`naga: ${nagaError.split('\n').slice(0, 6).join('\n')}`);
          results.push({
            check: 3,
            stage: `${stage}:${record.name}`,
            ok: problems.length === 0,
            detail: problems.join('\n') || undefined,
          });
        } catch (error) {
          results.push({
            check: 3,
            stage: `${stage}:${record.name}`,
            ok: false,
            detail: `threw: ${String(error)}`,
          });
        }
      }
    }

    // Check 4: incremental
    try {
      const linker = unstable_linker(shared);
      for (const c of pipes) linker.describe([c.pipeline as never]);
      const recordsBefore = [...linker.records];
      const linkerOutputs = pipes.map((c) => linker.output([c.pipeline as never]));
      const outputs = linkerOutputs.map((out) => out.code);
      const seen4 = new Map<string, string>();
      outputs.forEach((code, index) => {
        const pipe = pipes[index];
        if (!pipe) {
          return;
        }
        modules.push({ key: `c4:${index}`, code });
        const problems: string[] = [];
        problems.push(...layoutProblems(linkerOutputs[index] as never));
        dump.pipelineLayouts.push({
          key: `c4:${index}`,
          kind: pipe.kind,
          layouts: layoutDescriptors(
            (linkerOutputs[index] as { usedBindGroupLayouts: unknown[] }).usedBindGroupLayouts,
          ),
        });
        const ownLimits = limitProblems(
          (pipe.own as OwnResolution).usedBindGroupLayouts,
          pipe.kind,
        );
        for (const p of limitProblems(
          (linkerOutputs[index] as { usedBindGroupLayouts: unknown[] }).usedBindGroupLayouts,
          pipe.kind,
        )) {
          if (!ownLimits.includes(p)) problems.push(`limits: ${p}`);
        }
        for (const [name, slot] of bindingsOf(code)) {
          const prior = seen4.get(name);
          if (prior && prior !== slot) problems.push(`${name} is ${slot} here, ${prior} elsewhere`);
          seen4.set(name, prior ?? slot);
        }
        const nagaError = naga(code);
        if (nagaError) problems.push(`naga: ${nagaError.split('\n').slice(0, 6).join('\n')}`);
        if (check2[index] !== undefined && code !== check2[index]) {
          const sameModuloGroups =
            check2[index]?.replace(/@group\(\d+\)/g, '@group(G)') ===
            code.replace(/@group\(\d+\)/g, '@group(G)');
          const message = `differs from check 2 ${
            sameModuloGroups ? 'only in @group numbers' : 'beyond @group numbers'
          } at ${firstDiff(check2[index], code)}`;
          if (sameModuloGroups) dump.notes.push(`check 4, pipeline ${index}: ${message}`);
          else problems.push(message);
        }
        results.push({
          check: 4,
          pipeline: String(index),
          ok: problems.length === 0,
          detail: problems.join('\n') || undefined,
        });
      });
      const again = linker.describe(pipes.map((c) => c.pipeline) as never);
      const after = pipes.map((c) => linker.output([c.pipeline as never]).code);
      const problems: string[] = [];
      if (again.fresh.length > 0) {
        problems.push(
          `describe again: ${again.fresh.length} fresh (${again.fresh.map((r) => r.name).join(', ')})`,
        );
      }
      if (
        linker.records.length !== recordsBefore.length ||
        linker.records.some((r, i) => r !== recordsBefore[i])
      ) {
        problems.push('records changed on describe again');
      }
      if (after.some((code, i) => code !== outputs[i]))
        problems.push('outputs changed on describe again');
      results.push({
        check: 4,
        pipeline: 'again',
        ok: problems.length === 0,
        detail: problems.join('\n') || undefined,
      });
    } catch (error) {
      results.push({ check: 4, ok: false, detail: `threw: ${String(error)}` });
    }
  } catch (error) {
    dump.error = String((error as Error)?.stack ?? error);
  }
  return dump;
}

export function writeSweep(dump: SweepDump) {
  const dir = process.env.LINKER_SWEEP_OUT;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, `${dump.example.replaceAll('/', '__')}.json`),
    JSON.stringify(dump, null, 1),
  );
}
