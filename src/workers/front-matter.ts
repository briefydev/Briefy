// The top keys of a skill's, command's or agent's head, read as YAML by the parser Bun carries: node has none, and a
// dependency for it is one the program does not need. The one file allowed to reach for it (`eslint.config.mjs`).

/** A head's top keys, a merge key merged in; null where it does not parse, an alias bomb among them. */
export const headKeys = (head: string): readonly string[] | null => {
  try {
    const read: unknown = Bun.YAML.parse(head);
    return typeof read === 'object' && read !== null && !Array.isArray(read) ? Object.keys(read) : [];
  } catch {
    return null;
  }
};
