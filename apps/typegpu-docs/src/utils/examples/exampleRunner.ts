import type { d } from 'typegpu';
import type { ExampleControlParam } from './exampleControlAtom.ts';
import type { ExampleState } from './exampleState.ts';

type Labelless<T> = T extends unknown ? Omit<T, 'label'> : never;

function initializeParam(param: ExampleControlParam) {
  if ('onSelectChange' in param) {
    return param.onSelectChange(param.initial);
  }
  if ('onToggleChange' in param) {
    return param.onToggleChange(param.initial);
  }
  if ('onSliderChange' in param) {
    return param.onSliderChange(param.initial);
  }
  if ('onVectorSliderChange' in param) {
    return (param.onVectorSliderChange as (v: d.v2f | d.v3f | d.v4f) => void)(param.initial);
  }
  if ('onColorChange' in param) {
    return param.onColorChange(param.initial);
  }
  if ('onTextChange' in param) {
    return param.onTextChange(param.initial);
  }
}

export async function executeExample(
  tsImport: () => unknown,
  { profile }: { profile: boolean },
): Promise<ExampleState> {
  const cleanupCallbacks: (() => unknown)[] = [];
  let disposed = false;
  const controlParams: ExampleControlParam[] = [];

  const dispose = () => {
    if (disposed) {
      return;
    }
    disposed = true;
    for (const cb of cleanupCallbacks) {
      cb();
    }
  };

  function addParameters(options: Record<string, Labelless<ExampleControlParam> | false>) {
    for (const [label, value] of Object.entries(options)) {
      if (!value) {
        continue;
      }

      const param = {
        ...value,
        label,
      };

      controlParams.push(param);

      // Eager run to initialize the values.
      initializeParam(param);
    }
  }

  if (profile) {
    const { gpuDebug } = await import('@typegpu/kit/debug');
    const debug = gpuDebug.install();
    debug.start();
    cleanupCallbacks.push(() => debug.destroy());
  }

  let entryExampleFile: unknown;
  try {
    entryExampleFile = await tsImport();
  } catch (error) {
    dispose();
    throw error;
  }

  const { controls, onCleanup } = entryExampleFile as {
    controls?: Record<string, Labelless<ExampleControlParam> | false> | undefined;
    onCleanup?: () => void;
  };

  if (controls) {
    addParameters(controls);
  }
  if (onCleanup) {
    cleanupCallbacks.push(onCleanup);
  }

  return {
    dispose,
    controlParams,
  };
}
