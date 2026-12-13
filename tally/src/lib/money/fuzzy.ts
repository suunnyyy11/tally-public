const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** Edits (insert, delete, change, swap two neighbours) to turn a into b, stopping early past `max`. */
export function editDistance(a: string, b: string, max = 3): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    let rowMin = Infinity;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      rowMin = Math.min(rowMin, d[i][j]);
    }
    if (rowMin > max) return max + 1;
  }
  return d[a.length][b.length];
}

/** How many slips a search word of this length may have: none under 4 letters, 1 up to 5, 2 beyond. */
const allowed = (n: number) => (n < 4 ? 0 : n <= 5 ? 1 : 2);

/**
 * The shop name a misspelt search most likely meant ("chroma" -> "Croma", "swigy" -> "Swiggy"), or null.
 * `names` should be most-used first: on a tie the first wins. Compares with the whole name and each of its words.
 */
export function closestName(query: string, names: string[]): string | null {
  const q = norm(query);
  const max = allowed(q.replace(/ /g, '').length);
  if (max === 0) return null;
  let best: { name: string; dist: number } | null = null;
  for (const name of names) {
    const n = norm(name);
    if (!n) continue;
    const dist = Math.min(editDistance(q, n, max), ...n.split(' ').map((w) => editDistance(q, w, max)));
    if (dist <= max && (!best || dist < best.dist)) best = { name, dist };
  }
  return best?.name ?? null;
}
