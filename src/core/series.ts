// **One after another** (2026-10-13). A repo's checks ran all at once — Briefy's own test, lint and typecheck side by
// side inside one jail — and on a loaded machine each starved the others past its time limit: main read red at 3dd4e425
// on `test` and `lint` both "stopped at 5m00s", while every one of them was green run alone.

/** Each item in turn, the next only once the last has settled; the answers in order. */
export const inSeries = async <T, R>(items: readonly T[], each: (item: T) => Promise<R>): Promise<R[]> => {
  const out: R[] = [];
  for (const item of items) out.push(await each(item));
  return out;
};
