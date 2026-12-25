// What an open worker is given, for tests: a terminal's environment on this machine's own PATH and home, and a launch.
import type { SpawnOptions } from './adapter.js';
import { TerminalEnvironment } from './terminal-env.js';

/** The environment of a terminal opened on this machine, with `more` set in it. */
export const terminalWith = (more: Readonly<Record<string, string>> = {}): TerminalEnvironment => {
  const held = TerminalEnvironment.from({ PATH: process.env['PATH'] ?? '/usr/bin:/bin', HOME: process.env['HOME'] ?? '/', ...more });
  if (held === undefined) throw new Error('these are not variables a process can start with');
  return held;
};

type Launch = NonNullable<SpawnOptions['asYou']>;
/** An open worker's launch that starts nothing and asks first about no call, but for what `over` gives. */
export const launchWith = (over: Partial<Launch> = {}): Launch => ({
  start: () => Promise.resolve({ env: {}, done: () => undefined }), first: () => Promise.resolve(false), asked: (_call, req) => Promise.resolve(req), ended: () => undefined, ...over,
});
