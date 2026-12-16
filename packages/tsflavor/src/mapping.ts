import type { Edit, Mapping, Output } from './index.ts';

export function applyEdits(source: string, edits: Edit[]): Output {
  const mappings: Mapping[] = [];
  let cursor = 0;
  let text = '';
  function copy(end: number) {
    const n = end - cursor;
    if (n > 0) {
      mappings.push([text.length, n, cursor, n, 0]);
      text += source.slice(cursor, end);
    }
  }
  for (const edit of edits) {
    copy(edit.start);
    text += edit.text;
    cursor = edit.end;
  }
  copy(source.length);
  return { text, mappings };
}

// The second projection may move spans (e.g. generic type parameters).
// Intersect its copied spans with the first projection's generated ranges,
// skipping synthetic code from either pass.
export function compose(first: Mapping[], second: Mapping[]): Mapping[] {
  const result: Mapping[] = [];
  for (const [generated, , start, length] of second) {
    let lo = 0;
    let hi = first.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const range = first[mid];
      if (range && range[0] + range[1] <= start) lo = mid + 1;
      else hi = mid;
    }
    for (let range = first[lo]; range; range = first[++lo]) {
      const [pos, size, original] = range;
      if (pos >= start + length) break;
      const from = Math.max(start, pos);
      const n = Math.min(start + length, pos + size) - from;
      result.push([generated + from - start, n, original + from - pos, n, 0]);
    }
  }
  return result;
}
