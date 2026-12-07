import { useEffect, useMemo, useState } from 'react';
import { ArrowRight, ChevronLeft, ChevronRight, Pause, Play, RotateCcw } from 'lucide-react';
import CodeTrace from './CodeTrace.tsx';
import TraceTree from './TraceTree.tsx';
import { StructInspector, TypeView } from './StructView.tsx';
import type { TraceFunction, TraceNode } from './trace.ts';
import type { TraceStruct } from './types.ts';

export type TraceMode = 'tree' | 'code';

/**
 * Steps through the nodes visited while generating shader code.
 * Remount it (via `key`) whenever the trace changes to reset playback.
 */
export default function TraceView({
  nodes,
  functions,
  structs,
  mode,
  onModeChange,
}: {
  nodes: TraceNode[];
  functions: TraceFunction[];
  structs: TraceStruct[];
  mode: TraceMode;
  onModeChange: (mode: TraceMode) => void;
}) {
  const [step, setStep] = useState(0);
  const [selectedId, setSelectedId] = useState<number>();
  const [playing, setPlaying] = useState(false);
  /**
   * Structs opened from types or clouds, shown in place of the selected node.
   * Kept as a history, so going back from a nested struct returns to the one it was opened from.
   */
  const [structHistory, setStructHistory] = useState<number[]>([]);
  /** Clouds are top-level navigation, so a struct opened from one has no node to go back to. */
  const [fromNode, setFromNode] = useState(false);
  const structId = structHistory.at(-1);
  const previousStruct = structHistory.at(-2);
  const [nodeJson, setNodeJson] = useState<{ x: number; y: number }>();

  const timeline = useMemo(() => nodes.toSorted((a, b) => a.step - b.step), [nodes]);
  const total = timeline.length;
  const current = timeline[step - 1];
  const selected = nodes.find((node) => node.id === selectedId) ?? current ?? timeline[0];
  // Follow whichever function the selection belongs to, so playback moves between functions.
  const shownFunction =
    functions.find((fn) => fn.id === selected?.fn) ??
    functions.find((fn) => fn.id === current?.fn) ??
    functions[0];
  const select = (node: TraceNode) => {
    setPlaying(false);
    setSelectedId(node.id);
    setStructHistory([]);
  };
  /** Opens a struct referenced by what's currently shown, which can be gone back to. */
  const openStruct = (id: number) => {
    if (!structHistory.length) setFromNode(true);
    setStructHistory((history) => (history.at(-1) === id ? history : [...history, id]));
  };
  /** Opens a struct from its cloud, starting a fresh history. */
  const navigateToStruct = (id: number) => {
    setFromNode(false);
    setStructHistory([id]);
  };
  const openedStruct = structId === undefined ? undefined : structs[structId];

  useEffect(() => {
    if (!playing) return;
    if (step >= total) {
      setPlaying(false);
      return;
    }
    const timer = window.setTimeout(() => {
      setStep((value) => value + 1);
      setSelectedId(undefined);
    }, 650);
    return () => window.clearTimeout(timer);
  }, [playing, step, total]);

  const seek = (value: number) => {
    setPlaying(false);
    setSelectedId(undefined);
    setStep(value);
  };

  if (!total) {
    return (
      <div className="panel-empty">
        These exports resolve without visiting any tinyest nodes. Try exporting a function with a
        “use gpu” body.
      </div>
    );
  }

  return (
    <div className="trace-view">
      <div className="timeline-controls">
        <button aria-label="Reset timeline" onClick={() => seek(0)}>
          <RotateCcw size={16} />
        </button>
        <button aria-label="Previous step" disabled={step === 0} onClick={() => seek(step - 1)}>
          <ChevronLeft size={16} />
        </button>
        <button
          aria-label={playing ? 'Pause timeline' : 'Play timeline'}
          onClick={() => {
            if (step === total) setStep(0);
            setPlaying(!playing);
          }}
        >
          {playing ? <Pause size={16} /> : <Play size={16} />}
        </button>
        <button aria-label="Next step" disabled={step === total} onClick={() => seek(step + 1)}>
          <ChevronRight size={16} />
        </button>
        <input
          type="range"
          aria-label="Generation step"
          min={0}
          max={total}
          value={step}
          onChange={(event) => seek(Number(event.target.value))}
        />
        <span className="step-count">
          {step} / {total}
        </span>
      </div>
      <div className="trace-caption">
        <div className="trace-modes" role="tablist" aria-label="Trace view">
          {(['tree', 'code'] as const).map((entry) => (
            <button
              key={entry}
              role="tab"
              aria-selected={mode === entry}
              onClick={() => onModeChange(entry)}
            >
              {entry === 'tree' ? 'Tree' : 'Code'}
            </button>
          ))}
        </div>
        <span role="status">
          {step === total
            ? 'All nodes resolved'
            : step === 0
              ? 'Step through generation, or select a node to inspect it'
              : `${current?.label} resolved`}
        </span>
      </div>
      <div className="trace-tree">
        {mode === 'tree' ? (
          <TraceTree nodes={nodes} step={step} selected={selected?.id} onSelect={select} />
        ) : shownFunction ? (
          <CodeTrace
            fn={shownFunction}
            functions={functions}
            nodes={nodes}
            step={step}
            selected={selected?.id}
            onSelect={select}
            structs={structs}
            openStruct={structId}
            onOpenStruct={navigateToStruct}
            onJump={(target) => {
              // Stop just before the function's first node, with the function itself selected.
              const first = Math.min(
                ...nodes.filter((node) => node.fn === target.id).map((node) => node.step),
              );
              setPlaying(false);
              setStep(first - 1);
              setSelectedId(target.id);
            }}
          />
        ) : (
          <div className="panel-empty">
            None of the resolved functions come from this snippet, so there’s no source to show.
          </div>
        )}
      </div>
      {openedStruct ? (
        <aside className="node-inspector" aria-label="Selected struct">
          <StructInspector
            struct={openedStruct}
            structs={structs}
            backLabel={
              previousStruct !== undefined
                ? structs[previousStruct]?.name
                : fromNode
                  ? selected?.label
                  : undefined
            }
            onBack={() => setStructHistory((history) => history.slice(0, -1))}
            onOpenStruct={openStruct}
          />
        </aside>
      ) : (
        selected && (
          <aside className="node-inspector" aria-label="Selected node">
            <div className="inspector-heading">
              <strong
                className="inspector-name"
                tabIndex={0}
                aria-describedby="inspector-node-json"
                onMouseEnter={(event) => {
                  const rect = event.currentTarget.getBoundingClientRect();
                  setNodeJson({ x: rect.left, y: rect.bottom + 6 });
                }}
                onFocus={(event) => {
                  const rect = event.currentTarget.getBoundingClientRect();
                  setNodeJson({ x: rect.left, y: rect.bottom + 6 });
                }}
                onMouseLeave={() => setNodeJson(undefined)}
                onBlur={() => setNodeJson(undefined)}
              >
                {selected.label}
              </strong>
              {nodeJson && (
                <code
                  id="inspector-node-json"
                  className="inspector-node"
                  role="tooltip"
                  style={{ left: nodeJson.x, top: nodeJson.y }}
                >
                  {selected.node}
                </code>
              )}
              {step !== selected.step && (
                <button onClick={() => seek(selected.step)}>
                  Jump to this step <ArrowRight size={13} />
                </button>
              )}
            </div>
            {selected.kind === 'expression' ? (
              <table className="inspector-table">
                <thead>
                  <tr>
                    <th>Value</th>
                    <th>Type</th>
                    <th>Extra</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td>
                      <pre className="inspector-result">{selected.output || '(empty)'}</pre>
                    </td>
                    <td>
                      <code className="inspector-type">
                        <TypeView
                          tokens={selected.type}
                          structs={structs}
                          onOpenStruct={openStruct}
                        />
                      </code>
                    </td>
                    <td>
                      <dl className="inspector-extra">
                        <div>
                          <dt>origin</dt>
                          <dd>{selected.origin ?? 'unknown'}</dd>
                        </div>
                        <div>
                          <dt>side effects</dt>
                          <dd>
                            {selected.possibleSideEffects === undefined
                              ? 'unknown'
                              : selected.possibleSideEffects
                                ? 'possible'
                                : 'none'}
                          </dd>
                        </div>
                      </dl>
                    </td>
                  </tr>
                </tbody>
              </table>
            ) : (
              <>
                <div className="inspector-label">Generated code</div>
                <pre className="inspector-result">
                  {selected.output || '(empty, no code emitted)'}
                </pre>
              </>
            )}
          </aside>
        )
      )}
    </div>
  );
}
