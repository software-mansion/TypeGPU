import { useAtom } from 'jotai';
import { useId } from 'react';
import { gpuProfilerAtom } from '../../utils/examples/exampleViewStateAtoms.ts';
import { Toggle } from './Toggle.tsx';

export function ProfilerSwitch() {
  const [profile, setProfile] = useAtom(gpuProfilerAtom);
  const id = useId();

  return (
    <label
      htmlFor={id}
      className="flex shrink-0 cursor-pointer items-center gap-2 font-mono text-xs text-grayscale-80 dark:text-gray-200"
    >
      <span className="opacity-70">Profiler</span>
      <Toggle id={id} checked={profile} onChange={(e) => setProfile(e.target.checked)} />
    </label>
  );
}
