import { Suspense, useEffect, useRef, useState } from 'react';
import { Check, Copy, Play } from 'lucide-react';
import ExplorerEditor from './ExplorerEditor.tsx';
import TraceView, { type TraceMode } from './TraceView.tsx';
import type { CompileResponse } from './compiler.worker.ts';
import type { Target, TraceFunction, TraceNode } from './trace.ts';
import type { TraceStruct } from './types.ts';
import { typescriptSamples, wgslSamples } from './samples.ts';
import { transpileFormats, transpileWgsl, type TranspileFormat } from './transpile.ts';
// oxlint-disable-next-line import/no-unassigned-import -- Page-scoped styles.
import './explorer.css';

type Input = 'typescript' | 'wgsl';
type View = 'source' | 'compiled' | 'trace';

const inputs = [
  { id: 'typescript', label: 'TypeScript', samples: typescriptSamples },
  { id: 'wgsl', label: 'WGSL', samples: wgslSamples },
] as const satisfies { id: Input; label: string; samples: Record<string, string> }[];

const viewLabels: Record<View, string> = {
  source: 'Source',
  compiled: 'Compiled',
  trace: 'Resolution trace',
};

interface Result {
  input: Input;
  target: Target;
  /** The input the result was produced from, used to flag stale output. */
  source: string;
  code: string;
  nodes: TraceNode[];
  functions: TraceFunction[];
  structs: TraceStruct[];
  exports: string[];
}

function availableViews(input: Input, target: Target): View[] {
  if (input === 'wgsl') {
    // Hand-written WGSL has no resolution step, so naga's output is all there is to show.
    return ['compiled'];
  }
  // naga only accepts WGSL, so further compilation is limited to the WGSL target.
  return target === 'wgsl' ? ['source', 'compiled', 'trace'] : ['source', 'trace'];
}

