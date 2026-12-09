import { useAtomValue } from 'jotai';
import { useMemo } from 'react';
import { benchResultsAtom, type InstanceResults } from '../benchmark-app.tsx';
import { stringifyLocator } from '../parameter-set.ts';

export function ResultsTable(props: { results: InstanceResults }) {
  const { benches, parameterSet, skippedSuites } = props.results;
  const allResults = useMemo(() => benches.flatMap((bench) => bench.table()), [benches]);
  const name = stringifyLocator('typegpu', parameterSet.typegpu);
  const columns = Object.keys(allResults?.[0] ?? {});

  return (
    <div className="mb-4">
      {allResults.length > 0 ? (
        <table className="w-full text-left text-gray-500 text-sm rtl:text-right dark:text-gray-400">
          <caption>{name}</caption>
          <thead className="bg-gray-50 text-gray-700 text-xs uppercase dark:bg-gray-700 dark:text-gray-400">
            <tr>
              {columns.map((columnKey) => (
                <th scope="col" key={columnKey} className="px-6 py-3">
                  {columnKey}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {allResults.map((task) => (
              <tr
                key={task?.['Task name']}
                className="border-gray-200 border-b bg-white dark:border-gray-700 dark:bg-gray-800"
              >
                {columns.map((columnKey) => (
                  <td key={columnKey} className="px-6 py-4">
                    {task?.[columnKey]}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="text-center text-gray-500 text-sm dark:text-gray-400">{name}</p>
      )}
      {skippedSuites.length > 0 && (
        <ul className="m-0 mt-2 list-none p-0 text-amber-700 text-sm dark:text-amber-400">
          {skippedSuites.map(({ suiteName, reason }) => (
            <li key={suiteName}>
              Skipped "{suiteName}": {reason}.
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function BenchmarkResults() {
  const benchResults = useAtomValue(benchResultsAtom);

  return benchResults?.map((results) => (
    <ResultsTable key={results.parameterSet.key} results={results} />
  ));
}

export function BenchmarkFallback() {
  return (
    <div className="benchmark-fallback flex h-32 items-center justify-center font-sans">
      <div className="motion-preset-focus flex items-center gap-2">
        <svg
          aria-hidden="true"
          className="h-8 w-8 animate-spin fill-blue-600 text-gray-200 dark:text-gray-600"
          viewBox="0 0 100 101"
          fill="none"
          xmlns="http://www.w3.org/2000/svg"
        >
          <path
            d="M100 50.5908C100 78.2051 77.6142 100.591 50 100.591C22.3858 100.591 0 78.2051 0 50.5908C0 22.9766 22.3858 0.59082 50 0.59082C77.6142 0.59082 100 22.9766 100 50.5908ZM9.08144 50.5908C9.08144 73.1895 27.4013 91.5094 50 91.5094C72.5987 91.5094 90.9186 73.1895 90.9186 50.5908C90.9186 27.9921 72.5987 9.67226 50 9.67226C27.4013 9.67226 9.08144 27.9921 9.08144 50.5908Z"
            fill="currentColor"
          />
          <path
            d="M93.9676 39.0409C96.393 38.4038 97.8624 35.9116 97.0079 33.5539C95.2932 28.8227 92.871 24.3692 89.8167 20.348C85.8452 15.1192 80.8826 10.7238 75.2124 7.41289C69.5422 4.10194 63.2754 1.94025 56.7698 1.05124C51.7666 0.367541 46.6976 0.446843 41.7345 1.27873C39.2613 1.69328 37.813 4.19778 38.4501 6.62326C39.0873 9.04874 41.5694 10.4717 44.0505 10.1071C47.8511 9.54855 51.7191 9.52689 55.5402 10.0491C60.8642 10.7766 65.9928 12.5457 70.6331 15.2552C75.2735 17.9648 79.3347 21.5619 82.5849 25.841C84.9175 28.9121 86.7997 32.2913 88.1811 35.8758C89.083 38.2158 91.5421 39.6781 93.9676 39.0409Z"
            fill="currentFill"
          />
        </svg>
        <p>Running...</p>
      </div>
    </div>
  );
}
