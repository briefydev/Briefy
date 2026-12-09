// Where the daemon says what no screen is waiting for. launchd and systemd redirect standard error to
// `~/.briefy/daemon.log` (`launchd.ts`, `systemd.ts`), so that stream **is** the daemon log, and under `npm run
// daemon` it is the terminal it was started in.
//
// It is for facts a person would go looking for after the event — a probe that could not read a folder and
// which of the four reasons it was (§4b) — never for progress: everything a developer is waiting on has a
// screen, and a line here is a line nobody is looking at.
import { appendFileSync } from 'node:fs';

const stamped = (line: string): string => `${new Date().toISOString()} ${line}\n`;

export const log = (line: string): void => {
  process.stderr.write(stamped(line));
};

/** The same line from a process whose own output goes nowhere — the room holder, started with it dropped
 *  (`workers/keeper-link.ts`) — appended to the log file itself, as every writer of it appends
 *  (`harness/earlier-life.ts trimLogs`). */
export const logInto = (file: string, line: string): void => {
  appendFileSync(file, stamped(line));
};