export default function ExplorerApp() {
  const [input, setInput] = useState<Input>('typescript');
  const [sources, setSources] = useState<Record<Input, string>>({
    typescript: typescriptSamples['Vector math'],
    wgsl: wgslSamples.Triangle,
  });
  const [target, setTarget] = useState<Target>('wgsl');
  const [view, setView] = useState<View>('source');
  const [format, setFormat] = useState<TranspileFormat>('hlsl');
  const [result, setResult] = useState<Result>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [transpiled, setTranspiled] = useState<{ output?: string; error?: string }>();
  const [dark, setDark] = useState(false);
  const [copied, setCopied] = useState(false);
  const [traceMode, setTraceMode] = useState<TraceMode>('code');
  const cancelRef = useRef<() => void>(() => {});

  const source = sources[input];
  const effectiveTarget: Target = input === 'wgsl' ? 'wgsl' : target;
  const views = availableViews(input, effectiveTarget);
  const effectiveView = views.includes(view) ? view : views[0];
  const formatLabel = transpileFormats.find((entry) => entry.id === format)?.label ?? format;
  const latest = useRef({ input, source, target: effectiveTarget });
  latest.current = { input, source, target: effectiveTarget };

  const run = () => {
    const { input: language, source: code, target: shaderTarget } = latest.current;
    cancelRef.current();
    setError('');
    setResult(undefined);

    if (language === 'wgsl') {
      setBusy(false);
      setResult({
        input: language,
        target: 'wgsl',
        source: code,
        code,
        nodes: [],
        functions: [],
        structs: [],
        exports: [],
      });
      return;
    }

    setBusy(true);
    const worker = new Worker(new URL('./compiler.worker.ts', import.meta.url), { type: 'module' });
    const timeout = window.setTimeout(
      () => finish({ error: 'Compilation timed out after 15 seconds. Try a smaller snippet.' }),
      15000,
    );
    const cleanup = () => {
      window.clearTimeout(timeout);
      worker.onmessage = null;
      worker.onerror = null;
      worker.terminate();
    };
    cancelRef.current = cleanup;
    const finish = (response: CompileResponse) => {
      cleanup();
      setBusy(false);
      if (response.error !== undefined) {
        setError(response.error);
        return;
      }
      setResult({ input: language, target: shaderTarget, source: code, ...response.result });
    };
    worker.onmessage = (event: MessageEvent<CompileResponse>) => finish(event.data);
    worker.onerror = (event) => finish({ error: event.message || 'Could not start the compiler.' });
    worker.postMessage({ source: code, target: shaderTarget }, []);
  };

  useEffect(() => {
    run();
    return () => cancelRef.current();
  }, [input, effectiveTarget]);

  // Further compilation runs on demand, since naga's wasm module only loads when it's first needed.
  const transpileSource = effectiveView === 'compiled' && result?.target === 'wgsl' && result.code;
  useEffect(() => {
    setTranspiled(undefined);
    if (!transpileSource) return;
    let cancelled = false;
    transpileWgsl(transpileSource, format).then(
      (output) => !cancelled && setTranspiled({ output }),
      (reason: Error) => !cancelled && setTranspiled({ error: reason.message }),
    );
    return () => {
      cancelled = true;
    };
  }, [transpileSource, format]);

  useEffect(() => {
    const update = () => setDark(document.documentElement.dataset.theme === 'dark');
    update();
    const observer = new MutationObserver(update);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
    return () => observer.disconnect();
  }, []);

  const copyText =
    effectiveView === 'source'
      ? result?.code
      : effectiveView === 'compiled'
        ? transpiled?.output
        : undefined;
  const samples = inputs.find((entry) => entry.id === input)?.samples ?? {};
  const stale = result && result.source !== source;

  const renderOutput = () => {
    if (busy) {
      return (
        <div className="panel-empty" role="status">
          Resolving {effectiveTarget.toUpperCase()}…
        </div>
      );
    }
    if (error) {
      return (
        <pre className="compile-error" role="alert">
          {error}
        </pre>
      );
    }
    if (!result) {
      return <div className="panel-empty">Run the input to see its output.</div>;
    }
    if (effectiveView === 'trace') {
      return (
        <TraceView
          key={`${result.target}:${result.source}`}
          nodes={result.nodes}
          functions={result.functions}
          structs={result.structs}
          mode={traceMode}
          onModeChange={setTraceMode}
        />
      );
    }
    if (effectiveView === 'compiled') {
      if (!transpiled) {
        return (
          <div className="panel-empty" role="status">
            Compiling to {formatLabel}…
          </div>
        );
      }
      if (transpiled.error !== undefined) {
        return (
          <pre className="compile-error" role="alert">
            {transpiled.error}
          </pre>
        );
      }
      return (
        <pre className="shader-output">
          <code>{transpiled.output}</code>
        </pre>
      );
    }
    return (
      <pre className="shader-output">
        <code>{result.code || '// No shader declarations were emitted.'}</code>
      </pre>
    );
  };

  return (
    <main
      className="explorer"
      onKeyDown={(event) => {
        if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
          event.preventDefault();
          run();
        }
      }}
    >
      <div className="explorer-heading">
        <div>
          <h1>Shader explorer</h1>
          <p>Evaluate TypeScript shaders into WGSL or GLSL, and compile WGSL further.</p>
        </div>
        <button className="run-button" onClick={run}>
          <Play size={15} />
          {busy ? 'Restart' : 'Run'}
          <kbd>⌘ ↵</kbd>
        </button>
      </div>

      <div className="explorer-workspace">
        <section className="explorer-panel" aria-labelledby="explorer-input-heading">
          <div className="panel-heading">
            <h2 id="explorer-input-heading">Input</h2>
            <div className="segmented" role="group" aria-label="Input language">
              {inputs.map((entry) => (
                <button
                  key={entry.id}
                  aria-pressed={input === entry.id}
                  onClick={() => setInput(entry.id)}
                >
                  {entry.label}
                </button>
              ))}
            </div>
            <select
              className="heading-select"
              aria-label="Load example"
              value={Object.entries(samples).find(([, code]) => code === source)?.[0] ?? ''}
              onChange={(event) => {
                const code = samples[event.target.value as keyof typeof samples];
                setSources((previous) => ({ ...previous, [input]: code }));
                latest.current = { ...latest.current, source: code };
                run();
              }}
            >
              <option value="" disabled>
                Custom snippet
              </option>
              {Object.keys(samples).map((name) => (
                <option key={name}>{name}</option>
              ))}
            </select>
          </div>
          <div className="panel-body source-editor">
            <Suspense fallback={<div className="panel-empty">Loading editor…</div>}>
              <ExplorerEditor
                key={input}
                tsoverEnabled
                language={input}
                path={input === 'typescript' ? 'explorer.ts' : 'explorer.wgsl'}
                value={source}
                onChange={(code) => setSources((previous) => ({ ...previous, [input]: code }))}
                onResolve={run}
                dark={dark}
              />
            </Suspense>
          </div>
          <div className="panel-footnote">
            {input === 'typescript' ? (
              <>
                Export values to include them in <code>tgpu.resolve([...])</code>.
              </>
            ) : (
              'WGSL input is passed straight to naga.'
            )}
          </div>
        </section>

        <section className="explorer-panel" aria-labelledby="explorer-output-heading">
          <div className="panel-heading">
            <h2 id="explorer-output-heading">Output</h2>
            <div className="segmented" role="group" aria-label="Target language">
              {(['wgsl', 'glsl'] as const).map((language) => (
                <button
                  key={language}
                  aria-pressed={effectiveTarget === language}
                  disabled={input === 'wgsl' && language !== 'wgsl'}
                  title={
                    input === 'wgsl' && language !== 'wgsl'
                      ? 'GLSL is generated from TypeScript input only'
                      : undefined
                  }
                  onClick={() => setTarget(language)}
                >
                  {language.toUpperCase()}
                </button>
              ))}
            </div>
          </div>
          <div className="view-bar">
            <div className="view-tabs" role="tablist" aria-label="Output view">
              {views.map((entry) => (
                <button
                  key={entry}
                  role="tab"
                  aria-selected={effectiveView === entry}
                  onClick={() => setView(entry)}
                >
                  {viewLabels[entry]}
                </button>
              ))}
            </div>
            <div className="view-actions">
              {effectiveView === 'compiled' && (
                <select
                  className="heading-select"
                  aria-label="Compile to"
                  value={format}
                  onChange={(event) => setFormat(event.target.value as TranspileFormat)}
                >
                  {transpileFormats.map((entry) => (
                    <option key={entry.id} value={entry.id}>
                      {entry.label}
                    </option>
                  ))}
                </select>
              )}
              {effectiveView !== 'trace' && (
                <button
                  className="icon-button"
                  title="Copy output"
                  aria-label="Copy output"
                  disabled={!copyText}
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(copyText ?? '');
                      setCopied(true);
                      window.setTimeout(() => setCopied(false), 1500);
                    } catch {
                      setError('Could not copy. Select the output text and copy it manually.');
                    }
                  }}
                >
                  {copied ? <Check size={14} /> : <Copy size={14} />}
                </button>
              )}
            </div>
          </div>
          <div className="panel-body" role="tabpanel" aria-label={viewLabels[effectiveView]}>
            {renderOutput()}
          </div>
          <div className="panel-footnote" role="status">
            {stale
              ? 'Input changed · run to update'
              : result?.input === 'typescript'
                ? `${result.exports.join(', ')} · ${result.nodes.length} generation steps`
                : result
                  ? 'Compiled by naga'
                  : 'Runs locally in your browser'}
            {effectiveTarget === 'glsl' && ' · GLSL neutral stage'}
          </div>
        </section>
      </div>
    </main>
  );
}
