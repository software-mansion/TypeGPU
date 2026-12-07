import { useEffect, useMemo, useState } from 'react';
import { ArrowRight, ChevronLeft, ChevronRight, Pause, Play, RotateCcw } from 'lucide-react';
import CodeTrace from './CodeTrace.tsx';
import TraceTree from './TraceTree.tsx';
import type { TraceFunction, TraceNode } from './trace.ts';

export type TraceMode = 'tree' | 'code';

/**
 * Steps through the nodes visited while generating shader code.
 * Remount it (via `key`) whenever the trace changes to reset playback.
 */
export default function TraceView({
  nodes,
  functions,
  mode,
  onModeChange,
}: {
  nodes: TraceNode[];
  functions: TraceFunction[];
  mode: TraceMode;
  onModeChange: (mode: TraceMode) => void;
}) {
  const [step, setStep] = useState(0);
  const [selectedId, setSelectedId] = useState<number>();
  const [playing, setPlaying] = useState(false);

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
  };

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
      {selected && (
        <aside className="node-inspector" aria-label="Selected node">
          <div className="inspector-heading">
            <strong>{selected.label}</strong>
            <span className="muted">{selected.kind}</span>
            <code className="inspector-node" title={selected.node}>
              {selected.node}
            </code>
            {step !== selected.step && (
              <button onClick={() => seek(selected.step)}>
                Jump to this step <ArrowRight size={13} />
              </button>
            )}
          </div>
          <div className="inspector-label">
            {selected.kind === 'expression' ? 'Snippet value' : 'Generated code'}
            <span>
              {[selected.dataType, selected.origin && `origin: ${selected.origin}`]
                .filter(Boolean)
                .join(' · ')}
            </span>
          </div>
          <pre className="inspector-result">{selected.output || '(empty, no code emitted)'}</pre>
        </aside>
      )}
    </div>
  );
}
