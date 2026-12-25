// A hook's own clock in a test's hands, so that a wait of minutes is counted and never slept through.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { quoted } from '../core/shell.js';
import { tempDir } from './fixture.js';

/** A `date` and a `sleep` the hook finds first on its PATH, each writing a line per call, so its waits are counted, never
 *  timed (rule 3): `date +%s` is `step` seconds later on every read, one unless said, so the hook's clock is its reads; `sleep` sleeps for real,
 *  or not at all. `still`: its reads are counted and its time does not move. `paused`: neither, until `start`. */
export const shimmed = async (o: { readonly sleeps: boolean; /** The seconds between two reads of its clock. */ readonly step?: number; readonly still?: true; readonly paused?: true }): Promise<{ readonly on: (command: string) => string; readonly start: () => void; readonly dates: () => number; readonly sleeps: () => number }> => {
  const bin = await tempDir();
  const [dates, sleeps, going] = [join(bin, 'dates'), join(bin, 'sleeps'), join(bin, 'going')], start = (): void => { writeFileSync(going, ''); };
  if (o.paused !== true) start();
  writeFileSync(dates, '');
  writeFileSync(sleeps, '');
  writeFileSync(join(bin, 'date'), `#!/bin/sh\n[ ! -e ${quoted(going)} ] || echo >> ${quoted(dates)}\necho ${o.still === true ? '1000000000' : `$((1000000000 + ${String(o.step ?? 1)} * $(wc -l < ${quoted(dates)})))`}\n`, { mode: 0o755 });
  writeFileSync(join(bin, 'sleep'), `#!/bin/sh\necho >> ${quoted(sleeps)}\n${o.sleeps ? 'exec /bin/sleep "$@"' : ''}\n`, { mode: 0o755 });
  /** Each call wrote one empty line. */
  const calls = (file: string): number => readFileSync(file, 'utf8').length;
  return { start, on: (command) => `PATH=${quoted(bin)}:$PATH; ${command}`, dates: () => calls(dates), sleeps: () => calls(sleeps) };
};
