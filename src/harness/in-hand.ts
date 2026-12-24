// The finished tasks Briefy is busy with by itself, each with what holds it: sizing the review, checking a fix round,
// deciding on the verdict, merging. The board asks nothing of a person for one (`board-list.ts boardRowOf`). A review that
// is out holds nothing here: its own row says whether it reads or waits on a person (`review-out.ts`).
const held = new Map<string, Set<unknown>>();

/** What holds it, and whether it is taken or let go. */
export type Hold = { readonly key: unknown; readonly on: boolean };

export const inHand = (id: string): boolean => held.has(id);

/** Take (`on`) or let go of one under `key`. True where that changed `inHand`. */
export const hold = (id: string, { key, on }: Hold): boolean => {
  const was = held.get(id), keys = was ?? new Set();
  if (on) keys.add(key);
  else keys.delete(key);
  if (keys.size > 0) held.set(id, keys);
  else held.delete(id);
  return (was !== undefined) !== (keys.size > 0);
};
