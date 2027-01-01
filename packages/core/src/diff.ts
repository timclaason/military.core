/** A line-by-line comparison of two texts, for showing what changed since approval. */
export type DiffLine = { op: 'same' | 'added' | 'removed'; text: string };

/** Above this many line pairs, the changed middle is shown as removed then added rather than matched line by line. */
const MAX_CELLS = 4_000_000;

export function lineDiff(before: string, after: string): DiffLine[] {
  const a = before.split('\n');
  const b = after.split('\n');
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1;
    endB -= 1;
  }
  const head = a.slice(0, start).map((text) => ({ op: 'same' as const, text }));
  const tail = a.slice(endA).map((text) => ({ op: 'same' as const, text }));
  const x = a.slice(start, endA);
  const y = b.slice(start, endB);
  return [...head, ...middle(x, y), ...tail];
}

function middle(x: string[], y: string[]): DiffLine[] {
  if (x.length * y.length > MAX_CELLS) {
    return [...x.map((text) => ({ op: 'removed' as const, text })), ...y.map((text) => ({ op: 'added' as const, text }))];
  }
  // Longest common subsequence, filled from the end so the walk below runs forwards.
  const w = y.length + 1;
  const lcs = new Uint32Array((x.length + 1) * w);
  for (let i = x.length - 1; i >= 0; i -= 1) {
    for (let j = y.length - 1; j >= 0; j -= 1) {
      lcs[i * w + j] = x[i] === y[j] ? lcs[(i + 1) * w + j + 1]! + 1 : Math.max(lcs[(i + 1) * w + j]!, lcs[i * w + j + 1]!);
    }
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < x.length && j < y.length) {
    if (x[i] === y[j]) {
      out.push({ op: 'same', text: x[i]! });
      i += 1;
      j += 1;
    } else if (lcs[(i + 1) * w + j]! >= lcs[i * w + j + 1]!) {
      out.push({ op: 'removed', text: x[i]! });
      i += 1;
    } else {
      out.push({ op: 'added', text: y[j]! });
      j += 1;
    }
  }
  while (i < x.length) out.push({ op: 'removed', text: x[i++]! });
  while (j < y.length) out.push({ op: 'added', text: y[j++]! });
  return out;
}
