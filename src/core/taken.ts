/** What a map holds under a key, taken out of it: undefined where it holds nothing there. */
export const taken = <K, V>(from: Map<K, V>, key: K): V | undefined => {
  const value = from.get(key);
  from.delete(key);
  return value;
};
