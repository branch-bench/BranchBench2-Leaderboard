import { rank } from 'd3-array';

/** Competition ranks of entries, 1 for the lowest value: tied values share the better place, as in 1, 1, 3. */
export const ranksBy = <T, K>(
  entries: readonly T[],
  value: (entry: T) => number,
  key: (entry: T) => K,
): ReadonlyMap<K, number> => {
  const places = rank(entries, value);
  return new Map(entries.map((entry, i) => [key(entry), places[i] + 1]));
};
