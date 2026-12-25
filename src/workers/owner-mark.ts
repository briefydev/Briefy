// **The mark a process gives what it starts** (`owned.ts` reads and sweeps by it). Kept apart, importing nothing, because
// the test runner's config loads it before any test file: what the runner loads is the test check's own (`.briefy.json`).

/** The variable the mark travels in. */
export const OWNER = 'BRIEFY_OWNER';

/** Says that a Briefy daemon started this process, or one above it. Kept by `asLaunched` where the mark is not, so it
 *  outlives the daemon and the parents between; the sweep reads only the mark. */
export const BORN = 'BRIEFY_BORN';

/** Names the open session a process was started in (`owned.ts sessionMark`): the task's, whichever program or holder ran it. */
export const OPENED = 'BRIEFY_OPENED';

/** A process that starts others, by its pid and the second it started (Unix time). */
export type Owner = { readonly pid: number; readonly start: number };

const MS = 1000;
export const thisOwner = (): Owner => ({ pid: process.pid, start: Math.round(performance.timeOrigin / MS) });
export const markOf = (o: Owner): string => `${String(o.pid)}.${String(o.start)}`;

/** The mark this process was started with, once it took ownership of its children; null before it did. */
let launch: { readonly mark: string | undefined } | null = null;

/** From here on, what this process starts is its own: `env` (this process's own, unless a test passes one) carries its
 *  mark, and the one it was started with is kept for `asLaunched`. A second call keeps the first launch mark. */
export const ownChildren = (env: NodeJS.ProcessEnv = process.env): void => {
  launch ??= { mark: env[OWNER] };
  env[OWNER] = markOf(thisOwner());
  env[BORN] = '1';
};

const without = (env: NodeJS.ProcessEnv, dropped: string): NodeJS.ProcessEnv => Object.fromEntries(Object.entries(env).filter(([name]) => name !== dropped));

/** `env` for a process meant to outlive this one: with the mark this process was started with, or none if it had none
 *  — a copy, `env` untouched. Unchanged where this process never took ownership. */
export const asLaunched = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => {
  if (launch === null) return env;
  const rest = without(env, OWNER);
  return launch.mark === undefined ? rest : { ...rest, [OWNER]: launch.mark };
};

/** `env` for what is opened for the person — a browser, the file manager, an editor — or for the next daemon: theirs or
 *  its own from here, so a terminal opened from it is not taken for a process Briefy started. */
export const asOpened = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => without(without(asLaunched(env), BORN), OPENED);
