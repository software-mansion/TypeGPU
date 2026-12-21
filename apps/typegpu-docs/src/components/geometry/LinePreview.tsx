import { lines } from '@typegpu/geometry';
import { useEffect, useRef, useState } from 'react';
import { d, std } from 'typegpu';
import { getPreviewRoot, type PreviewState } from './viewer.ts';

const joins = ['roundJoin', 'bevelJoin', 'miterJoin'] as const;
const caps = ['roundCap', 'buttCap', 'squareCap', 'triangleCap', 'wedgeCap', 'arrowCap'] as const;
const modes = ['fill', 'left', 'wireframe'] as const;

export default function LinePreview() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [state, setState] = useState<PreviewState>({ status: 'loading' });
  const [join, setJoin] = useState<(typeof joins)[number]>('roundJoin');
  const [startCap, setStartCap] = useState<(typeof caps)[number]>('roundCap');
  const [endCap, setEndCap] = useState<(typeof caps)[number]>('arrowCap');
  const [mode, setMode] = useState<(typeof modes)[number]>('fill');

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let disposed = false;
    let release: (() => void) | undefined;

    getPreviewRoot()
      .then(async (root) => {
        if (disposed) return;
        const view = root.configureContext({ canvas });
        const source = lines.polyline({
          points: [
            [-1.7, -0.45],
            [-0.65, 0.5],
            [0, -0.5],
            [0.65, 0.5],
            [1.7, -0.45],
          ],
          width: 0.2,
          join: lines[join](),
          startCap: lines[startCap](),
          endCap: lines[endCap](),
          mode,
        });
        const stroke = await lines.bakeAsync(root, source);
        if (disposed) {
          stroke.destroy();
          return;
        }
        release = () => stroke.destroy();
        const pipeline = root
          .createRenderPipeline({
            primitive: { topology: stroke.topology },
            attribs: stroke.layout.attrib,
            vertex: ({ position, w }) => {
              'use gpu';
              // The canvas is twice as wide as it is tall.
              const xy = position * d.vec2f(0.5, 1);
              return { $position: d.vec4f(xy * w, 0, w), t: xy.x * 0.5 + 0.5 };
            },
            fragment: ({ t }) => {
              'use gpu';
              return std.mix(d.vec4f(0.36, 0.9, 1, 1), d.vec4f(0.88, 0.5, 1, 1), t);
            },
          })
          .pipe(stroke.inject());
        pipeline
          .withColorAttachment({ view, clearValue: [0.09, 0.08, 0.15, 1] })
          .drawIndexed(stroke.indexCount);
        setState({ status: 'ready' });
      })
      .catch((error: unknown) => {
        if (!disposed) {
          setState({
            status: 'error',
            message: error instanceof Error ? error.message : String(error),
          });
        }
      });
    return () => {
      disposed = true;
      release?.();
    };
  }, [join, startCap, endCap, mode]);

  return (
    <div className="not-content my-6 grid gap-3 rounded-sm border border-[var(--sl-color-gray-5)] p-3">
      <canvas
        aria-label="Polyline with adjustable joins and end caps"
        className="block aspect-[2/1] w-full rounded-sm bg-[#171526]"
        width={1200}
        height={600}
        ref={canvasRef}
        role="img"
      />
      {state.status === 'loading' && <p role="status">Loading preview…</p>}
      {state.status === 'error' && <p role="alert">Could not render preview: {state.message}</p>}
      <fieldset
        disabled={state.status !== 'ready'}
        className="m-0 grid grid-cols-2 gap-3 border-0 p-0 text-xs sm:grid-cols-4"
      >
        <legend className="sr-only">Polyline options</legend>
        <Choice label="join" options={joins} value={join} onChange={setJoin} />
        <Choice label="startCap" options={caps} value={startCap} onChange={setStartCap} />
        <Choice label="endCap" options={caps} value={endCap} onChange={setEndCap} />
        <Choice label="mode" options={modes} value={mode} onChange={setMode} />
      </fieldset>
    </div>
  );
}

function Choice<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: readonly T[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <label className="grid gap-1">
      {label}
      <select
        className="min-w-0 rounded-sm border border-[var(--sl-color-gray-5)] bg-[var(--sl-color-bg)] px-2 py-1 text-[var(--sl-color-text)]"
        value={value}
        onChange={(event) => onChange(options[event.target.selectedIndex])}
      >
        {options.map((option) => (
          <option key={option}>{option}</option>
        ))}
      </select>
    </label>
  );
}
