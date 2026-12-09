// Each thing once, by a key of its own (R7): the first of every key stays, the rest go.
export const uniqueBy = <T>(xs: readonly T[], key: (x: T) => string): readonly T[] => {
  const seen = new Set<string>();
  return xs.filter((x) => {
    const k = key(x);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
};
