/** **What is held, and by whom**: an id stays held until every key that took it has let go. The same key takes it once. */
export type Claims = {
  readonly has: (id: string) => boolean;
  /** True where nothing held it before. */
  readonly take: (id: string, key: unknown) => boolean;
  /** True where nothing holds it any more; false too where `key` never held it. */
  readonly drop: (id: string, key: unknown) => boolean;
};

export const createClaims = (): Claims => {
  const held = new Map<string, Set<unknown>>();
  return {
    has: (id) => held.has(id),
    take: (id, key) => {
      const keys = held.get(id);
      if (keys === undefined) held.set(id, new Set([key]));
      else keys.add(key);
      return keys === undefined;
    },
    drop: (id, key) => {
      const keys = held.get(id);
      return keys?.delete(key) === true && keys.size === 0 && held.delete(id);
    },
  };
};
