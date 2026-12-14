import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  Pause,
  Play,
  RotateCcw,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import CodeTrace, {
  CALL_ANIMATION,
  CALL_HOLD,
  PULSES,
  prefersReducedMotion,
} from './CodeTrace.tsx';
import { synth } from './sound.ts';
import { StructInspector, TypeView } from './StructView.tsx';
import type { Target, TraceDeclaration, TraceFunction, TraceNode } from './trace.ts';
import type { TraceStruct } from './types.ts';

/**
 * Steps through the nodes visited while generating shader code.
 * Remount it (via `key`) whenever the trace changes to reset playback.
 */
/** The click of a single step, the same whichever way it goes. */
const STEP_CLICK = { pitch: 1500, gain: 0.3, decay: 0.014 };

export default function TraceView({
  nodes,
  functions,
  structs,
  declarations,
  target,
}: {
  nodes: TraceNode[];
  functions: TraceFunction[];
  structs: TraceStruct[];
  declarations: TraceDeclaration[];
  /** The language the code is generated in. */
  target: Target;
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
  /** Details open on picking a node or struct, and close again once the timeline moves. */
  const [detailsOpen, setDetailsOpen] = useState(false);

  const timeline = useMemo(() => nodes.toSorted((a, b) => a.step - b.step), [nodes]);
  const total = timeline.length;
  const current = timeline[step - 1];
  const selected = nodes.find((node) => node.id === selectedId) ?? current ?? timeline[0];
  // Follow whichever function the selection belongs to, so playback moves between functions.
  const shownFunction =
    functions.find((fn) => fn.id === selected?.fn) ??
    functions.find((fn) => fn.id === current?.fn) ??
    functions[0];
  // The functions waiting on the shown one, nearest first: each was generating a call when it
  // started generating the next.
  const callers = useMemo(() => {
    const result: TraceFunction[] = [];
    if (!shownFunction) return result;
    for (let id = nodes[shownFunction.id]?.parent ?? null; id !== null; id = nodes[id].parent) {
      const caller = nodes[id].kind === 'function' && functions.find((fn) => fn.id === id);
      if (caller) result.push(caller);
    }
    return result;
  }, [nodes, functions, shownFunction]);
  /** Whether `fnId` was called directly from `callerId`. */
  const calledFrom = (fnId: number, callerId: number | undefined) => {
    for (let id = nodes[fnId]?.parent ?? null; id !== null; id = nodes[id].parent) {
      if (nodes[id].kind === 'function') return nodes[id].id === callerId;
    }
    return false;
  };
  /** How many functions a node is nested in, beyond its own. */
  const callDepth = (node: TraceNode) => {
    let depth = 0;
    for (let id = node.parent; id !== null; id = nodes[id].parent) {
      if (nodes[id].kind === 'function') depth++;
    }
    return depth;
  };
  const select = (node: TraceNode) => {
    synth().click(STEP_CLICK);
    setPlaying(false);
    setSelectedId(node.id);
    setStructHistory([]);
    setDetailsOpen(true);
  };
  /** Opens a struct referenced by what's currently shown, which can be gone back to. */
  const openStruct = (id: number) => {
    synth().thump({ pitch: 320, gain: 0.3 });
    if (!structHistory.length) setFromNode(true);
    setDetailsOpen(true);
    setStructHistory((history) => (history.at(-1) === id ? history : [...history, id]));
  };
  /** Opens a struct from its cloud, starting a fresh history. */
  const navigateToStruct = (id: number) => {
    synth().thump({ pitch: 320, gain: 0.3 });
    setFromNode(false);
    setDetailsOpen(true);
    setStructHistory([id]);
  };
  const openedStruct = structId === undefined ? undefined : structs[structId];

  useEffect(() => {
    if (!playing) return;
    if (step >= total) {
      setPlaying(false);
      return;
    }
    // Going into a call takes a while to animate, so give it time before moving on.
    const entered = current?.fn !== undefined && current.fn !== timeline[step - 2]?.fn;
    const pushed =
      entered && current?.fn !== undefined && calledFrom(current.fn, timeline[step - 2]?.fn);
    const delay = 650 + (pushed && !prefersReducedMotion() ? CALL_ANIMATION : 0);
    const timer = window.setTimeout(() => {
      setStep((value) => value + 1);
      setSelectedId(undefined);
      setDetailsOpen(false);
    }, delay);
    return () => window.clearTimeout(timer);
  }, [playing, step, total, current, timeline, nodes]);

  // Each step is accentuated with a sound: clicks for nodes, knocks for statements and blocks,
  // a pulse and a slide for going into a call, a slide back up on return, and a ding when a
  // function is done. Finishing the whole trace plays a run up the scale.
  const [muted, setMuted] = useState(() => synth().muted);
  const soundStep = useRef(step);
  useEffect(() => {
    const from = soundStep.current;
    soundStep.current = step;
    if (from === step) return;
    const sound = synth();
    // Whatever was queued for the previous step, like the rest of a pulse, is cut short.
    sound.interrupt();
    if (sound.muted) return;
    if (Math.abs(step - from) > 1 || step < from) {
      // Scrubbing and stepping back sound just like stepping forward over an expression.
      sound.click(STEP_CLICK);
      return;
    }
    const node = timeline[step - 1];
    const before = timeline[step - 2];
    if (!node) return;
    if (node.fn !== undefined && before?.fn !== undefined && node.fn !== before.fn) {
      if (calledFrom(node.fn, before.fn)) {
        const reduced = prefersReducedMotion();
        if (!reduced) {
          for (let pulse = 0; pulse < PULSES; pulse++) {
            sound.click({
              pitch: STEP_CLICK.pitch,
              gain: 0.4,
              decay: 0.03,
              delay: (pulse * CALL_HOLD) / PULSES / 1000,
              force: true,
            });
          }
        }
        sound.slide({ direction: 'down', delay: reduced ? 0 : CALL_HOLD / 1000 });
        return;
      }
      if (calledFrom(before.fn, node.fn)) sound.slide({ direction: 'up', duration: 0.3 });
    }
    switch (node.kind) {
      case 'function':
        // Deeper functions ring higher, so returning to the top settles back down.
        sound.ding(5 + callDepth(node) * 2);
        break;
      case 'parameter':
        sound.click(STEP_CLICK);
        break;
      case 'block':
        sound.thump({ pitch: 150, gain: 0.5 });
        break;
      case 'statement':
        sound.thump({ pitch: 230, gain: 0.35 });
        break;
      default: {
        // Nested expressions click a touch higher than the ones around them.
        let nesting = 0;
        for (let id = node.parent; id !== null && nodes[id].kind === 'expression'; ) {
          nesting++;
          id = nodes[id].parent;
        }
        sound.click({ ...STEP_CLICK, pitch: STEP_CLICK.pitch * 1.06 ** Math.min(nesting, 6) });
      }
    }
  }, [step]);

  const seek = (value: number) => {
    setPlaying(false);
    setSelectedId(undefined);
    setStep(value);
    setDetailsOpen(false);
  };
  const closeButton = (
    <button
      className="inspector-close"
      aria-label="Close details"
      title="Close details"
      onClick={() => setDetailsOpen(false)}
    >
      <X size={14} />
    </button>
  );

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
        <button
          aria-label={muted ? 'Turn sounds on' : 'Turn sounds off'}
          aria-pressed={!muted}
          title={muted ? 'Turn sounds on' : 'Turn sounds off'}
          onClick={() => {
            synth().setMuted(!muted);
            setMuted(!muted);
          }}
        >
          {muted ? <VolumeX size={16} /> : <Volume2 size={16} />}
        </button>
      </div>
      <div className="trace-body">
        {shownFunction ? (
          <CodeTrace
            fn={shownFunction}
            functions={functions}
            nodes={nodes}
            declarations={declarations}
            target={target}
            step={step}
            selected={selected?.id}
            inspected={detailsOpen && !openedStruct ? selected?.id : undefined}
            onSelect={select}
            structs={structs}
            openStruct={structId}
            onOpenStruct={navigateToStruct}
            callers={callers}
            onDismiss={() => setDetailsOpen(false)}
            onJump={(target) => {
              // Stop just before the function's first node, with the function itself selected.
              const first = Math.min(
                ...nodes.filter((node) => node.fn === target.id).map((node) => node.step),
              );
              setPlaying(false);
              setStep(first - 1);
              setSelectedId(target.id);
              setStructHistory([]);
              setDetailsOpen(true);
            }}
          />
        ) : (
          <div className="panel-empty">
            None of the resolved functions come from this snippet, so there’s no source to show.
          </div>
        )}
      </div>
      {!detailsOpen ? null : openedStruct ? (
        <aside className="node-inspector" aria-label="Selected struct">
          {closeButton}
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
                <button
                  onClick={() => {
                    // Seeking closes details, but here they're about the step being jumped to.
                    seek(selected.step);
                    setDetailsOpen(true);
                  }}
                >
                  Jump to this step <ArrowRight size={13} />
                </button>
              )}
              {closeButton}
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
            ) : selected.kind === 'parameter' ? (
              <table className="inspector-table">
                <thead>
                  <tr>
                    <th>Parameter</th>
                    <th>Type</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td>
                      {/* Attributes and name, without the type that the next column shows. */}
                      <pre className="inspector-result">
                        {selected.output.includes(': ')
                          ? selected.output.slice(0, selected.output.indexOf(': '))
                          : selected.label}
                      </pre>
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
