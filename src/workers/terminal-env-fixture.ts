// A terminal's environment for tests, on this machine's own PATH and home.
import { TerminalEnvironment } from './terminal-env.js';

/** The environment of a terminal opened on this machine, with `more` set in it. */
export const terminalWith = (more: Readonly<Record<string, string>> = {}): TerminalEnvironment => {
  const held = TerminalEnvironment.from({ PATH: process.env['PATH'] ?? '/usr/bin:/bin', HOME: process.env['HOME'] ?? '/', ...more });
  if (held === undefined) throw new Error('these are not variables a process can start with');
  return held;
};
