// A reading of a text, kept for the texts read last. A frame reads the same briefs and commands as the frame before it
// (the owner, 2026-12-13: half of a scroll's time went to one search over the same long briefs).
const MOST = 512;
export const remembered = <T>(read: (text: string) => T, most = MOST): ((text: string) => T) => {
  const kept = new Map<string, { readonly value: T }>();
  return (text) => {
    const known = kept.get(text);
    if (known !== undefined) return known.value;
    const value = read(text);
    if (kept.size >= most) kept.delete(kept.keys().next().value ?? '');
    kept.set(text, { value });
    return value;
  };
};
