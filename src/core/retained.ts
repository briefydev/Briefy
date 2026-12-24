/** The characters of text a value keeps, its keys and what it nests with them: a count of what is retained, never a timing. */
export const characters = (value: unknown): number => {
  if (typeof value === 'string') return value.length;
  if (value instanceof Map || value instanceof Set) return characters([...value]);
  if (Array.isArray(value)) return value.reduce<number>((n, field: unknown) => n + characters(field), 0);
  if (typeof value !== 'object' || value === null) return 0;
  return Object.entries(value).reduce((n, [key, field]) => n + key.length + characters(field), 0);
};
