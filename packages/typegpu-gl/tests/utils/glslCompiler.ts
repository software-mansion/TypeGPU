import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect } from 'vitest';
import { resolveGlsl as resolveGlslImpl, type GlslStages } from '../../src/index.ts';
import { resolveGlslMapKernel as resolveGlslMapKernelImpl } from '../../src/glOptions.ts';
import { GLSL_HEADER, type GlslMapKernel } from '../../src/glsl/stages.ts';

/**
 * Every piece of GLSL the tests produce is compiled (and pairs of stages linked) by a real
 * WebGL 2 implementation: Chromium's headless shell, through ANGLE on SwiftShader. Snapshots
 * alone can't tell valid GLSL from invalid GLSL.
 */

interface Recorded {
  test: string;
  /** A pair of stages, or stage-less declarations (compiled as a fragment shader) */
  vertex?: string | undefined;
  fragment?: string | undefined;
  declarations?: string | undefined;
}

const recorded: Recorded[] = [];
const externs = new Map<string, string>();

function currentTest(): string {
  return expect.getState().currentTestName ?? '<outside of a test>';
}

export function recordStages(vertex: string | undefined, fragment: string | undefined) {
  recorded.push({ test: currentTest(), vertex, fragment });
}

const joined = new WeakMap<object, Recorded>();

/**
 * Outputs flattened with the same `state` (a shared namespace) are only valid together: they
 * are compiled as one shader, joined in the order the flattenings finished (a nested resolve
 * finishes before the one it's nested in).
 */
export function recordDeclarations(code: string, state?: object) {
  const earlier = state && joined.get(state);
  if (earlier && earlier.test === currentTest()) {
    earlier.declarations = `${earlier.declarations}\n\n${code}`;
    return;
  }
  const entry: Recorded = { test: currentTest(), declarations: code };
  if (state) joined.set(state, entry);
  recorded.push(entry);
}

/**
 * For tests whose GLSL refers to things declared outside of it (e.g. raw code snippets): the
 * declarations are put in front of it when compiling.
 */
export function declareForGlslCompilation(code: string) {
  externs.set(currentTest(), code);
}

/** `resolveGlsl` that also compiles what it returns */
export function resolveGlsl(...args: Parameters<typeof resolveGlslImpl>): GlslStages {
  const stages = resolveGlslImpl(...args);
  recordStages(stages.vertex, stages.fragment);
  return stages;
}

export function resolveGlslMapKernel(
  ...args: Parameters<typeof resolveGlslMapKernelImpl>
): GlslMapKernel {
  const kernel = resolveGlslMapKernelImpl(...args);
  recordStages(kernel.vertex, kernel.fragment);
  return kernel;
}

/** The headless shell that Playwright installs, or one given through `CHROME_HEADLESS_SHELL` */
export function findHeadlessShell(): string | undefined {
  if (process.env.CHROME_HEADLESS_SHELL) {
    return process.env.CHROME_HEADLESS_SHELL;
  }
  const caches = [
    join(homedir(), 'Library/Caches/ms-playwright'),
    join(homedir(), '.cache/ms-playwright'),
  ];
  for (const cache of caches) {
    if (!existsSync(cache)) continue;
    const versions = readdirSync(cache)
      .filter((dir) => dir.startsWith('chromium_headless_shell-'))
      .toSorted()
      .toReversed();
    for (const version of versions) {
      for (const platform of readdirSync(join(cache, version))) {
        const binary = join(cache, version, platform, 'chrome-headless-shell');
        if (existsSync(binary)) return binary;
      }
    }
  }
  return undefined;
}

const page = (shaders: unknown) => `<!doctype html><html><body><script>
const shaders = ${JSON.stringify(shaders).replaceAll('</', '<\\/')};
const gl = new OffscreenCanvas(1, 1).getContext('webgl2');
function compile(type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  const ok = gl.getShaderParameter(shader, gl.COMPILE_STATUS);
  return { shader, error: ok ? undefined : gl.getShaderInfoLog(shader) };
}
const results = shaders.map(({ vertex, fragment }) => {
  const errors = [];
  const v = vertex && compile(gl.VERTEX_SHADER, vertex);
  const f = fragment && compile(gl.FRAGMENT_SHADER, fragment);
  if (v && v.error) errors.push('vertex: ' + v.error);
  if (f && f.error) errors.push('fragment: ' + f.error);
  if (v && f && errors.length === 0) {
    const program = gl.createProgram();
    gl.attachShader(program, v.shader);
    gl.attachShader(program, f.shader);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) errors.push('link: ' + gl.getProgramInfoLog(program));
  }
  return errors;
});
document.body.textContent = JSON.stringify(gl ? results : 'no webgl2');
</script></body></html>`;

export interface CompilationFailure {
  test: string;
  errors: string[];
  source: string;
}

/**
 * Compiles everything recorded so far, and forgets it. Returns `undefined` when there's no
 * WebGL 2 implementation to compile with.
 */
export function compileRecorded(): CompilationFailure[] | undefined {
  const binary = findHeadlessShell();
  const batch = recorded.splice(0);
  if (binary === undefined || batch.length === 0) {
    return binary === undefined ? undefined : [];
  }

  const shaders = batch.map((entry) => {
    if (entry.declarations === undefined) {
      return { vertex: entry.vertex, fragment: entry.fragment };
    }
    // Declarations alone are put in a fragment shader. A user function can be called `main` in
    // a stage-less resolution, so it's renamed out of the way of the shader's own `main()`.
    const declarations = entry.declarations.replaceAll(/\bmain\b/g, 'main_');
    const extern = externs.get(entry.test);
    return {
      fragment: `${GLSL_HEADER}${extern ? `${extern}\n\n` : ''}${declarations}\n\nvoid main() {}`,
    };
  });

  const results = runPage(binary, page(shaders));
  if (!Array.isArray(results)) {
    return undefined;
  }
  return batch.flatMap((entry, i) => {
    const errors = results[i] as string[];
    if (errors.length === 0) return [];
    const shader = shaders[i] as { vertex?: string; fragment?: string };
    return [
      {
        test: entry.test,
        errors,
        source: [shader.vertex, shader.fragment].filter(Boolean).join('\n// ---\n'),
      },
    ];
  });
}

/**
 * Loads a page in the headless shell, and returns what its script left as JSON in the body.
 * The script runs synchronously while the page loads, so the DOM is dumped once it's done.
 */
export function runPage(binary: string, html: string): unknown {
  const dir = mkdtempSync(join(tmpdir(), 'typegpu-gl-'));
  try {
    const file = join(dir, 'page.html');
    writeFileSync(file, html);
    const dom = execFileSync(
      binary,
      [
        '--headless',
        '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader',
        '--dump-dom',
        `file://${file}`,
      ],
      {
        encoding: 'utf8',
        timeout: 60_000,
        maxBuffer: 256 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'ignore'],
      },
    );
    const json = dom.slice(dom.indexOf('<body>') + 6, dom.lastIndexOf('</body>')).trim();
    return JSON.parse(
      json.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&'),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
