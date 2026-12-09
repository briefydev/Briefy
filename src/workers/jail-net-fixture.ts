// Briefy's doors as a jail's test asks of them. Apart from `jail-fixture.ts`, which the test door block loads before it says
// which block is the test's (`door-fixture.ts`): the doors read there are the daemon's own.
import { spawnSync } from 'node:child_process';
import { DOORS } from './env.js';
import { sbNet } from './jail-net.js';

const DIAL_MS = 60_000;

/** Whether this Mac's own sandbox refuses a door its rules deny, asked of a profile written here: macOS 27.2 leaves about
 *  half of them open to the `localhost:*` before them, the same ones each time for the same rules (measured 2026-11-24:
 *  134 of the 235 ports free in 21000-21255). A test of which doors Briefy names dials one that can be shut. */
export const osShuts = (port: number): boolean =>
  spawnSync('/usr/bin/sandbox-exec', ['-p', ['(version 1)', '(allow default)', ...sbNet('local', [])].join('\n'), '/usr/bin/nc', '-z', '-G', '2', '127.0.0.1', String(port)], { timeout: DIAL_MS }).status === 1;

/** Every port of Briefy's doors, and those a profile refuses. */
export const BLOCK = Array.from({ length: DOORS.last - DOORS.first + 1 }, (_, i) => DOORS.first + i);
export const shutIn = (profile: string): readonly number[] => [...profile.matchAll(/^\(deny network-outbound \(remote ip "localhost:(\d+)"\)\)$/gmu)].map((m) => Number(m[1]));
