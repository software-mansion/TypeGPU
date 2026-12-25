/** Values as JSON, with what JSON doesn't have written as `tagged()` of the host does */
export function tagged(value: unknown): unknown {
  if (value === undefined) return { $: 'undefined' };
  if (typeof value === 'bigint') return { $: `${value}n` };
  if (typeof value === 'number' && (!Number.isFinite(value) || Object.is(value, -0))) {
    return { $: Object.is(value, -0) ? '-0' : String(value) };
  }
  if (Array.isArray(value)) {
    return Array.from(value, (item, idx) => (idx in value ? tagged(item) : { $: 'hole' }));
  }
  return typeof value === 'object' && value !== null
    ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, tagged(item)]))
    : value;
}

export const asJson = <T>(value: T) => JSON.parse(JSON.stringify(value)) as T;
