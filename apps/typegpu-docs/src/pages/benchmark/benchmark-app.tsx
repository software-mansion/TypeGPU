import { useAtomValue, useSetAtom } from 'jotai/react';
import { atom } from 'jotai/vanilla';
import { CirclePlus } from 'lucide-react';
import { Suspense } from 'react';
import type { Bench } from 'tinybench';
import { BenchmarkFallback, BenchmarkResults } from './components/benchmark-results.tsx';
import { SuiteCheckbox } from './components/checkbox-tree.tsx';
import { ParameterSetRow } from './components/parameter-set-row.tsx';
import { importTypeGPU, importTypeGPUData } from './modules.ts';
import {
  type BenchParameterSet,
  createParameterSetAtom,
  parameterSetAtomsAtom,
  parameterSetsAtom,
} from './parameter-set.ts';
import { getFilteredSuites, selectedTestsAtom, type Suite, unfilteredSuites } from './suites.ts';

export interface SkippedSuite {
  suiteName: string;
  reason: string;
}

export interface InstanceResults {
  parameterSet: BenchParameterSet;
  benches: Bench[];
  skippedSuites: SkippedSuite[];
}

async function runSuitesForTgpu(
  params: BenchParameterSet,
  filteredSuites: Record<string, Suite>,
): Promise<InstanceResults> {
  const tgpu = await importTypeGPU(params.typegpu);
  const d = await importTypeGPUData(params.typegpu);
  const results = [];
  const skippedSuites: SkippedSuite[] = [];

  for (const [suiteName, suite] of Object.entries(filteredSuites)) {
    const options = { params, tgpuModule: tgpu, d };
    const skipReason = await suite.getSkipReason?.(options);
    if (skipReason !== undefined) {
      skippedSuites.push({ suiteName, reason: skipReason });
      continue;
    }

    const ctx = suite.setup(options);
    for (const testName in suite.tests) {
      ctx.bench.add(
        `${suiteName}: ${testName}`,
        suite.tests[testName](() => ctx),
      );
    }
    await ctx.bench.run();
    results.push(ctx.bench);
  }
  return { parameterSet: params, benches: results, skippedSuites };
}

export const benchResultsAtom = atom<Promise<InstanceResults[]> | null>(null);

interface BenchErrors {
  // The parameter sets the errors belong to, so they are hidden once the user changes them
  parameterSets: BenchParameterSet[];
  messages: string[];
}

const benchErrorsAtom = atom<BenchErrors | null>(null);
let latestRunId = 0;

const runBenchmarksAtom = atom(null, async (get, set) => {
  const runId = ++latestRunId;
  const parameterSets = get(parameterSetsAtom);
  const selectedTests = get(selectedTestsAtom);
  const filteredSuites = getFilteredSuites(selectedTests);
  const messages: string[] = [];

  // Failed versions are collected instead of rejecting, a rejected promise here would unmount the whole app
  const run = (async () => {
    const results: InstanceResults[] = [];

    // for each instance of tgpu, we run all selected tests
    for (const [index, params] of parameterSets.entries()) {
      try {
        results.push(await runSuitesForTgpu(params, filteredSuites));
      } catch (error) {
        messages.push(
          `Version ${index + 1}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    return results;
  })();

  set(benchErrorsAtom, null);
  set(benchResultsAtom, run);
  await run;

  // A slower, older run must not report its errors over a newer one
  if (runId === latestRunId && messages.length > 0) {
    set(benchErrorsAtom, { parameterSets, messages });
  }
});

export default function BenchmarkApp() {
  const parameterSetAtoms = useAtomValue(parameterSetAtomsAtom);
  const runBenchmarks = useSetAtom(runBenchmarksAtom);
  const createParameterSet = useSetAtom(createParameterSetAtom);
  const parameterSets = useAtomValue(parameterSetsAtom);
  const benchErrors = useAtomValue(benchErrorsAtom);

  return (
    <div className="px-4">
      <div className="mx-auto my-10 flex w-96 flex-col items-center justify-between gap-4 rounded-lg border border-gray-200 bg-gray-50 p-4 dark:border-gray-700 dark:bg-gray-800">
        <div>
          <p className="mb-2 w-full text-lg">Versions to compare:</p>
          <ul className="m-0 my-1 flex w-full list-none flex-col items-start gap-1 p-0">
            {parameterSetAtoms.map((paramsAtom, index) => (
              <li key={`${index}`} className="w-full">
                <ParameterSetRow parameterSetAtom={paramsAtom} />
              </li>
            ))}
          </ul>
          <div className="w-full">
            <button
              type="button"
              className="me-2 flex h-10 w-10 cursor-pointer select-none items-center justify-center rounded-md bg-transparent p-2 text-center text-sm text-white transition-colors hover:bg-gray-700"
              onClick={createParameterSet}
            >
              <CirclePlus />
            </button>
          </div>
        </div>
        <div className="w-full">
          <p className="mb-2 text-lg">Benchmark suites to run:</p>
          <div className="w-full">
            {Object.entries(unfilteredSuites).map(([suiteName, suite]) => (
              <SuiteCheckbox suiteName={suiteName} suite={suite} key={suiteName} />
            ))}
          </div>
        </div>
        <button
          type="button"
          className="rounded-lg bg-gradient-to-r from-purple-500 via-purple-600 to-purple-700 px-5 py-2.5 text-center font-medium text-sm text-white shadow-lg shadow-purple-500/50 hover:bg-gradient-to-br focus:outline-none focus:ring-4 focus:ring-purple-300 dark:shadow-lg dark:shadow-purple-800/80 dark:focus:ring-purple-800"
          onClick={runBenchmarks}
        >
          Run Benchmarks
        </button>
      </div>
      {benchErrors?.parameterSets === parameterSets && (
        <div role="alert" className="mx-auto w-96 break-words text-center text-red-400 text-sm">
          {benchErrors.messages.map((message) => (
            <p key={message}>{message}</p>
          ))}
        </div>
      )}
      <Suspense fallback={<BenchmarkFallback />}>
        <BenchmarkResults />
      </Suspense>
    </div>
  );
}
