export const PRODUCTION_DOORS = { first: 21000, last: 21255 } as const;
const TEST_DOORS = { first: 32768, last: 65535, size: 256 } as const;
const DEFAULT_TEST_DOORS = { first: 1024, blocks: 78 } as const;
const testPort = (port: number): boolean => Number.isSafeInteger(port) && port >= TEST_DOORS.first && port <= TEST_DOORS.last;

const defaultTestDoors = (env: NodeJS.ProcessEnv): { readonly first: number; readonly last: number } => {
  const pool = Number(env['VITEST_POOL_ID'] ?? (process.pid % DEFAULT_TEST_DOORS.blocks + 1));
  if (!Number.isSafeInteger(pool) || pool < 1 || pool > DEFAULT_TEST_DOORS.blocks) throw new Error('No default test door block for this runner pool');
  const first = DEFAULT_TEST_DOORS.first + (pool - 1) * TEST_DOORS.size;
  return { first, last: first + TEST_DOORS.size - 1 };
};

/** Runner pool IDs select disjoint default blocks below production and either OS's ephemeral range.
 *  Saturation fixtures lease an explicit block before loading this module. Threads inherit the same selection.
 *  This override is never honored outside the test runner, nor passed through the worker environment scrub. */
export const doorRange = (env: NodeJS.ProcessEnv): { readonly first: number; readonly last: number } => {
  const selected = env['BRIEFY_TEST_DOORS'];
  if (env['VITEST'] !== 'true') return PRODUCTION_DOORS;
  if (selected === undefined) return defaultTestDoors(env);
  const [first, last] = selected.split(':').map(Number);
  if (first === undefined || last === undefined || !testPort(first) || !testPort(last) || last - first !== TEST_DOORS.size - 1 || selected !== `${String(first)}:${String(last)}`) throw new Error('Invalid isolated test door block');
  return { first, last };
};
